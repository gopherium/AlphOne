// SPDX-License-Identifier: Elastic-2.0

package email

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/gopherium/alphone/plugins/email/provider"
	"github.com/gopherium/alphone/sdk"
)

// failingRef is the provider reference of the mail the failure tests set aside.
const failingRef = "file:failing"

// retryWindow is how long a mail may keep failing in the failure tests.
const retryWindow = 6 * time.Hour

// storageReasons lists the reasons an ingest sets a mail aside for.
var storageReasons = []string{"permanent_database_error", "temporary_database_error", "file_store_error"}

// attemptReasons lists the reasons a read of a connected mailbox writes for one try of a mail.
var attemptReasons = []string{"provider_error", "not_found", "interrupted", "too_slow", "panic"}

// failingMailbox returns a pool over a migrated database whose default workspace holds a mailbox, beside the mailbox.
func failingMailbox(t *testing.T) (*pgxpool.Pool, mailbox) {
	t.Helper()
	pool := newMigratedPool(t)
	return pool, storeMailbox(t, pool, sdk.DefaultTenantID)
}

// record sets the mail ref names aside in the default workspace for reason, failed at failedAt.
func record(t *testing.T, db statementRunner, box mailbox, ref, reason string, failedAt time.Time) {
	t.Helper()
	if err := recordFailure(t.Context(), db, sdk.DefaultTenantID, box.id, ref, reason, failedAt); err != nil {
		t.Fatalf("recordFailure() error = %v, want nil", err)
	}
}

// heldFailure reads the failure of the mail ref names in the default workspace, failing the test when there is none.
func heldFailure(t *testing.T, db rowQuerier, box mailbox, ref string) failedMail {
	t.Helper()
	failure, found, err := readFailedMail(t.Context(), db, sdk.DefaultTenantID, box.id, ref)
	if err != nil || !found {
		t.Fatalf("readFailedMail() = %+v, %t, %v, want the failure", failure, found, err)
	}
	return failure
}

func TestMigrateCreatesTheFailedMailTable(t *testing.T) {
	t.Parallel()

	pool := newMigratedPool(t)

	if !tableExists(t, pool, "plugin_email.failed_mail") {
		t.Error("migrate() left out plugin_email.failed_mail, want it created")
	}
}

func TestTheFailedMailTableTakesTheEightReasonsOnly(t *testing.T) {
	t.Parallel()

	pool, box := failingMailbox(t)
	for _, reason := range slices.Concat(storageReasons, attemptReasons) {
		record(t, pool, box, "file:"+reason, reason, mailReceived)
	}

	err := recordFailure(t.Context(), pool, sdk.DefaultTenantID, box.id, failingRef, "database", mailReceived)

	if code := pgCode(err); code != checkViolation {
		t.Errorf("recordFailure() with the reason database error = %v, want the check to reject it", err)
	}
}

func TestFailureReasonNamesWhatFailed(t *testing.T) {
	t.Parallel()

	for name, test := range map[string]struct {
		err  error
		want string
	}{
		"a value the database refuses": {&pgconn.PgError{Code: "22P02"}, permanentDatabaseError},
		"a broken check":               {&pgconn.PgError{Code: checkViolation}, permanentDatabaseError},
		"a broken unique key":          {&pgconn.PgError{Code: "23505"}, permanentDatabaseError},
		"a wrapped broken check": {
			fmt.Errorf("email: insert message: %w", &pgconn.PgError{Code: checkViolation}), permanentDatabaseError,
		},
		"a lost serialization":       {&pgconn.PgError{Code: "40001"}, temporaryDatabaseError},
		"a lost connection":          {&pgconn.PgError{Code: "08006"}, temporaryDatabaseError},
		"a server that restarts":     {&pgconn.PgError{Code: "57P03"}, temporaryDatabaseError},
		"a cancelled caller":         {context.Canceled, temporaryDatabaseError},
		"a mail already stored":      {errAlreadyStored, temporaryDatabaseError},
		"a run the sweep took":       {errFilesSwept, temporaryDatabaseError},
		"a file store that is down":  {fmt.Errorf("%w: %w", errFileStore, errStoreDown), fileStoreError},
		"a file store over postgres": {fmt.Errorf("%w: %w", errFileStore, &pgconn.PgError{Code: "23505"}), fileStoreError},
		"a failed download":          {fmt.Errorf("read: %w: %w", errDownload, errDownloadFailed), providerError},
		"a download out of time":     {fmt.Errorf("read: %w: %w", errDownload, context.DeadlineExceeded), providerError},
		"a mail that is gone":        {fmt.Errorf("read: %w: %w", errDownload, provider.ErrMessageNotFound), mailNotFound},
		"a panic":                    {errMailPanicked, attemptPanicked},
	} {
		if got := failureReason(test.err); got != test.want {
			t.Errorf("failureReason() of %s = %q, want %q", name, got, test.want)
		}
	}
}

func TestRecordFailureKeepsTheReferenceAndTheReasonOnly(t *testing.T) {
	t.Parallel()

	pool, box := failingMailbox(t)
	reason := failureReason(fmt.Errorf("rejected maria.perez@example.com: %w", &pgconn.PgError{Code: checkViolation}))

	record(t, pool, box, failingRef, reason, mailReceived)

	var row string
	if err := pool.QueryRow(t.Context(), `SELECT (to_jsonb(f) - 'first_failed_at' - 'last_failed_at')::text
		FROM plugin_email.failed_mail f`).Scan(&row); err != nil {
		t.Fatalf("reading the failure: %v", err)
	}
	columns := map[string]any{}
	if err := json.Unmarshal([]byte(row), &columns); err != nil {
		t.Fatalf("decoding the failure %s: %v", row, err)
	}
	want := map[string]any{
		"tenant_id": sdk.DefaultTenantID.String(), "mailbox_id": box.id.String(), "provider_ref": failingRef,
		"reason": permanentDatabaseError, "attempts": float64(1), "received_at": nil, "sent_copy": false,
		"backfill": false, "provider_thread_id": "", "unfinished_attempts": float64(0), "next_attempt_at": nil,
	}
	if !reflect.DeepEqual(columns, want) {
		t.Errorf("the failure holds %v beside its two times, want only the reference, a fixed reason and the attempts %v",
			columns, want)
	}
	if failure := heldFailure(t, pool, box, failingRef); !failure.firstFailedAt.Equal(mailReceived) ||
		!failure.lastFailedAt.Equal(mailReceived) {
		t.Errorf("the failure = %+v, want it first and last failed at %v", failure, mailReceived)
	}
	if strings.Contains(row, "@") {
		t.Errorf("the failure %s names an address, want none", row)
	}
}

func TestRecordFailureCountsEachAttemptAndKeepsTheFirstTime(t *testing.T) {
	t.Parallel()

	pool, box := failingMailbox(t)
	record(t, pool, box, failingRef, temporaryDatabaseError, mailReceived)

	record(t, pool, box, failingRef, permanentDatabaseError, mailReceived.Add(time.Hour))

	want := failedMail{
		reason: permanentDatabaseError, firstFailedAt: mailReceived, lastFailedAt: mailReceived.Add(time.Hour), attempts: 2,
	}
	if got := heldFailure(t, pool, box, failingRef); !reflect.DeepEqual(got, want) {
		t.Errorf("the failure after two attempts = %+v, want %+v", got, want)
	}
}

func TestRecordFailureCountsAnInterruptedTryOnce(t *testing.T) {
	t.Parallel()

	pool, box := failingMailbox(t)
	nextAttempt := mailReceived.Add(time.Minute)
	interrupted := failedMailAt(failingRef, attemptInterrupted, mailReceived, nextAttempt)
	interrupted.failure.attempts, interrupted.failure.unfinishedAttempts = 2, 2
	storeFailures(t, pool, sdk.DefaultTenantID, box, interrupted)

	record(t, pool, box, failingRef, temporaryDatabaseError, mailReceived.Add(time.Second))

	want := failedMail{
		reason: temporaryDatabaseError, firstFailedAt: mailReceived, lastFailedAt: mailReceived.Add(time.Second),
		attempts: 2, nextAttemptAt: nextAttempt,
	}
	if got := heldFailure(t, pool, box, failingRef); got != want {
		t.Errorf("the failure of a started try = %+v, want the try counted once and finished, %+v", got, want)
	}
}

func TestRecordFailureKeepsEachReferenceAndWorkspaceApart(t *testing.T) {
	t.Parallel()

	pool, box := failingMailbox(t)
	acme := storeWorkspace(t, pool)
	acmeBox := storeMailbox(t, pool, acme)
	record(t, pool, box, failingRef, temporaryDatabaseError, mailReceived)
	record(t, pool, box, "file:other", temporaryDatabaseError, mailReceived)
	if err := recordFailure(t.Context(), pool, acme, acmeBox.id, failingRef, temporaryDatabaseError,
		mailReceived); err != nil {
		t.Fatalf("recordFailure() in Acme error = %v, want nil", err)
	}

	if attempts := heldFailure(t, pool, box, failingRef).attempts; attempts != 1 {
		t.Errorf("the failure counts %d attempts, want 1, each reference and workspace apart", attempts)
	}
	if rows := countRows(t, pool, "SELECT count(*) FROM plugin_email.failed_mail WHERE attempts = $1", 1); rows != 3 {
		t.Errorf("failed_mail holds %d rows of one attempt, want 3", rows)
	}
}

func TestReadFailedMailAnswersNoneForAMailThatNeverFailed(t *testing.T) {
	t.Parallel()

	pool, box := failingMailbox(t)

	failure, found, err := readFailedMail(t.Context(), pool, sdk.DefaultTenantID, box.id, failingRef)

	if err != nil || found || failure != (failedMail{}) {
		t.Errorf("readFailedMail() = %+v, %t, %v, want none", failure, found, err)
	}
}

func TestReadFailedMailLeavesOutAnotherWorkspacesFailure(t *testing.T) {
	t.Parallel()

	pool, box := failingMailbox(t)
	record(t, pool, box, failingRef, permanentDatabaseError, mailReceived)

	_, found, err := readFailedMail(t.Context(), pool, storeWorkspace(t, pool), box.id, failingRef)

	if err != nil || found {
		t.Errorf("readFailedMail() in Acme = %t, %v, want none", found, err)
	}
}

func TestIsSetAsideAtOnceForAPermanentErrorAndPastTheWindowForAnyOther(t *testing.T) {
	t.Parallel()

	for name, test := range map[string]struct {
		reason string
		after  time.Duration
		want   bool
	}{
		"a permanent error at once":            {permanentDatabaseError, 0, true},
		"a temporary error at once":            {temporaryDatabaseError, 0, false},
		"a temporary error at the window":      {temporaryDatabaseError, retryWindow, false},
		"a temporary error past the window":    {temporaryDatabaseError, retryWindow + time.Second, true},
		"a file store error past the window":   {fileStoreError, retryWindow + time.Second, true},
		"a file store error inside the window": {fileStoreError, time.Hour, false},
	} {
		failure := failedMail{reason: test.reason, firstFailedAt: mailReceived, lastFailedAt: mailReceived, attempts: 1}

		if got := failure.isSetAside(mailReceived.Add(test.after), retryWindow); got != test.want {
			t.Errorf("isSetAside() of %s = %t, want %t", name, got, test.want)
		}
	}
}

func TestAnInterruptedMailIsNeverSetAsideByIngest(t *testing.T) {
	t.Parallel()

	failure := failedMail{
		reason: attemptInterrupted, firstFailedAt: mailReceived, lastFailedAt: mailReceived, attempts: 5,
		unfinishedAttempts: 5,
	}

	if failure.isSetAside(mailReceived.Add(retryWindow+time.Second), retryWindow) {
		t.Error("isSetAside() of an interrupted mail past the window = true, want its next try read")
	}
}

// microsoftRef is the provider reference of the mail the tests of a try read from a connected mailbox.
const microsoftRef = "microsoft:AAMkAGI2"

// mustStartAttempt starts a try of the mail in under the lease of conn, failing the test on an error.
func mustStartAttempt(t *testing.T, db statementRunner, conn connection, in Incoming, wait time.Duration) {
	t.Helper()
	if err := startAttempt(t.Context(), db, conn, in, wait); err != nil {
		t.Fatalf("startAttempt() error = %v, want nil", err)
	}
}

func TestStartAttemptLeavesAllASecondTryNeeds(t *testing.T) {
	t.Parallel()

	pool, conn := claimedConnection(t)
	box := mailbox{id: conn.mailboxID}
	startTime := databaseTime(t, pool)
	in := Incoming{
		MailboxID: conn.mailboxID, ProviderRef: microsoftRef, ProviderThreadID: "microsoft:conversation",
		ReceivedAt: mailReceived, SentCopy: true, Backfill: true,
	}

	mustStartAttempt(t, pool, conn, in, time.Minute)

	failure := heldFailure(t, pool, box, microsoftRef)
	want := failedMail{
		reason: attemptInterrupted, firstFailedAt: failure.firstFailedAt, lastFailedAt: failure.firstFailedAt,
		attempts: 1, unfinishedAttempts: 1, nextAttemptAt: failure.firstFailedAt.Add(time.Minute),
	}
	if failure != want || !isRecent(t, pool, failure.firstFailedAt, startTime) {
		t.Errorf("the failure of a started try = %+v, want it interrupted now and tried a minute later, %+v", failure, want)
	}
	if mails, err := readDueMails(t.Context(), pool, conn, 10); err != nil || len(mails) != 0 {
		t.Errorf("readDueMails() before the next try = %+v, %v, want none", mails, err)
	}
	_, err := pool.Exec(t.Context(), "UPDATE plugin_email.failed_mail SET next_attempt_at = first_failed_at")
	if err != nil {
		t.Fatalf("letting the next try come: %v", err)
	}
	want.nextAttemptAt = failure.firstFailedAt
	mails, err := readDueMails(t.Context(), pool, conn, 10)
	if err != nil || !reflect.DeepEqual(mails, []dueMail{{in: in, failure: want}}) {
		t.Errorf("readDueMails() = %+v, %v, want the mail as the first try had it, %+v", mails, err, in)
	}
}

func TestStartAttemptFillsAFailureWithNoReceivedTime(t *testing.T) {
	t.Parallel()

	pool, conn := claimedConnection(t)
	record(t, pool, mailbox{id: conn.mailboxID}, microsoftRef, temporaryDatabaseError, mailReceived)
	in := Incoming{
		MailboxID: conn.mailboxID, ProviderRef: microsoftRef, ProviderThreadID: "microsoft:conversation",
		ReceivedAt: mailReceived, SentCopy: true, Backfill: true,
	}

	mustStartAttempt(t, pool, conn, in, 0)

	if mails, err := readDueMails(t.Context(), pool, conn, 10); err != nil || len(mails) != 1 ||
		!reflect.DeepEqual(mails[0].in, in) {
		t.Errorf("readDueMails() = %+v, %v, want all a second try needs, %+v", mails, err, in)
	}
}

func TestStartAttemptOfAFailedMailCountsTheTryAndKeepsTheFirstTime(t *testing.T) {
	t.Parallel()

	pool, conn := claimedConnection(t)
	box := mailbox{id: conn.mailboxID}
	mail := failedMailAt(microsoftRef, attemptTooSlow, mailReceived, mailReceived)
	mail.failure.attempts, mail.failure.unfinishedAttempts, mail.in.Backfill = 4, 1, true
	storeFailures(t, pool, sdk.DefaultTenantID, box, mail)

	mustStartAttempt(t, pool, conn, mail.in, 8*time.Minute)

	failure := heldFailure(t, pool, box, microsoftRef)
	want := failedMail{
		reason: attemptInterrupted, firstFailedAt: mailReceived, lastFailedAt: failure.lastFailedAt, attempts: 5,
		unfinishedAttempts: 2, nextAttemptAt: failure.lastFailedAt.Add(8 * time.Minute),
	}
	if failure != want || !isRecent(t, pool, failure.lastFailedAt, conn.readAt) {
		t.Errorf("the failure of the next try = %+v, want %+v", failure, want)
	}
}

func TestFailAttemptStoresTheReasonAndTheNextTry(t *testing.T) {
	t.Parallel()

	pool, conn := claimedConnection(t)
	box := mailbox{id: conn.mailboxID}
	for reason, unfinished := range map[string]int{
		temporaryDatabaseError: 0, fileStoreError: 0, providerError: 0, mailNotFound: 0,
		attemptInterrupted: 2, attemptTooSlow: 2, attemptPanicked: 2,
	} {
		in := Incoming{ProviderRef: "microsoft:" + reason, ReceivedAt: mailReceived}
		mustStartAttempt(t, pool, conn, in, time.Minute)
		mustStartAttempt(t, pool, conn, in, time.Minute)
		startTime := databaseTime(t, pool)

		err := failAttempt(t.Context(), pool, conn, in.ProviderRef, reason, 4*time.Minute)

		failure := heldFailure(t, pool, box, in.ProviderRef)
		want := failedMail{
			reason: reason, firstFailedAt: failure.firstFailedAt, lastFailedAt: failure.lastFailedAt, attempts: 2,
			unfinishedAttempts: unfinished, nextAttemptAt: failure.lastFailedAt.Add(4 * time.Minute),
		}
		if err != nil || failure != want || !isRecent(t, pool, failure.lastFailedAt, startTime) {
			t.Errorf("failAttempt() for %s = %v and the failure = %+v, want %+v", reason, err, failure, want)
		}
	}
}

func TestSetMailAsideLeavesNoNextTry(t *testing.T) {
	t.Parallel()

	pool, conn := claimedConnection(t)
	mustStartAttempt(t, pool, conn, Incoming{ProviderRef: microsoftRef, ReceivedAt: mailReceived}, time.Minute)

	err := setMailAside(t.Context(), pool, conn, microsoftRef, attemptInterrupted)

	failure := heldFailure(t, pool, mailbox{id: conn.mailboxID}, microsoftRef)
	if err != nil || failure.reason != attemptInterrupted || failure.unfinishedAttempts != 1 ||
		!failure.nextAttemptAt.IsZero() {
		t.Errorf("setMailAside() = %v and the failure = %+v, want it kept with no next try", err, failure)
	}
}

func TestUndoAttemptLeavesTheMailAsItWasBeforeTheTry(t *testing.T) {
	t.Parallel()

	pool, conn := claimedConnection(t)
	box := mailbox{id: conn.mailboxID}
	newMail := Incoming{ProviderRef: "microsoft:never-failed", ReceivedAt: mailReceived}
	failed := failedMailAt(microsoftRef, providerError, mailReceived, mailReceived.Add(time.Hour))
	failed.failure.lastFailedAt, failed.failure.attempts = mailReceived.Add(time.Minute), 3
	setAside := failedMailAt("microsoft:set-aside", attemptPanicked, mailReceived, time.Time{})
	setAside.failure.attempts, setAside.failure.unfinishedAttempts = 4, 3
	storeFailures(t, pool, sdk.DefaultTenantID, box, failed, setAside)

	for _, mail := range []dueMail{{in: newMail}, failed, setAside} {
		mustStartAttempt(t, pool, conn, mail.in, time.Minute)
		if err := undoAttempt(t.Context(), pool, conn, mail.in.ProviderRef, mail.failure); err != nil {
			t.Errorf("undoAttempt() of %s error = %v, want nil", mail.in.ProviderRef, err)
		}
		failure, _, err := readFailedMail(t.Context(), pool, sdk.DefaultTenantID, box.id, mail.in.ProviderRef)
		if err != nil || failure != mail.failure {
			t.Errorf("the failure of %s = %+v, %v, want it as before the try, %+v", mail.in.ProviderRef, failure, err,
				mail.failure)
		}
	}
	want := []string{microsoftRef, "microsoft:set-aside"}
	if refs := failedRefs(t, pool, sdk.DefaultTenantID); !slices.Equal(refs, want) {
		t.Errorf("the workspace keeps the failures %q, want no trace of the mail that never failed", refs)
	}
}

func TestSkipMailDeletesTheFailureAndKeepsTheReference(t *testing.T) {
	t.Parallel()

	pool, conn := claimedConnection(t)
	mustStartAttempt(t, pool, conn, Incoming{ProviderRef: microsoftRef, ReceivedAt: mailReceived}, time.Minute)
	mustStartAttempt(t, pool, conn, Incoming{ProviderRef: "microsoft:other", ReceivedAt: mailReceived}, time.Minute)

	for _, ref := range []string{microsoftRef, "microsoft:with-no-failure"} {
		if err := skipMail(t.Context(), pool, conn, ref); err != nil {
			t.Errorf("skipMail() of %s error = %v, want nil", ref, err)
		}
	}

	if refs := failedRefs(t, pool, sdk.DefaultTenantID); !slices.Equal(refs, []string{"microsoft:other"}) {
		t.Errorf("the workspace keeps the failures %q, want the mail that was not skipped", refs)
	}
	if rows := countRows(t, pool, "SELECT count(*) FROM plugin_email.mailbox_connections WHERE skipped_refs = $1",
		[]string{microsoftRef, "microsoft:with-no-failure"}); rows != 1 {
		t.Error("the connection holds other skipped references, want both in their order")
	}
}

func TestADisconnectWaitsForATryThatIsBeingStored(t *testing.T) {
	t.Parallel()

	pool, conn := claimedConnection(t)
	attempt, disconnect := beginTx(t, pool), beginTx(t, pool)
	mustStartAttempt(t, attempt, conn, Incoming{ProviderRef: microsoftRef, ReceivedAt: mailReceived}, time.Minute)
	if _, err := disconnect.Exec(t.Context(), heldLockTimeout); err != nil {
		t.Fatalf("bounding the lock wait of the disconnect: %v", err)
	}

	_, err := deleteConnection(t.Context(), disconnect, sdk.DefaultTenantID)

	if pgCode(err) != lockNotGranted {
		t.Fatalf("deleteConnection() beside an open try error = %v, want it to wait", err)
	}
	if err := attempt.Commit(t.Context()); err != nil {
		t.Fatalf("committing the try: %v", err)
	}
	deletedFailures, err := deleteConnection(t.Context(), beginTx(t, pool), sdk.DefaultTenantID)
	if err != nil || deletedFailures != 1 {
		t.Errorf("deleteConnection() after the try = %d, %v, want its failed mail deleted", deletedFailures, err)
	}
}

func TestReadDueMailsAnswersTheLongestOverdueFirst(t *testing.T) {
	t.Parallel()

	pool, conn := claimedConnection(t)
	box, now := mailbox{id: conn.mailboxID}, databaseTime(t, pool)
	storeFailures(t, pool, sdk.DefaultTenantID, box,
		failedMailAt("microsoft:third", providerError, mailReceived, now.Add(-time.Minute)),
		failedMailAt("microsoft:first", providerError, mailReceived, now.Add(-time.Hour)),
		failedMailAt("microsoft:second", providerError, mailReceived, now.Add(-time.Minute)),
		failedMailAt("microsoft:later", providerError, mailReceived, now.Add(time.Hour)),
		failedMailAt("microsoft:set-aside", providerError, mailReceived, time.Time{}))

	for limit, want := range map[int][]string{
		2: {"microsoft:first", "microsoft:second"}, 10: {"microsoft:first", "microsoft:second", "microsoft:third"},
	} {
		mails, err := readDueMails(t.Context(), pool, conn, limit)

		if refs := mapEach(mails, func(mail dueMail) string { return mail.in.ProviderRef }); err != nil ||
			!slices.Equal(refs, want) {
			t.Errorf("readDueMails() of at most %d = %q, %v, want %q", limit, refs, err, want)
		}
	}
}

func TestReadDueMailsLeavesOutAFailureWithNoReceivedTime(t *testing.T) {
	t.Parallel()

	pool, conn := claimedConnection(t)
	record(t, pool, mailbox{id: conn.mailboxID}, microsoftRef, temporaryDatabaseError, mailReceived)
	if err := failAttempt(t.Context(), pool, conn, microsoftRef, temporaryDatabaseError, 0); err != nil {
		t.Fatalf("failAttempt() error = %v, want nil", err)
	}

	mails, err := readDueMails(t.Context(), pool, conn, 10)

	if err != nil || len(mails) != 0 {
		t.Errorf("readDueMails() = %+v, %v, want no mail and no error", mails, err)
	}
}

func TestReadSetAsideMailsAnswersTheNewestFirstAndCountsAll(t *testing.T) {
	t.Parallel()

	pool, conn := claimedConnection(t)
	box, later := mailbox{id: conn.mailboxID}, mailReceived.Add(time.Hour)
	acme := storeWorkspace(t, pool)
	storeFailures(t, pool, sdk.DefaultTenantID, box,
		failedMailAt("microsoft:older", providerError, mailReceived, time.Time{}),
		failedMailAt("microsoft:newer", attemptPanicked, later, time.Time{}),
		failedMailAt("microsoft:oldest", providerError, mailReceived.Add(-time.Hour), time.Time{}),
		failedMailAt("microsoft:waiting", providerError, later, later))
	record(t, pool, box, failingRef, permanentDatabaseError, mailReceived)

	page, err := readSetAsideMails(t.Context(), pool, sdk.DefaultTenantID, 2)

	want := setAsidePage{total: 3, items: []setAsideMail{
		{receivedAt: later, reason: attemptPanicked}, {receivedAt: mailReceived, reason: providerError},
	}}
	if err != nil || !reflect.DeepEqual(page, want) {
		t.Errorf("readSetAsideMails() = %+v, %v, want %+v", page, err, want)
	}
	if none, err := readSetAsideMails(t.Context(), pool, acme, 2); err != nil || none.total != 0 || len(none.items) != 0 {
		t.Errorf("readSetAsideMails() in another workspace = %+v, %v, want none", none, err)
	}
}

func TestCountMailsToRetryLeavesOutAFirstTryAndTheMailSetAside(t *testing.T) {
	t.Parallel()

	pool, conn := claimedConnection(t)
	box, now := mailbox{id: conn.mailboxID}, databaseTime(t, pool)
	acme := storeWorkspace(t, pool)
	storeFailures(t, pool, sdk.DefaultTenantID, box,
		failedMailAt("microsoft:due", providerError, mailReceived, now),
		failedMailAt("microsoft:waiting", temporaryDatabaseError, mailReceived, now.Add(time.Hour)),
		failedMailAt("microsoft:second-try", providerError, mailReceived, now),
		failedMailAt("microsoft:died", attemptInterrupted, mailReceived, now),
		failedMailAt("microsoft:set-aside", providerError, mailReceived, time.Time{}))
	for _, ref := range []string{
		"microsoft:first-try", "microsoft:other-first-try", "microsoft:second-try", "microsoft:failed-first-try",
	} {
		mustStartAttempt(t, pool, conn, Incoming{ProviderRef: ref, ReceivedAt: mailReceived}, time.Minute)
	}
	err := failAttempt(t.Context(), pool, conn, "microsoft:failed-first-try", providerError, time.Minute)
	if err != nil {
		t.Fatalf("failAttempt() error = %v, want nil", err)
	}

	count, err := countMailsToRetry(t.Context(), pool, sdk.DefaultTenantID, claimLease)

	if err != nil || count != 5 {
		t.Errorf("countMailsToRetry() = %d, %v, want the due, the waiting, the one at its second try, the one whose "+
			"first try failed and the one whose run died", count, err)
	}
	if acmeCount, err := countMailsToRetry(t.Context(), pool, acme, claimLease); err != nil || acmeCount != 0 {
		t.Errorf("countMailsToRetry() in another workspace = %d, %v, want none", acmeCount, err)
	}
}

func TestDeleteFailedMailRemovesOnlyItsReference(t *testing.T) {
	t.Parallel()

	pool, box := failingMailbox(t)
	record(t, pool, box, failingRef, temporaryDatabaseError, mailReceived)
	record(t, pool, box, "file:other", temporaryDatabaseError, mailReceived)
	tx := beginTx(t, pool)

	if err := deleteFailedMail(t.Context(), tx, sdk.DefaultTenantID, box.id, failingRef); err != nil {
		t.Fatalf("deleteFailedMail() error = %v, want nil", err)
	}

	if _, found, err := readFailedMail(t.Context(), tx, sdk.DefaultTenantID, box.id, failingRef); err != nil || found {
		t.Errorf("readFailedMail() after the delete = %t, %v, want none", found, err)
	}
	heldFailure(t, tx, box, "file:other")
}

func TestFailureStatementsReportAnEndedTransaction(t *testing.T) {
	t.Parallel()

	tx := endedTx(t)
	ctx, id := t.Context(), uuid.Must(uuid.NewV7())
	for prefix, call := range map[string]func() error{
		"email: set the mail aside: ": func() error {
			return recordFailure(ctx, tx, sdk.DefaultTenantID, id, failingRef, temporaryDatabaseError, mailReceived)
		},
		"email: read the failure of a mail: ": func() error {
			_, _, err := readFailedMail(ctx, tx, sdk.DefaultTenantID, id, failingRef)
			return err
		},
		"email: delete the failure of a mail: ": func() error {
			return deleteFailedMail(ctx, tx, sdk.DefaultTenantID, id, failingRef)
		},
		"email: make the failed mail due: ": func() error {
			return makeFailedMailDue(ctx, tx, sdk.DefaultTenantID, id, connectionWindow)
		},
		"email: read the mail to try again: ": func() error {
			_, err := readDueMails(ctx, tx, connection{}, 1)
			return err
		},
		"email: read the mail set aside: ": func() error {
			_, err := readSetAsideMails(ctx, tx, sdk.DefaultTenantID, 1)
			return err
		},
		"email: count the mail to try again: ": func() error {
			_, err := countMailsToRetry(ctx, tx, sdk.DefaultTenantID, time.Minute)
			return err
		},
	} {
		err := call()

		if !errors.Is(err, pgx.ErrTxClosed) || !strings.HasPrefix(err.Error(), prefix) {
			t.Errorf("a statement on an ended transaction error = %v, want %q naming %v", err, prefix, pgx.ErrTxClosed)
		}
	}
}
