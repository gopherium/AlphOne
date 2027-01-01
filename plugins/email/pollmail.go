// SPDX-License-Identifier: Elastic-2.0

package email

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"runtime/debug"
	"strings"
	"time"

	"github.com/gopherium/alphone/plugins/email/provider"
)

var (
	// errDownload marks the failure of a download.
	errDownload = errors.New("email: download the mail")
	// errMailPanicked reports a mail the code that reads it panicked on.
	errMailPanicked = errors.New("email: the code that reads the mail panicked")
	// errMailsNotStored reports a database or a file store that failed for two mails in a row.
	errMailsNotStored = errors.New("email: two mails in a row could not be stored")
	// errDownloadsTimedOut reports a provider that handed over neither of two mails in a row in time.
	errDownloadsTimedOut = errors.New("email: two downloads in a row ran out of time")
)

// rawDownload is one raw mail whose download starts at its first read.
type rawDownload struct {
	// ctx is the context the download runs in.
	ctx context.Context
	// provider hands over the mail.
	provider provider.Provider
	// id is the provider's own id of the mail.
	id string
	// hasTime reports whether the run has the time for one more whole download.
	hasTime func() bool
	// hasStartedInTime reports a download that started with the time of a whole one left.
	hasStartedInTime bool
	// body is the open download, nil before the first read.
	body io.ReadCloser
}

// Read reads the mail, its download opened first.
func (d *rawDownload) Read(p []byte) (int, error) {
	if d.body == nil {
		d.hasStartedInTime = d.hasTime()
		body, err := d.provider.Fetch(d.ctx, d.id)
		if err != nil {
			return 0, fmt.Errorf("%w: %w", errDownload, err)
		}
		d.body = body
	}
	n, err := d.body.Read(p)
	if err != nil && err != io.EOF {
		err = fmt.Errorf("%w: %w", errDownload, err)
	}
	return n, err
}

// Close ends the download when one is open.
func (d *rawDownload) Close() error {
	if d.body == nil {
		return nil
	}
	return d.body.Close()
}

// retryFailedMail tries the failed mail whose next try has come, up to the first download that runs out of time.
func (r *pollRun) retryFailedMail(ctx context.Context) error {
	mails, err := readDueMails(ctx, r.pool, r.conn, r.cfg.poll.batch)
	if err != nil {
		return err
	}
	for _, mail := range mails {
		if !r.hasTime() {
			return errBudgetSpent
		}
		if err := r.retryMail(ctx, mail); err != nil {
			return err
		}
		if errors.Is(r.suspectedFault, errDownloadsTimedOut) {
			return nil
		}
	}
	return nil
}

// retryMail tries mail again, or sets it aside when too many tries in a row never ended.
func (r *pollRun) retryMail(ctx context.Context, mail dueMail) error {
	if mail.failure.unfinishedAttempts >= r.cfg.retry.attemptsMax {
		r.failedMails++
		return setMailAside(ctx, r.pool, r.conn, mail.in.ProviderRef, mail.failure.reason)
	}
	return r.attemptMail(ctx, mail)
}

// attemptMail hands mail to an ingest and stores what came out, an error ending the run.
func (r *pollRun) attemptMail(ctx context.Context, mail dueMail) error {
	r.attemptedMails++
	download := &rawDownload{
		ctx: ctx, provider: r.provider, hasTime: r.hasTime,
		id: strings.TrimPrefix(mail.in.ProviderRef, microsoftPrefix),
	}
	defer func() { _ = download.Close() }()
	mail.in.Raw = download
	startCtx, cancelStart := r.cleanupContext(ctx)
	defer cancelStart()
	if err := startAttempt(startCtx, r.pool, r.conn, mail.in, r.retryWait(mail)); err != nil {
		return err
	}
	outcome, err := r.ingestMail(ctx, mail.in)
	writeCtx, cancelWrite := r.cleanupContext(ctx)
	defer cancelWrite()
	switch {
	case err == nil:
		return r.recordOutcome(writeCtx, mail, outcome)
	case ctx.Err() == nil:
		return r.recordError(writeCtx, mail, err)
	}
	usedWholeBudget := r.attemptedMails == 1 && download.hasStartedInTime &&
		errors.Is(context.Cause(ctx), errBudgetSpent)
	return cmp.Or(r.endCutAttempt(writeCtx, mail, usedWholeBudget), context.Cause(ctx))
}

// ingestMail returns what an ingest made of in, errMailPanicked when its code panicked.
func (r *pollRun) ingestMail(ctx context.Context, in Incoming) (outcome Outcome, err error) {
	defer func() {
		if recover() != nil {
			r.logger.ErrorContext(ctx, "email: the code that reads a mail panicked",
				"reference", in.ProviderRef, "stack", string(debug.Stack()))
			err = errMailPanicked
		}
	}()
	return r.ingester.ingest(ctx, r.conn.tenantID, in)
}

// recordOutcome stores what follows from the outcome of a try of mail, an error ending the run.
func (r *pollRun) recordOutcome(ctx context.Context, mail dueMail, outcome Outcome) error {
	switch outcome {
	case outcomeWorkspaceClosed:
		return cmp.Or(undoAttempt(ctx, r.pool, r.conn, mail.in.ProviderRef, mail.failure), errWorkspaceClosed)
	case outcomeFailed:
		return r.recordFailedAttempt(ctx, mail, permanentDatabaseError, errMailsNotStored)
	case outcomeStored, outcomeStoredHeadersOnly:
		r.storedMails++
	case outcomeLinked:
	default:
		if err := skipMail(ctx, r.pool, r.conn, mail.in.ProviderRef); err != nil {
			return err
		}
	}
	r.suspectedFault, r.madeProgress = nil, true
	return nil
}

// recordError stores why a try of mail failed, a fault that meets every mail ending the run.
func (r *pollRun) recordError(ctx context.Context, mail dueMail, err error) error {
	reason := failureReason(err)
	if lastErrorOf(err) != "" {
		return cmp.Or(r.failMail(ctx, mail, reason), err)
	}
	return r.recordFailedAttempt(ctx, mail, reason, suspectedFaultOf(reason, err))
}

// suspectedFaultOf returns the fault a second such failure in a row stands for, nil for one that says nothing.
func suspectedFaultOf(reason string, err error) error {
	switch reason {
	case permanentDatabaseError, temporaryDatabaseError, fileStoreError:
		return errMailsNotStored
	case providerError:
		if errors.Is(err, context.DeadlineExceeded) {
			return errDownloadsTimedOut
		}
	}
	return nil
}

// recordFailedAttempt stores that a try of mail failed for reason, the second suspected fault in a row ending the run.
func (r *pollRun) recordFailedAttempt(ctx context.Context, mail dueMail, reason string, suspectedFault error) error {
	if err := r.failMail(ctx, mail, reason); err != nil {
		return err
	}
	if suspectedFault != nil && errors.Is(r.suspectedFault, suspectedFault) {
		return suspectedFault
	}
	r.suspectedFault = suspectedFault
	return nil
}

// failMail stores that a try of mail failed for reason, or drops a mail that is gone for the second time in a row.
func (r *pollRun) failMail(ctx context.Context, mail dueMail, reason string) error {
	ref := mail.in.ProviderRef
	if reason == mailNotFound && mail.failure.reason == mailNotFound {
		r.droppedMails++
		return skipMail(ctx, r.pool, r.conn, ref)
	}
	r.failedMails++
	if r.givesUp(mail, reason) {
		return setMailAside(ctx, r.pool, r.conn, ref, reason)
	}
	return failAttempt(ctx, r.pool, r.conn, ref, reason, r.retryWait(mail))
}

// givesUp reports whether nobody tries mail again after a try that failed for reason.
func (r *pollRun) givesUp(mail dueMail, reason string) bool {
	switch reason {
	case permanentDatabaseError:
		return true
	case temporaryDatabaseError:
		return mail.failure.reason == temporaryDatabaseError &&
			r.conn.readAt.Sub(mail.failure.firstFailedAt) > r.cfg.times.retryWindow
	case fileStoreError, providerError:
		return mail.in.ReceivedAt.Before(r.windowStart)
	case attemptTooSlow, attemptPanicked:
		return mail.failure.unfinishedAttempts+1 >= r.cfg.retry.attemptsMax
	}
	return false
}

// endCutAttempt stores what a try of mail leaves that the end of the run cut, nothing unless it used the whole budget.
func (r *pollRun) endCutAttempt(ctx context.Context, mail dueMail, usedWholeBudget bool) error {
	if usedWholeBudget {
		return r.failMail(ctx, mail, attemptTooSlow)
	}
	return undoAttempt(ctx, r.pool, r.conn, mail.in.ProviderRef, mail.failure)
}

// retryWait returns the wait before the try of mail after the one that starts now.
func (r *pollRun) retryWait(mail dueMail) time.Duration {
	return r.cfg.pollBackoff(mail.failure.attempts, 0)
}
