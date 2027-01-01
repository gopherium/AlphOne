// SPDX-License-Identifier: Elastic-2.0

package email

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/gopherium/alphone/plugins/email/provider"
	"github.com/gopherium/alphone/sdk"
)

// errDownloadTooSlow is the error of a download that ran out of its own time.
var errDownloadTooSlow = fmt.Errorf("download a mail: %w", context.DeadlineExceeded)

// wantRetry fails the test unless the mail id failed for reason and is tried again minWait to maxWait later.
func (pt *pollTest) wantRetry(id, reason string, minWait, maxWait time.Duration) {
	pt.t.Helper()
	failure := pt.failure(id)
	wait := failure.nextAttemptAt.Sub(failure.lastFailedAt)
	if failure.reason != reason || wait < minWait || wait > maxWait {
		pt.t.Errorf("the failure of %s = %+v, want %s and a try %v to %v later", id, failure, reason, minWait, maxWait)
	}
}

// wantSetAside fails the test unless the mail id failed for reason and nobody tries it again.
func (pt *pollTest) wantSetAside(id, reason string) {
	pt.t.Helper()
	if failure := pt.failure(id); failure.reason != reason || !failure.nextAttemptAt.IsZero() {
		pt.t.Errorf("the failure of %s = %+v, want %s and no next try", id, failure, reason)
	}
}

func TestARunRecordsAFailedDownloadAndGoesOn(t *testing.T) {
	t.Parallel()

	for name, fail := range map[string]func(pt *pollTest){
		"an answer that is an error": func(pt *pollTest) { pt.failDownloads(errDownloadFailed, "order-1") },
		"a download out of time":     func(pt *pollTest) { pt.failDownloads(errDownloadTooSlow, "order-1") },
		"an answer that breaks off": func(pt *pollTest) {
			pt.provider.beforeFetch = func(_ context.Context, id string) error {
				pt.provider.breaksOff = id == "order-1"
				return nil
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			pt := newPollTest(t)
			pt.setLastPage("", pt.orders(2)...)
			fail(pt)

			conn := pt.poll()

			pt.wantFetched("order-1", "order-2")
			pt.mailTitled("Order 2")
			pt.wantFailedRefs("order-1")
			pt.wantRetry("order-1", providerError, time.Minute, time.Minute)
			if failure := pt.failure("order-1"); failure.attempts != 1 || failure.unfinishedAttempts != 0 {
				t.Errorf("the failure = %+v, want one finished try", failure)
			}
			if conn.syncCursor != "the next round" || conn.lastError != "" || conn.failedPolls != 0 {
				t.Errorf("the connection = %+v, want the page saved and no error", conn)
			}
			if line := pt.logLine(countsLine); line["stored"] != 1.0 || line["failed"] != 1.0 ||
				line["dropped"] != 0.0 || line["workspace"] != sdk.DefaultTenantID.String() ||
				line["mailbox"] != pt.box.id.String() {
				t.Errorf("the log says %v, want one mail stored and one failed", line)
			}
		})
	}
}

func TestAPageReadTwiceDownloadsNoMailTwice(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	unreadable := func(message *provider.Message) { message.Addresses = nil }
	pt.setLastPage("", pt.order(1), pt.message("offer", strangerMail(), unreadable), pt.order(2), pt.order(3), pt.order(4))
	ctx, stop := context.WithCancel(t.Context())
	pt.provider.beforeFetch = func(ctx context.Context, id string) error {
		switch id {
		case "order-2":
			return errDownloadFailed
		case "order-3":
			stop()
			return context.Cause(ctx)
		}
		return nil
	}
	if conn := pt.pollIn(ctx); conn.syncCursor != "" || conn.listedMails != 0 {
		t.Fatalf("the connection = %+v after a page read in part, want its place kept", conn)
	}
	pt.wantFetched("order-1", "offer", "order-2", "order-3")
	pt.provider.fetchIDs, pt.provider.beforeFetch = nil, nil

	conn := pt.poll()

	pt.wantFetched("order-3", "order-4")
	pt.wantFailedRefs("order-2")
	if conn.listedMails != 5 || conn.matchedMails != 4 || pt.mails() != 3 {
		t.Errorf("the run counts %d mails, %d of a contact and %d stored, want 5, 4 and 3", conn.listedMails,
			conn.matchedMails, pt.mails())
	}
}

func TestAMailStoredAtALaterTryStillRaisesItsEvent(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.setLastPage("", pt.order(1, receivedAt(pt.connectedAt.Add(time.Minute))), pt.order(2))
	pt.failDownloads(errDownloadFailed, "order-1", "order-2")
	pt.poll()
	pt.provider.beforeFetch = nil
	pt.makeFailuresDue()
	setColumns(t, pt.pool, sdk.DefaultTenantID, "backfill_before = now() + interval '1 day'")

	pt.poll()

	pt.wantFailedRefs()
	if events := pt.eventSubjects(); !slices.Equal(events, []string{"Order 1"}) || pt.mails() != 2 {
		t.Errorf("the runs stored %d mails and raised the events %q, want 2 and that of the new mail", pt.mails(), events)
	}
}

func TestARunRecordsAsTooSlowTheFirstMailThatUsesUpTheBudget(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.setLastPage("", pt.orders(2)...)
	pt.provider.beforeFetch = func(ctx context.Context, _ string) error {
		pt.spendBudget()
		return context.Cause(ctx)
	}

	conn := pt.poll()

	pt.wantFetched("order-1")
	pt.wantFailedRefs("order-1")
	pt.wantRetry("order-1", attemptTooSlow, time.Minute, time.Minute)
	if failure := pt.failure("order-1"); failure.attempts != 1 || failure.unfinishedAttempts != 1 {
		t.Errorf("the failure = %+v, want one unfinished try", failure)
	}
	if conn.syncCursor != "" || conn.lastError != "" || conn.leaseToken != uuid.Nil {
		t.Errorf("the connection = %+v, want its place kept and its lease given back", conn)
	}
	wantWait(t, conn, 0, 0)
	pt.provider.beforeFetch = nil
	pt.poll()
	pt.wantFetched("order-1", "order-2")
}

func TestARunRecordsAsTooSlowAMailTheBudgetCutsWhileItIsStored(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.setLastPage("", pt.order(1))
	pt.store.hook = func(ctx context.Context, _ uuid.UUID) error {
		pt.spendBudget()
		return ctx.Err()
	}

	pt.poll()

	pt.wantFetched("order-1")
	pt.wantRetry("order-1", attemptTooSlow, time.Minute, time.Minute)
}

func TestARunUndoesAFirstMailWhoseDownloadNeverBegan(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.setLastPage("", pt.order(1))
	gateCalls := 0
	pt.gate.hook = func() {
		if gateCalls++; gateCalls == 2 {
			pt.spendBudget()
		}
	}

	conn := pt.poll()

	pt.wantFetched()
	pt.wantFailedRefs()
	wantWait(t, conn, 0, 0)
}

func TestARunBlamesNoMailForTheTimeBeforeItsDownload(t *testing.T) {
	t.Parallel()

	for name, test := range map[string]struct {
		timeLeft  time.Duration
		isTooSlow bool
	}{
		"the time of a whole download is left":      {defaultDownloadTimeout, true},
		"less than the time of a whole one is left": {defaultDownloadTimeout - time.Second, false},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			pt := newPollTest(t)
			pt.setLastPage("", pt.order(1))
			gateCalls := 0
			pt.gate.hook = func() {
				if gateCalls++; gateCalls == 2 {
					pt.clock = pt.clock.Add(defaultPollBudget - test.timeLeft)
				}
			}
			pt.provider.beforeFetch = func(ctx context.Context, _ string) error {
				pt.spendBudget()
				return context.Cause(ctx)
			}

			conn := pt.poll()

			pt.wantFetched("order-1")
			wantWait(t, conn, 0, 0)
			if test.isTooSlow {
				pt.wantRetry("order-1", attemptTooSlow, time.Minute, time.Minute)
				return
			}
			pt.wantFailedRefs()
		})
	}
}

func TestARunUndoesALaterMailTheBudgetCuts(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.setLastPage("", pt.orders(3)...)
	setColumns(t, pt.pool, sdk.DefaultTenantID,
		"last_error = 'unavailable', failed_polls = 3, last_progress_at = now() - interval '1 hour'")
	pt.provider.beforeFetch = func(ctx context.Context, id string) error {
		if id == "order-2" {
			pt.spendBudget()
		}
		return context.Cause(ctx)
	}

	conn := pt.poll()

	pt.wantFailedRefs()
	if conn.syncCursor != "" || conn.lastError != "" || conn.failedPolls != 0 || pt.mails() != 1 {
		t.Errorf("the connection = %+v with %d mails, want its place kept, no error and one mail", conn, pt.mails())
	}
	if age := conn.readAt.Sub(conn.lastProgressAt); age > time.Minute {
		t.Errorf("the last progress is %v old, want it at the mail of this run", age)
	}
	wantWait(t, conn, 0, 0)
	pt.provider.beforeFetch = nil
	pt.poll()
	pt.wantFetched("order-1", "order-2", "order-2", "order-3")
}

func TestARunStartsNoMailWithoutTheTimeOfAWholeDownload(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.setPageBefore("the second page", "", pt.orders(2)...)
	pt.setLastPage("the second page", pt.order(3))
	timeLeft := map[string]time.Duration{
		"order-1": defaultDownloadTimeout, "order-2": defaultDownloadTimeout - time.Second,
	}
	startedAt := pt.clock
	pt.provider.beforeFetch = func(_ context.Context, id string) error {
		pt.clock = startedAt.Add(defaultPollBudget - timeLeft[id])
		return nil
	}

	conn := pt.poll()

	pt.wantFetched("order-1", "order-2")
	pt.wantFailedRefs()
	if conn.syncCursor != "the second page" || len(pt.provider.listCursors) != 1 {
		t.Errorf("the run stands at %q after listing at %q, want the page saved and no other listed", conn.syncCursor,
			pt.provider.listCursors)
	}
	wantWait(t, conn, 0, 0)
	pt.poll()
	pt.clock = startedAt
	pt.storeFailure(pt.order(4), providerError)
	pt.setLastPage("the next round", pt.order(5))
	pt.poll()
	pt.wantFetched("order-1", "order-2", "order-3", "order-5")
	pt.wantRetryUntouched("order-4")
}

func TestARunLeavesTheRestOfAPageItHasNoTimeFor(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.setLastPage("", pt.orders(3)...)
	startedAt := pt.clock
	pt.provider.beforeFetch = func(_ context.Context, id string) error {
		if id == "order-2" {
			pt.clock = startedAt.Add(defaultPollBudget - defaultDownloadTimeout + time.Second)
		}
		return nil
	}

	conn := pt.poll()

	pt.wantFetched("order-1", "order-2")
	pt.wantFailedRefs()
	if conn.syncCursor != "" || conn.lastError != "" {
		t.Errorf("the connection = %+v, want the start of the page and no error", conn)
	}
	wantWait(t, conn, 0, 0)
	pt.provider.beforeFetch = nil
	pt.poll()
	pt.wantFetched("order-1", "order-2", "order-3")
}

func TestARunLinksACopyThatNamesAnotherContact(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.setLastPage("", pt.message("inbox", infoMail(receivedLine)),
		pt.message("sent", infoMail("Bcc: Ada Lovelace <ada@example.com>"), asSentCopy))
	pt.exec("ALTER TABLE plugin_email.mailbox_connections ADD CHECK (skipped_refs = '{}')")

	conn := pt.poll()

	pt.wantFetched("inbox", "sent")
	pt.wantFailedRefs()
	if links := pt.links(pt.mailTitled("Your quote")); len(links) != 2 {
		t.Errorf("the mail is linked to %v, want both contacts", links)
	}
	if conn.syncCursor != "the next round" {
		t.Errorf("the run stands at %q, want the page behind it and no mail skipped", conn.syncCursor)
	}
	if line := pt.logLine(countsLine); line["stored"] != 1.0 || line["failed"] != 0.0 {
		t.Errorf("the log says %v, want one stored mail", line)
	}
}

func TestARunCountsAMailReadByItsHeadersAloneAsStored(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.setLastPage("", pt.message("broken", brokenMail("Maria Perez <maria.perez@example.com>")))

	pt.poll()

	row := storedRow(t, pt.pool, pt.mailTitled("Broken mail"))
	if line := pt.logLine(countsLine); row.bodyState != bodyHeadersOnly || line["stored"] != 1.0 {
		t.Errorf("the mail is %s and the log says %v, want its headers alone and one stored mail", row.bodyState, line)
	}
}

func TestAStopLeavesNoFailedMail(t *testing.T) {
	t.Parallel()

	for name, test := range map[string]struct {
		isRetry bool
		cause   error
	}{
		"a mail never tried before":         {false, context.Canceled},
		"a mail that failed before":         {true, context.Canceled},
		"a stop with a cause of its caller": {false, errors.New("the server stops")},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			pt := newPollTest(t)
			if message := pt.order(1); test.isRetry {
				pt.storeFailure(message, attemptTooSlow, func(mail *dueMail) {
					mail.failure.attempts, mail.failure.unfinishedAttempts = 4, 2
				})
			} else {
				pt.setLastPage("", message)
			}
			before, wasFailed := pt.failureIfAny("order-1")
			setColumns(t, pt.pool, sdk.DefaultTenantID,
				"last_error = 'throttled', failed_polls = 3, last_polled_at = now()")
			ctx, stop := context.WithCancelCause(t.Context())
			pt.provider.beforeFetch = func(ctx context.Context, _ string) error {
				stop(test.cause)
				return context.Cause(ctx)
			}

			conn := pt.pollIn(ctx)

			pt.wantFetched("order-1")
			if after, isFailed := pt.failureIfAny("order-1"); after != before || isFailed != wasFailed {
				t.Errorf("the failure = %+v, %t after a stop, want it as before the run, %+v, %t", after, isFailed, before,
					wasFailed)
			}
			if conn.lastError != "throttled" || conn.failedPolls != 3 || conn.leaseToken != uuid.Nil {
				t.Errorf("the connection = %+v, want its error kept and its lease given back", conn)
			}
			wantWait(t, conn, 0, 0)
			if pt.logged.Len() != 0 {
				t.Errorf("a stop logged %s, want nothing", pt.logged)
			}
		})
	}
}

func TestARunPassesOverAMailWhoseTryNeverEnded(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.setLastPage("", pt.orders(2)...)
	crashedConn := pt.claim()
	mail := Incoming{ProviderRef: "microsoft:order-1", ReceivedAt: pt.connectedAt.Add(-time.Hour), Backfill: true}
	if err := startAttempt(t.Context(), pt.pool, crashedConn, mail, time.Minute); err != nil {
		t.Fatalf("startAttempt() error = %v, want nil", err)
	}
	setColumns(t, pt.pool, sdk.DefaultTenantID, "leased_until = now()")

	conn := pt.poll()

	pt.wantFetched("order-2")
	pt.wantFailedRefs("order-1")
	if conn.syncCursor != "the next round" {
		t.Errorf("the run stands at %q, want the page behind it", conn.syncCursor)
	}
	pt.makeFailuresDue()
	pt.poll()
	pt.wantFetched("order-2", "order-1")
	pt.wantFailedRefs()
}

func TestAStopBeforeATryLeavesTheMailAsItWas(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.setLastPage("", pt.order(1))
	ctx, stop := context.WithCancel(t.Context())
	pt.fetcher.now = func() time.Time {
		if len(pt.provider.listCursors) > 0 {
			stop()
		}
		return pt.clock
	}

	conn := pt.pollIn(ctx)

	pt.wantFetched()
	pt.wantFailedRefs()
	wantFault(t, conn, "", 0)
	wantWait(t, conn, 0, 0)
}

func TestARunSurvivesAMailThatPanics(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t, func(s *settings) { s.caps.mailsInMemoryMax = 1 })
	pt.setLastPage("", pt.orders(2)...)
	saves := 0
	pt.store.hook = func(context.Context, uuid.UUID) error {
		if saves++; saves == 1 {
			panic("Could not read the mail of maria.perez@example.com")
		}
		return nil
	}

	conn := pt.poll()

	pt.wantFetched("order-1", "order-2")
	pt.mailTitled("Order 2")
	pt.wantRetry("order-1", attemptPanicked, time.Minute, time.Minute)
	if failure := pt.failure("order-1"); failure.unfinishedAttempts != 1 {
		t.Errorf("the failure = %+v, want one unfinished try", failure)
	}
	if conn.syncCursor != "the next round" || conn.lastError != "" {
		t.Errorf("the connection = %+v, want the page saved and no error", conn)
	}
	line := pt.logLine("email: the code that reads a mail panicked")
	if stack := fmt.Sprint(line["stack"]); line["level"] != "ERROR" || line["reference"] != "microsoft:order-1" ||
		line["mailbox"] != pt.box.id.String() || !strings.Contains(stack, "TestARunSurvivesAMailThatPanics") {
		t.Errorf("the log says %v, want an error with the ids and the stack", line)
	}
	if strings.Contains(pt.logged.String(), "maria.perez") {
		t.Errorf("the log holds the panic value:\n%s", pt.logged)
	}
}

func TestARunReadsAMailListedTwiceOnce(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.setLastPage("", pt.order(1), pt.order(2), pt.order(1), pt.order(2))
	pt.failDownloads(errDownloadFailed, "order-1")

	pt.poll()

	pt.wantFetched("order-1", "order-2")
	if failure := pt.failure("order-1"); failure.attempts != 1 {
		t.Errorf("the failure = %+v, want one try", failure)
	}
}
