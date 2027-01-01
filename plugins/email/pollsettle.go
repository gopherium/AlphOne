// SPDX-License-Identifier: Elastic-2.0

package email

import (
	"cmp"
	"context"
	"errors"

	"github.com/gopherium/alphone/plugins/email/provider"
	"github.com/gopherium/alphone/sdk"
)

// errRunStopped ends a run its caller stopped.
var errRunStopped = errors.New("email: the read of the mailbox was stopped")

// mailboxFaults are the fixed words by the error of each fault that meets every mail, in the order they are checked.
var mailboxFaults = []struct {
	err       error
	lastError string
}{
	{provider.ErrCursorExpired, lastErrorCursorExpired},
	{provider.ErrUnexpectedLink, lastErrorUnexpectedLink},
	{provider.ErrInvalidCredentials, lastErrorInvalidCredentials},
	{provider.ErrAccessDenied, lastErrorAccessDenied},
	{provider.ErrMailboxNotFound, lastErrorMailboxNotFound},
	{provider.ErrUnavailable, lastErrorUnavailable},
	{errDownloadsTimedOut, lastErrorUnavailable},
	{errMailsNotStored, lastErrorStorage},
	{sdk.ErrNoEncryptionKey, lastErrorSecretUnreadable},
	{sdk.ErrCannotDecrypt, lastErrorSecretUnreadable},
}

// lastErrorOf returns the fixed word for the fault err stands for, empty when err says nothing about every mail.
func lastErrorOf(err error) string {
	if _, isThrottled := errors.AsType[provider.ThrottledError](err); isThrottled {
		return lastErrorThrottled
	}
	for _, fault := range mailboxFaults {
		if errors.Is(err, fault.err) {
			return fault.lastError
		}
	}
	return ""
}

// finish logs what the run did and settles the mailbox after a run that ended with err, silent once its lease is lost.
func (r *pollRun) finish(ctx context.Context, err error) {
	if r.storedMails+r.failedMails+r.droppedMails > 0 {
		r.logger.InfoContext(ctx, "email: read the new mail of a mailbox",
			"stored", r.storedMails, "failed", r.failedMails, "dropped", r.droppedMails)
	}
	err = endCause(ctx, err)
	result := r.settlementAfter(err)
	settleCtx, cancel := r.cleanupContext(ctx)
	defer cancel()
	settleErr := settle(settleCtx, r.pool, r.conn, result)
	switch {
	case settleErr == nil:
		r.logFaultChange(ctx, result.lastError, err)
	case !errors.Is(settleErr, errLeaseLost):
		r.logger.ErrorContext(ctx, "email: could not settle a mailbox", "error", settleErr)
	}
}

// endCause returns why a run within ctx ended whose last call answered err, a fault of the mailbox ahead of a stop.
func endCause(ctx context.Context, err error) error {
	switch {
	case err == nil || ctx.Err() == nil || lastErrorOf(err) != "":
		return err
	case errors.Is(context.Cause(ctx), errBudgetSpent):
		return errBudgetSpent
	}
	return errRunStopped
}

// settlementAfter returns how a run that ended with err leaves the mailbox.
func (r *pollRun) settlementAfter(err error) settlement {
	result := settlement{lastError: r.conn.lastError, failedPolls: r.conn.failedPolls, madeProgress: r.madeProgress}
	switch {
	case err == nil:
		result.wait, result.lastError, result.failedPolls = r.cfg.poll.interval, "", 0
	case errors.Is(err, errWorkspaceClosed):
		result.wait = r.cfg.poll.interval
	case errors.Is(err, errRunStopped):
		return result
	case errors.Is(err, errBudgetSpent) && r.madeProgress:
		result.lastError, result.failedPolls = "", 0
	case errors.Is(err, errBudgetSpent):
		if r.conn.isStalled(r.cfg.stallTimeout()) {
			result.lastError = lastErrorStalled
		}
	default:
		throttledErr, _ := errors.AsType[provider.ThrottledError](err)
		result.failedPolls = r.countFailedPolls()
		result.lastError = cmp.Or(lastErrorOf(err), lastErrorStorage)
		result.wait = r.cfg.pollBackoff(result.failedPolls, throttledErr.RetryAfter)
	}
	return result
}

// countFailedPolls counts the failed runs in a row up to this one, alone when it stored a mail or finished its round.
func (r *pollRun) countFailedPolls() int {
	if r.hasFinishedRound || r.storedMails > 0 {
		return 1
	}
	return r.conn.failedPolls + 1
}

// logFaultChange logs a mailbox whose fixed word changes to lastError after a run that ended with err.
func (r *pollRun) logFaultChange(ctx context.Context, lastError string, err error) {
	if lastError == r.conn.lastError {
		return
	}
	if lastError == "" {
		r.logger.InfoContext(ctx, "email: the mail of a mailbox is read again", "last_error", r.conn.lastError)
		return
	}
	r.logger.WarnContext(ctx, "email: could not read the mail of a mailbox", "last_error", lastError, "error", err)
}
