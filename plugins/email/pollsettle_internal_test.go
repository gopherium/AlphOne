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
	"github.com/jackc/pgx/v5"

	"github.com/gopherium/alphone/plugins/email/provider"
	"github.com/gopherium/alphone/sdk"
)

// faultLine is the message of the line a run logs when a fault begins or changes.
const faultLine = "email: could not read the mail of a mailbox"

// countsLine is the message of the line that counts the mail of a run.
const countsLine = "email: read the new mail of a mailbox"

// logMessages returns the message of every log line in order.
func (pt *pollTest) logMessages() []string {
	pt.t.Helper()
	return mapEach(loggedLines(pt.t, pt.logged), func(line map[string]any) string { return line["msg"].(string) })
}

// wantFault fails the test unless conn has its lease given back after its failed run number failedPolls, for lastError.
func wantFault(t *testing.T, conn connection, lastError string, failedPolls int) {
	t.Helper()
	if conn.lastError != lastError || conn.failedPolls != failedPolls || conn.leaseToken != uuid.Nil {
		t.Errorf("the connection = %+v, want the word %q after %d failed runs and no lease", conn, lastError, failedPolls)
	}
}

func TestARunEndsAndKeepsTheCursorOnAFaultThatMeetsEveryMail(t *testing.T) {
	t.Parallel()

	const minWait, maxWait = 4 * time.Minute, 8 * time.Minute
	pauseOf := func(pause time.Duration) error { return provider.ThrottledError{RetryAfter: pause} }
	for name, test := range map[string]struct {
		err              error
		lastError        string
		minWait, maxWait time.Duration
	}{
		"no answer":                {provider.ErrUnavailable, "unavailable", minWait, maxWait},
		"a pause of no length":     {pauseOf(0), "throttled", minWait, maxWait},
		"a pause of 10 seconds":    {pauseOf(10 * time.Second), "throttled", minWait, maxWait},
		"a pause of 20 minutes":    {pauseOf(20 * time.Minute), "throttled", 20 * time.Minute, 20 * time.Minute},
		"a pause of 3 days":        {pauseOf(72 * time.Hour), "throttled", 24 * time.Hour, 24 * time.Hour},
		"a link to another host":   {provider.ErrUnexpectedLink, "unexpected_link", minWait, maxWait},
		"a wrong secret":           {provider.ErrInvalidCredentials, "invalid_credentials", minWait, maxWait},
		"no right to read":         {provider.ErrAccessDenied, "access_denied", minWait, maxWait},
		"no such mailbox":          {provider.ErrMailboxNotFound, "mailbox_not_found", minWait, maxWait},
		"an error nobody foresees": {errors.New("the answer makes no sense"), "storage_error", minWait, maxWait},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			pt := newPollTest(t)
			setColumns(t, pt.pool, sdk.DefaultTenantID, "failed_polls = 2")
			pt.setPageBefore("the second page", "", pt.message("offer", strangerMail(), fromAddress("stranger@example.com")))
			fault := fmt.Errorf("microsoft: list the mail: %w", test.err)
			pt.provider.beforeList = func(cursor string) error {
				if cursor == "the second page" {
					return fault
				}
				return nil
			}

			conn := pt.poll()

			pt.wantFetched()
			wantFault(t, conn, test.lastError, 3)
			wantWait(t, conn, test.minWait, test.maxWait)
			if conn.syncCursor != "the second page" || !conn.lastPolledAt.IsZero() {
				t.Errorf("the connection = %+v, want its place kept and its round open", conn)
			}
			if line := pt.logLine(faultLine); line["level"] != "WARN" || line["last_error"] != test.lastError ||
				line["error"] != fault.Error() || line["workspace"] != sdk.DefaultTenantID.String() ||
				line["mailbox"] != pt.box.id.String() {
				t.Errorf("the log says %v, want the ids, the word and the error", line)
			}
		})
	}
}

func TestARunRecordsTheMailWhoseDownloadTheProviderDenies(t *testing.T) {
	t.Parallel()

	for name, test := range map[string]struct {
		err              error
		lastError        string
		minWait, maxWait time.Duration
	}{
		"no right to read": {provider.ErrAccessDenied, "access_denied", time.Minute, 2 * time.Minute},
		"no answer":        {provider.ErrUnavailable, "unavailable", time.Minute, 2 * time.Minute},
		"a wrong secret":   {provider.ErrInvalidCredentials, "invalid_credentials", time.Minute, 2 * time.Minute},
		"a pause": {
			provider.ThrottledError{RetryAfter: 5 * time.Minute}, "throttled", 5 * time.Minute, 5 * time.Minute,
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			pt := newPollTest(t)
			pt.setLastPage("", pt.orders(2)...)
			pt.failDownloads(fmt.Errorf("microsoft: download a mail: %w", test.err), "order-1")

			conn := pt.poll()

			pt.wantFetched("order-1")
			pt.wantFailedRefs("order-1")
			pt.wantRetry("order-1", providerError, time.Minute, time.Minute)
			wantFault(t, conn, test.lastError, 1)
			wantWait(t, conn, test.minWait, test.maxWait)
			if conn.syncCursor != "" {
				t.Errorf("the run stands at %q, want the start of the page", conn.syncCursor)
			}
			nextConn := pt.poll()
			pt.wantFetched("order-1", "order-2")
			wantFault(t, nextConn, "", 0)
			if nextConn.syncCursor != "the next round" {
				t.Errorf("the next run stands at %q, want the page behind it", nextConn.syncCursor)
			}
		})
	}
}

func TestARunGoesOnAfterOneStorageFailureAndEndsAfterTwoInARow(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.setLastPage("", pt.orders(5)...)
	saves := 0
	pt.store.hook = func(context.Context, uuid.UUID) error {
		if saves++; saves != 2 {
			return errStoreDown
		}
		return nil
	}

	conn := pt.poll()

	pt.wantFetched("order-1", "order-2", "order-3", "order-4")
	pt.wantFailedRefs("order-1", "order-3", "order-4")
	pt.wantRetry("order-4", fileStoreError, time.Minute, time.Minute)
	wantFault(t, conn, "storage_error", 1)
	wantWait(t, conn, time.Minute, 2*time.Minute)
	if conn.syncCursor != "" {
		t.Errorf("the run stands at %q, want the start of the page", conn.syncCursor)
	}
	if line := pt.logLine(faultLine); line["error"] != errMailsNotStored.Error() {
		t.Errorf("the log says %v, want that two mails in a row could not be stored", line)
	}
}

func TestARunEndsAfterTwoMailsInARowTheDatabaseDoesNotTake(t *testing.T) {
	t.Parallel()

	for code, isSetAside := range map[string]bool{"40001": false, "22023": true} {
		t.Run(code, func(t *testing.T) {
			t.Parallel()
			pt := newPollTest(t)
			pt.refuseNewMail(code)
			pt.setLastPage("", pt.orders(3)...)

			conn := pt.poll()

			pt.wantFetched("order-1", "order-2")
			wantFault(t, conn, "storage_error", 1)
			for _, id := range []string{"order-1", "order-2"} {
				if isSetAside {
					pt.wantSetAside(id, permanentDatabaseError)
					continue
				}
				pt.wantRetry(id, temporaryDatabaseError, time.Minute, time.Minute)
			}
		})
	}
}

func TestARunEndsAfterTwoDownloadsInARowThatNeverEnd(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.setLastPage("", pt.orders(5)...)
	pt.failDownloads(errDownloadTooSlow, "order-1", "order-3", "order-4")

	conn := pt.poll()

	pt.wantFetched("order-1", "order-2", "order-3", "order-4")
	pt.wantFailedRefs("order-1", "order-3", "order-4")
	pt.wantRetry("order-4", providerError, time.Minute, time.Minute)
	wantFault(t, conn, "unavailable", 1)
	wantWait(t, conn, time.Minute, 2*time.Minute)
	if line := pt.logLine(faultLine); line["error"] != errDownloadsTimedOut.Error() {
		t.Errorf("the log says %v, want that two downloads in a row ran out of time", line)
	}
}

func TestARunGoesOnAfterFailuresInARowOfDifferentKinds(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.setLastPage("", pt.orders(6)...)
	pt.provider.beforeFetch = func(_ context.Context, id string) error {
		return map[string]error{
			"order-1": errDownloadTooSlow, "order-3": errDownloadTooSlow, "order-4": errDownloadFailed,
			"order-5": errDownloadTooSlow,
		}[id]
	}
	pt.store.hook = func(context.Context, uuid.UUID) error { return errStoreDown }

	conn := pt.poll()

	pt.wantFetched("order-1", "order-2", "order-3", "order-4", "order-5", "order-6")
	wantFault(t, conn, "", 0)
	if conn.syncCursor != "the next round" {
		t.Errorf("the run stands at %q, want the page behind it", conn.syncCursor)
	}
}

func TestARunThatMakesNoProgressSettlesAsStalled(t *testing.T) {
	t.Parallel()

	for name, test := range map[string]struct {
		columns, want string
	}{
		"36 minutes without progress": {"last_progress_at = now() - interval '36 minutes'", ""},
		"38 minutes without progress": {"last_progress_at = now() - interval '38 minutes'", "stalled"},
		"a word from before": {
			"last_progress_at = now() - interval '38 minutes', last_error = 'throttled'", "throttled",
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			pt := newPollTest(t)
			setColumns(t, pt.pool, sdk.DefaultTenantID, test.columns+", failed_polls = 2")
			before := storedConnection(t, pt.pool, sdk.DefaultTenantID)
			pt.setLastPage("", pt.orders(2)...)
			pt.provider.beforeFetch = func(ctx context.Context, _ string) error {
				pt.spendBudget()
				return context.Cause(ctx)
			}

			conn := pt.poll()

			wantFault(t, conn, test.want, 2)
			wantWait(t, conn, 0, 0)
			if !conn.lastProgressAt.Equal(before.lastProgressAt) {
				t.Errorf("the last progress moved from %v to %v, want it as it was", before.lastProgressAt,
					conn.lastProgressAt)
			}
			if logsFault := slices.Contains(pt.logMessages(), faultLine); logsFault != (test.want == "stalled") {
				t.Errorf("the log holds a fault: %t, want one for a new word alone:\n%s", logsFault, pt.logged)
			}
			pt.provider.beforeFetch = nil
			wantFault(t, pt.poll(), "", 0)
		})
	}
}

func TestARunOfAClosedWorkspaceCallsNoProvider(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.gate.closed = true
	pt.setLastPage("", pt.order(1))
	setColumns(t, pt.pool, sdk.DefaultTenantID,
		"sync_cursor = 'the second page', last_error = 'throttled', failed_polls = 2")
	pt.fetcher.openMailbox = func(connection, string) provider.Provider {
		t.Error("the run opened the mailbox of a closed workspace")
		return pt.provider
	}

	conn := pt.poll()

	wantFault(t, conn, "throttled", 2)
	wantWait(t, conn, time.Minute, time.Minute)
	if conn.syncCursor != "the second page" || len(pt.provider.listCursors) != 0 || pt.logged.Len() != 0 {
		t.Errorf("the run stands at %q, listed %q and logged %s, want nothing done", conn.syncCursor, pt.provider.listCursors,
			pt.logged)
	}
}

func TestAWorkspaceThatClosesInTheMiddleKeepsTheCursor(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.setLastPage("", pt.orders(3)...)
	pt.storeFailure(pt.order(4), providerError)
	pt.provider.beforeFetch = func(context.Context, string) error {
		pt.gate.closed = true
		return nil
	}

	conn := pt.poll()

	pt.wantFetched("order-1")
	pt.wantFailedRefs("order-4")
	wantFault(t, conn, "", 0)
	wantWait(t, conn, time.Minute, time.Minute)
	if conn.syncCursor != "" || pt.mails() != 1 {
		t.Errorf("the run stands at %q with %d mails, want the start of the page and one mail", conn.syncCursor,
			pt.mails())
	}
}

func TestADisconnectInTheMiddleEndsTheRunBeforeTheNextMail(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.setLastPage("", pt.orders(3)...)
	pt.provider.beforeFetch = func(_ context.Context, id string) error {
		if id == "order-2" {
			return pgx.BeginFunc(t.Context(), pt.pool, func(tx pgx.Tx) error {
				_, err := deleteConnection(t.Context(), tx, sdk.DefaultTenantID)
				return err
			})
		}
		return nil
	}

	pt.fetcher.poll(t.Context(), pt.claim())

	pt.wantFetched("order-1", "order-2")
	pt.wantFailedRefs()
	if _, found, err := readConnection(t.Context(), pt.pool, sdk.DefaultTenantID); err != nil || found {
		t.Errorf("readConnection() = %t, %v, want no connection", found, err)
	}
	if messages := pt.logMessages(); !slices.Equal(messages, []string{countsLine}) {
		t.Errorf("the run logged %q, want its counts alone", messages)
	}
}

// loseLeaseAtList returns a step that takes the lease away while the provider lists the mail and answers err.
func loseLeaseAtList(err error) func(pt *pollTest, takeLease, stop func()) {
	return func(pt *pollTest, takeLease, _ func()) {
		pt.provider.beforeList = func(string) error { takeLease(); return err }
	}
}

// loseLeaseAtFetch returns a step that takes the lease away while the provider hands over a mail and answers err.
func loseLeaseAtFetch(err error) func(pt *pollTest, takeLease, stop func()) {
	return func(pt *pollTest, takeLease, _ func()) {
		pt.provider.beforeFetch = func(context.Context, string) error { takeLease(); return err }
	}
}

func TestARunThatLostItsLeaseWritesNothingMore(t *testing.T) {
	t.Parallel()

	for name, loseLease := range map[string]func(pt *pollTest, takeLease, stop func()){
		"before it writes a gap": func(pt *pollTest, takeLease, _ func()) {
			setColumns(pt.t, pt.pool, sdk.DefaultTenantID, "last_polled_at = now() - interval '40 days'")
			pt.gate.hook = takeLease
		},
		"before it starts a round over": loseLeaseAtList(provider.ErrCursorExpired),
		"before it settles a fault":     loseLeaseAtList(provider.ErrUnavailable),
		"before it saves a page": func(pt *pollTest, takeLease, _ func()) {
			pt.setPageBefore("the second page", "")
			pt.provider.beforeList = func(string) error { takeLease(); return nil }
		},
		"before it starts a try":                func(pt *pollTest, takeLease, _ func()) { pt.matcher.hook = takeLease },
		"while it stores a mail":                loseLeaseAtFetch(nil),
		"before it records a failed mail":       loseLeaseAtFetch(errDownloadFailed),
		"before it records a denied mail":       loseLeaseAtFetch(provider.ErrUnavailable),
		"before it records a mail that is gone": loseLeaseAtFetch(provider.ErrMessageNotFound),
		"before it skips a mail": func(pt *pollTest, takeLease, _ func()) {
			pt.provider.rawMails["order-1"] = strangerMail()
			loseLeaseAtFetch(nil)(pt, takeLease, nil)
		},
		"before it undoes a try": func(pt *pollTest, takeLease, stop func()) {
			pt.provider.beforeFetch = func(ctx context.Context, _ string) error {
				takeLease()
				stop()
				return context.Cause(ctx)
			}
		},
		"before it records a mail that is too slow": func(pt *pollTest, takeLease, _ func()) {
			pt.provider.beforeFetch = func(ctx context.Context, _ string) error {
				takeLease()
				pt.spendBudget()
				return context.Cause(ctx)
			}
		},
		"before it sets a mail aside": func(pt *pollTest, takeLease, _ func()) {
			setColumns(pt.t, pt.pool, sdk.DefaultTenantID, "last_polled_at = now()")
			pt.setLastPage("")
			pt.storeFailure(pt.order(2), attemptInterrupted, withUnfinishedTries(3))
			now := pt.fetcher.now
			pt.fetcher.now = func() time.Time {
				if len(pt.provider.listCursors) > 0 {
					takeLease()
				}
				return now()
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			pt := newPollTest(t)
			pt.setPageBefore("the second page", "", pt.order(1))
			ctx, stop := context.WithCancel(t.Context())
			var takenRow string
			loseLease(pt, func() {
				setColumns(t, pt.pool, sdk.DefaultTenantID, "lease_token = gen_random_uuid(), last_error = 'throttled'")
				takenRow = connectionRow(t, pt.pool, sdk.DefaultTenantID)
			}, stop)

			pt.pollIn(ctx)

			if row := connectionRow(t, pt.pool, sdk.DefaultTenantID); row != takenRow || takenRow == "" {
				t.Errorf("the connection = %s, want it as the other worker left it, %s", row, takenRow)
			}
			messages := slices.DeleteFunc(pt.logMessages(), func(message string) bool { return message == countsLine })
			if len(pt.provider.listCursors) > 1 || len(messages) != 0 {
				t.Errorf("the run listed at %q and logged %s, want it ended and its counts alone", pt.provider.listCursors,
					pt.logged)
			}
		})
	}
}

func TestARunReportsASecretItCannotDecrypt(t *testing.T) {
	t.Parallel()

	for name, causeFault := range map[string]func(pt *pollTest){
		"no encryption key": func(pt *pollTest) { pt.fetcher.encrypter = keylessEncrypter{} },
		"a secret of another workspace": func(pt *pollTest) {
			setColumns(pt.t, pt.pool, sdk.DefaultTenantID, "provider_secret = 'of another workspace'")
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			pt := newPollTest(t)
			causeFault(pt)
			pt.fetcher.openMailbox = func(connection, string) provider.Provider {
				t.Error("the run opened a mailbox whose secret it cannot read")
				return pt.provider
			}

			conn := pt.poll()

			wantFault(t, conn, "secret_unreadable", 1)
			wantWait(t, conn, time.Minute, 2*time.Minute)
			pt.logLine(faultLine)
		})
	}
}

// failingEncrypter is an encrypter whose key store does not answer.
type failingEncrypter struct {
	keylessEncrypter
}

// Decrypt returns errSettingsDown.
func (failingEncrypter) Decrypt(context.Context, string, []byte) ([]byte, error) {
	return nil, errSettingsDown
}

func TestARunReportsEachStepTheDatabaseFails(t *testing.T) {
	t.Parallel()

	for name, causeFault := range map[string]func(pt *pollTest){
		"the question whether the workspace takes mail": func(pt *pollTest) { pt.gate.err = errGateDown },
		"the read of the mailbox": func(pt *pollTest) {
			pt.exec("ALTER TABLE plugin_email.mailboxes RENAME TO moved_mailboxes")
		},
		"the write of the gap": func(pt *pollTest) {
			setColumns(pt.t, pt.pool, sdk.DefaultTenantID, "last_polled_at = now() - interval '40 days'")
			pt.exec("ALTER TABLE plugin_email.mailbox_connections ADD CHECK (gap_start IS NULL)")
		},
		"the read of the encryption key": func(pt *pollTest) { pt.fetcher.encrypter = failingEncrypter{} },
		"the write of a round that starts over": func(pt *pollTest) {
			setColumns(pt.t, pt.pool, sdk.DefaultTenantID, "sync_cursor = 'an old place'")
			pt.exec("ALTER TABLE plugin_email.mailbox_connections ADD CHECK (restarted_rounds = 0)")
			pt.provider.beforeList = func(string) error { return provider.ErrCursorExpired }
		},
		"the match of the contacts": func(pt *pollTest) { pt.matcher.err = errMatchDown },
		"the read of the known mail": func(pt *pollTest) {
			pt.exec("ALTER TABLE plugin_email.provider_refs RENAME TO moved_provider_refs")
		},
		"the start of a try": func(pt *pollTest) {
			pt.exec("ALTER TABLE plugin_email.failed_mail ADD CHECK (false)")
		},
		"the end of a failed try": func(pt *pollTest) {
			pt.exec("ALTER TABLE plugin_email.failed_mail ADD CHECK (reason = 'interrupted')")
			pt.failDownloads(errDownloadFailed, "order-1")
		},
		"the skip of a mail that names nobody": func(pt *pollTest) {
			pt.setLastPage("", pt.message("offer", strangerMail()))
			pt.exec("ALTER TABLE plugin_email.mailbox_connections ADD CHECK (skipped_refs = '{}')")
		},
		"the write of the page": func(pt *pollTest) {
			pt.exec("ALTER TABLE plugin_email.mailbox_connections ADD CHECK (sync_cursor = '')")
		},
		"the read of the mail to try again": func(pt *pollTest) {
			pt.exec("ALTER TABLE plugin_email.failed_mail ALTER COLUMN sent_copy DROP NOT NULL")
			pt.storeFailure(pt.order(2), providerError)
			pt.exec("UPDATE plugin_email.failed_mail SET sent_copy = NULL")
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			pt := newPollTest(t)
			pt.setLastPage("", pt.order(1))
			causeFault(pt)

			conn := pt.poll()

			wantFault(t, conn, "storage_error", 1)
			wantWait(t, conn, time.Minute, 2*time.Minute)
			pt.logLine(faultLine)
		})
	}
}

func TestARunLogsAFaultOnceUntilItChanges(t *testing.T) {
	t.Parallel()

	const againLine = "email: the mail of a mailbox is read again"
	pt := newPollTest(t)
	setColumns(t, pt.pool, sdk.DefaultTenantID, "last_polled_at = now()")
	for i, step := range []struct {
		err  error
		want []string
	}{
		{nil, nil},
		{provider.ErrUnavailable, []string{faultLine}},
		{provider.ErrUnavailable, nil},
		{provider.ErrAccessDenied, []string{faultLine}},
		{provider.ErrAccessDenied, nil},
		{nil, []string{againLine}},
		{nil, nil},
		{provider.ErrAccessDenied, []string{faultLine}},
	} {
		pt.logged.Reset()
		pt.provider.beforeList = func(string) error { return step.err }

		pt.poll()

		if messages := pt.logMessages(); !slices.Equal(messages, step.want) {
			t.Errorf("run %d logged %q, want %q", i+1, messages, step.want)
		}
		if slices.Contains(step.want, againLine) {
			if line := pt.logLine(againLine); line["level"] != "INFO" || line["last_error"] != "access_denied" {
				t.Errorf("the log says %v, want the word that is over", line)
			}
		}
	}
}

func TestARunLogsASettleThatFailsOnce(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	setColumns(t, pt.pool, sdk.DefaultTenantID, "last_polled_at = now()")
	pt.provider.beforeList = func(string) error { return provider.ErrUnavailable }
	conn := pt.claim()
	pt.exec("ALTER TABLE plugin_email.mailbox_connections ADD CHECK (lease_token IS NOT NULL)")

	pt.fetcher.poll(t.Context(), conn)

	storedConn := storedConnection(t, pt.pool, sdk.DefaultTenantID)
	if storedConn.leaseToken != conn.leaseToken || storedConn.lastError != "" {
		t.Errorf("the connection = %+v, want its lease left to run out", storedConn)
	}
	if messages := pt.logMessages(); len(messages) != 1 {
		t.Errorf("the run logged %q, want one line", messages)
	}
	if line := pt.logLine("email: could not settle a mailbox"); line["level"] != "ERROR" ||
		line["mailbox"] != pt.box.id.String() || !strings.Contains(fmt.Sprint(line["error"]), "settle the mailbox") {
		t.Errorf("the log says %v, want an error with the ids", line)
	}
}

func TestAStoppedRunKeepsTheFaultThatEndedIt(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.setLastPage("", pt.orders(2)...)
	ctx, stop := context.WithCancel(t.Context())
	pt.provider.beforeList = func(string) error { stop(); return provider.ErrAccessDenied }

	conn := pt.pollIn(ctx)

	wantFault(t, conn, "access_denied", 1)
}

func TestNoLogLineHoldsAnAddressASubjectOrASecret(t *testing.T) {
	t.Parallel()

	privateErr := errors.New("no room for Order 1 of maria.perez@example.com with " + clientSecret)
	for name, causeFault := range map[string]func(pt *pollTest){
		"a mail that panics": func(pt *pollTest) {
			pt.store.hook = func(context.Context, uuid.UUID) error { panic(privateErr.Error()) }
		},
		"a file store that names the mail": func(pt *pollTest) {
			pt.store.hook = func(context.Context, uuid.UUID) error { return privateErr }
		},
		"a database that names the mail": func(pt *pollTest) { pt.refuseNewMail("40001") },
		"a download that fails": func(pt *pollTest) {
			pt.failDownloads(privateErr, "order-1", "order-2", "order-3")
		},
		"a stored mail": func(*pollTest) {},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			pt := newPollTest(t)
			pt.setLastPage("", pt.orders(3)...)
			causeFault(pt)

			pt.poll()

			if len(pt.logMessages()) == 0 {
				t.Error("the run logged nothing, want the lines this test reads")
			}
		})
	}
}
