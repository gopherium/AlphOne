// SPDX-License-Identifier: Elastic-2.0

package email

import (
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/gopherium/framework/gonsole"

	"github.com/gopherium/alphone/sdk"
)

// undefinedTable is the code PostgreSQL answers when a statement names a table that is not there.
const undefinedTable = "42P01"

// testStallTimeout is how long a mailbox may go without progress in the tests of its state.
const testStallTimeout = 37 * time.Minute

// status returns what email:status answers about the default workspace, failing the test on an error.
func (ct *commandTest) status(args ...string) string {
	ct.t.Helper()
	answer := ct.run("email:status", workspaceLine(sdk.DefaultTenantID, args...))
	if answer.err != nil || answer.stderr != "" {
		ct.t.Fatalf("email:status = %q, %v, want an answer with no warning", answer.stderr, answer.err)
	}
	return answer.stdout
}

func TestStateOfEachConnection(t *testing.T) {
	t.Parallel()

	now := time.Date(2026, time.November, 2, 9, 0, 0, 0, time.UTC)
	importingConn := connection{lastProgressAt: now, readAt: now}
	importedConn := connection{lastProgressAt: now, readAt: now, lastPolledAt: now}
	withLastError := func(conn connection, lastError string) connection {
		conn.lastError = lastError
		return conn
	}
	withoutProgressFor := func(conn connection, pause time.Duration) connection {
		conn.lastProgressAt = now.Add(-pause)
		return conn
	}

	for name, test := range map[string]struct {
		report statusReport
		want   string
	}{
		"no connection":                       {statusReport{takesMail: true}, "not connected"},
		"no connection in a closed workspace": {statusReport{}, "not connected"},
		"a closed workspace":                  {statusReport{isConnected: true, conn: importedConn}, "workspace closed"},
		"a closed workspace with an error": {
			statusReport{isConnected: true, conn: withLastError(importedConn, lastErrorUnavailable)}, "workspace closed",
		},
		"before the first round ended":   {openReport(importingConn), "importing"},
		"after a whole round":            {openReport(importedConn), "connected"},
		"an import with little progress": {openReport(withoutProgressFor(importingConn, testStallTimeout)), "importing"},
		"an import with no progress": {
			openReport(withoutProgressFor(importingConn, testStallTimeout+time.Second)), "needs attention",
		},
		"a mailbox read a while ago": {openReport(withoutProgressFor(importedConn, testStallTimeout)), "connected"},
		"a mailbox read too long ago": {
			openReport(withoutProgressFor(importedConn, testStallTimeout+time.Second)), "needs attention",
		},
		"an old error with no progress": {
			openReport(withLastError(withoutProgressFor(importedConn, time.Hour), lastErrorThrottled)), "waiting",
		},
		"a pause":                          {openReport(withLastError(importedConn, lastErrorThrottled)), "waiting"},
		"no answer":                        {openReport(withLastError(importedConn, lastErrorUnavailable)), "waiting"},
		"no storage":                       {openReport(withLastError(importedConn, lastErrorStorage)), "waiting"},
		"an expired cursor":                {openReport(withLastError(importingConn, lastErrorCursorExpired)), "waiting"},
		"no right before the first import": {openReport(withLastError(importingConn, lastErrorAccessDenied)), "waiting"},
		"no right after a whole round": {
			openReport(withLastError(importedConn, lastErrorAccessDenied)), "needs attention",
		},
		"a rejected secret": {
			openReport(withLastError(importingConn, lastErrorInvalidCredentials)), "needs attention",
		},
		"no such mailbox": {openReport(withLastError(importedConn, lastErrorMailboxNotFound)), "needs attention"},
		"a secret that does not decrypt": {
			openReport(withLastError(importedConn, lastErrorSecretUnreadable)), "needs attention",
		},
		"a link to another host": {
			openReport(withLastError(importedConn, lastErrorUnexpectedLink)), "needs attention",
		},
		"a stored stall": {openReport(withLastError(importedConn, lastErrorStalled)), "needs attention"},
	} {
		if got := test.report.status(testStallTimeout); got.state != test.want {
			t.Errorf("%s: status() = %+v, want the state %q", name, got, test.want)
		}
	}
}

// openReport returns the report of conn in a workspace that takes mail.
func openReport(conn connection) statusReport {
	return statusReport{conn: conn, isConnected: true, takesMail: true}
}

func TestStatusNamesTheProblemAndWhatToDo(t *testing.T) {
	t.Parallel()

	ct := newCommandTest(t)
	connect(t, ct.pool, sdk.DefaultTenantID, valuesAt("info@example.com"))

	for _, test := range []struct {
		lastError  string
		isImported bool
		state      string
		problem    string
	}{
		{"throttled", true, "waiting", "Microsoft asks for a pause. AlphOne tries again by itself"},
		{"unavailable", true, "waiting", "Microsoft does not answer. AlphOne tries again by itself"},
		{"storage_error", true, "waiting", "AlphOne could not use its database or its file store. " +
			"Check both, then look at the log. AlphOne tries again by itself"},
		{"cursor_expired", true, "waiting", "Microsoft lost the place AlphOne had read up to. " +
			"AlphOne starts again by itself"},
		{"access_denied", false, "waiting", "Microsoft does not let the app read the mailbox yet. " +
			"New rights can take up to 2 hours. AlphOne tries again by itself"},
		{"access_denied", true, "needs attention", "Microsoft no longer lets the app read the mailbox. " +
			"Give the app its rights back, then run email:connect-microsoft again to check at once"},
		{"invalid_credentials", true, "needs attention", "Microsoft rejects the client secret or the app. " +
			"Check both in Microsoft Entra, then run email:connect-microsoft again"},
		{"mailbox_not_found", true, "needs attention", "Microsoft knows no mailbox at this address. " +
			"Check the address and run email:connect-microsoft again"},
		{"secret_unreadable", true, "needs attention", "AlphOne cannot read the client secret it saved. " +
			"Set ALPHONE_ENCRYPTION_KEY to the key it was saved with and restart AlphOne, " +
			"or run email:connect-microsoft again"},
		{"unexpected_link", true, "needs attention", "An answer of Microsoft points to another server. " +
			"Check ALPHONE_EMAIL_MICROSOFT_GRAPH_URL"},
		{"stalled", true, "needs attention", "AlphOne read nothing for a while. " +
			"Check that AlphOne is running, then look at its log"},
	} {
		setColumns(t, ct.pool, sdk.DefaultTenantID,
			"last_error = $2, last_polled_at = CASE WHEN $3 THEN now() END", test.lastError, test.isImported)

		got := ct.status()

		want := fmt.Sprintf("state           %s\nproblem         %s\n", test.state, test.problem)
		if !strings.Contains(got, want) {
			t.Errorf("email:status with %s =\n%s\nwant the lines\n%s", test.lastError, got, want)
		}
	}
}

func TestStatusSaysStalledWithNoServerRunning(t *testing.T) {
	t.Parallel()

	ct := newCommandTest(t)
	connect(t, ct.pool, sdk.DefaultTenantID, valuesAt("info@example.com"))

	for pause, want := range map[time.Duration]string{
		36 * time.Minute: "state           connected\nlast good read  ",
		38 * time.Minute: "state           needs attention\nproblem         AlphOne read nothing for a while. ",
	} {
		setColumns(t, ct.pool, sdk.DefaultTenantID,
			"last_polled_at = now() - $2::interval, last_progress_at = now() - $2::interval", pause)

		if got := ct.status(); !strings.Contains(got, want) {
			t.Errorf("email:status %v after the last progress =\n%s\nwant the lines\n%s", pause, got, want)
		}
	}
}

func TestStatusGivesALongerWaitMoreTimeBeforeItSaysStalled(t *testing.T) {
	t.Parallel()

	ct := newCommandTest(t, func(deps *sdk.Deps) {
		deps.Env = sdk.Env{Getenv: func(name string) string {
			return map[string]string{"EMAIL_POLL_BACKOFF_MAX": "2h"}[name]
		}}
	})
	connect(t, ct.pool, sdk.DefaultTenantID, valuesAt("info@example.com"))
	setColumns(t, ct.pool, sdk.DefaultTenantID, "last_progress_at = now() - interval '2 hours'")

	if got := ct.status(); !strings.Contains(got, "state           importing\n") {
		t.Errorf("email:status 2 hours after the last progress =\n%s\nwant the state importing", got)
	}
}

func TestStatusAnswersEveryLineOfAConnectedMailbox(t *testing.T) {
	t.Parallel()

	ct := newCommandTest(t)
	values := valuesAt("info@example.com")
	values.aliases = []string{"sales@example.com", "orders@example.com"}
	box := connect(t, ct.pool, sdk.DefaultTenantID, values).box
	lastPoll := databaseTime(t, ct.pool).Truncate(time.Second)
	nextPoll := lastPoll.Add(time.Hour)
	setColumns(t, ct.pool, sdk.DefaultTenantID,
		"last_polled_at = $2, next_poll_at = $3, leased_until = $4, listed_mails = 214, matched_mails = 37",
		lastPoll, nextPoll, lastPoll.Add(defaultPollLease))
	firstTry := failedMailAt("microsoft:d", attemptInterrupted, mailReceived, nextPoll)
	firstTry.failure.lastFailedAt = lastPoll
	storeFailures(t, ct.pool, sdk.DefaultTenantID, box,
		failedMailAt("microsoft:a", providerError, mailReceived, time.Time{}),
		failedMailAt("microsoft:b", providerError, mailReceived, nextPoll),
		failedMailAt("microsoft:c", providerError, mailReceived, nextPoll), firstTry)

	got := ct.status()

	want := "mailbox         info@example.com\n" +
		"aliases         sales@example.com, orders@example.com\n" +
		"provider        microsoft\n" +
		"state           connected\n" +
		"last good read  " + lastPoll.Format(time.RFC3339) + "\n" +
		"next read       " + nextPoll.Format(time.RFC3339) + "\n" +
		"listed          214 mails, 37 name a known contact\n" +
		"to try again    2 mails\n" +
		"set aside       1 mail\n" +
		"  received 2026-11-02T09:00:00Z  provider_error\n"
	if got != want {
		t.Errorf("email:status =\n%s\nwant\n%s", got, want)
	}
}

func TestStatusCountsAFirstTryOnceItsRunIsOver(t *testing.T) {
	t.Parallel()

	ct := newCommandTest(t)
	connect(t, ct.pool, sdk.DefaultTenantID, valuesAt("info@example.com"))
	firstTry := Incoming{ProviderRef: microsoftRef, ReceivedAt: mailReceived}
	mustStartAttempt(t, ct.pool, claim(t, ct.pool), firstTry, time.Minute)

	for name, remainingLease := range map[string]*time.Duration{
		"its lease ended":               new(time.Duration(0)),
		"another run reads the mailbox": new(defaultPollLease),
		"somebody connected again":      nil,
	} {
		setColumns(t, ct.pool, sdk.DefaultTenantID, "leased_until = now() + $2::interval", remainingLease)

		if got := ct.status(); !strings.Contains(got, "to try again    1 mail\n") {
			t.Errorf("email:status when %s =\n%s\nwant the mail whose first try nobody makes any more", name, got)
		}
	}
}

func TestStatusOfAMailboxThatWasNeverRead(t *testing.T) {
	t.Parallel()

	ct := newCommandTest(t)
	connect(t, ct.pool, sdk.DefaultTenantID, valuesAt("info@example.com"))

	got := ct.status()

	want := "mailbox         info@example.com\n" +
		"aliases         none\n" +
		"provider        microsoft\n" +
		"state           importing\n" +
		"last good read  never\n" +
		"next read       now\n" +
		"listed          0 mails\n" +
		"set aside       0 mails\n"
	if got != want {
		t.Errorf("email:status =\n%s\nwant\n%s", got, want)
	}
}

func TestStatusOfAWorkspaceWithNoConnection(t *testing.T) {
	t.Parallel()

	ct := newCommandTest(t)
	acme := storeWorkspace(t, ct.pool)
	storeMailbox(t, ct.pool, acme)

	for tenant, want := range map[uuid.UUID]string{
		sdk.DefaultTenantID: "mailbox         none\naliases         none\nstate           not connected\n",
		acme: "mailbox         info@example.com\naliases         sales@example.com\n" +
			"state           not connected\n",
	} {
		if got := ct.run("email:status", workspaceLine(tenant)); got.stdout != want || got.err != nil {
			t.Errorf("email:status = %v\n%s\nwant\n%s", got.err, got.stdout, want)
		}
	}
}

func TestStatusSaysThatTheWorkspaceIsClosed(t *testing.T) {
	t.Parallel()

	ct := newCommandTest(t)
	connect(t, ct.pool, sdk.DefaultTenantID, valuesAt("info@example.com"))
	ct.gate.closed = true

	got := ct.status()

	if !strings.Contains(got, "state           workspace closed\nlast good read  never\n") {
		t.Errorf("email:status =\n%s\nwant the state workspace closed", got)
	}
	if calls := ct.gate.log.all(); len(calls) != 1 || calls[0].tenant != sdk.DefaultTenantID {
		t.Errorf("email:status called %v, want the gate once under the workspace", calls)
	}
}

func TestStatusCountsTheMailThatNamesAKnownContact(t *testing.T) {
	t.Parallel()

	ct := newCommandTest(t)
	connect(t, ct.pool, sdk.DefaultTenantID, valuesAt("info@example.com"))

	for _, test := range []struct {
		listed, matched int
		want            string
	}{
		{0, 0, "0 mails"},
		{1, 0, "1 mail, none names a known contact. Add the email addresses of your contacts first"},
		{214, 0, "214 mails, none names a known contact. Add the email addresses of your contacts first"},
		{214, 1, "214 mails, 1 names a known contact"},
		{214, 214, "214 mails, 214 name a known contact"},
	} {
		setColumns(t, ct.pool, sdk.DefaultTenantID, "listed_mails = $2, matched_mails = $3", test.listed, test.matched)

		if got, want := ct.status(), "listed          "+test.want+"\n"; !strings.Contains(got, want) {
			t.Errorf("email:status of %d mails with %d matched =\n%s\nwant the line %q", test.listed, test.matched, got, want)
		}
	}
}

func TestStatusListsTheMailSetAsideUpToTheLimit(t *testing.T) {
	t.Parallel()

	ct := newCommandTest(t)
	box := connect(t, ct.pool, sdk.DefaultTenantID, valuesAt("info@example.com")).box
	for n := range 21 {
		storeFailures(t, ct.pool, sdk.DefaultTenantID, box, failedMailAt(
			fmt.Sprintf("microsoft:%d", n), providerError, mailReceived.Add(time.Duration(n)*time.Hour), time.Time{}))
	}

	defaultText, limitedText, fullText := ct.status(), ct.status("-limit", "2"), ct.status("-limit", "21")

	if lines := strings.Count(defaultText, "\n  received "); lines != 20 ||
		!strings.Contains(defaultText, "set aside       21 mails, the newest 20 below\n") {
		t.Errorf("email:status =\n%s\nwant the newest 20 of 21 mails", defaultText)
	}
	if want := "set aside       21 mails, the newest 2 below\n" +
		"  received 2026-11-03T05:00:00Z  provider_error\n" +
		"  received 2026-11-03T04:00:00Z  provider_error\n"; !strings.HasSuffix(limitedText, want) {
		t.Errorf("email:status -limit 2 =\n%s\nwant it to end in\n%s", limitedText, want)
	}
	if lines := strings.Count(fullText, "\n  received "); lines != 21 ||
		!strings.Contains(fullText, "set aside       21 mails\n") {
		t.Errorf("email:status -limit 21 =\n%s\nwant all 21 mails", fullText)
	}
}

func TestStatusNamesTheDaysThatWereNotRead(t *testing.T) {
	t.Parallel()

	ct := newCommandTest(t)
	connect(t, ct.pool, sdk.DefaultTenantID, valuesAt("info@example.com"))
	setColumns(t, ct.pool, sdk.DefaultTenantID, "gap_start = $2, gap_end = $3",
		time.Date(2026, time.November, 20, 8, 0, 0, 0, time.UTC),
		time.Date(2026, time.November, 30, 17, 0, 0, 0, time.UTC))

	got := ct.status()

	want := "listed          0 mails\n" +
		"not read        mail received between 2026-11-20 and 2026-11-30, bring one in with email:ingest\n" +
		"set aside       0 mails\n"
	if !strings.HasSuffix(got, want) {
		t.Errorf("email:status =\n%s\nwant it to end in\n%s", got, want)
	}
}

func TestStatusRejectsALimitBelowOne(t *testing.T) {
	t.Parallel()

	ct := newCommandTest(t)

	for _, limit := range []string{"0", "-3"} {
		answer := ct.run("email:status", workspaceLine(sdk.DefaultTenantID, "-limit", limit))

		if want := "email:status: -limit must be 1 or more, got " + limit; !errors.Is(answer.err, gonsole.ErrMisused) ||
			answer.err.Error() != want || answer.stdout != "" {
			t.Errorf("email:status = %q, %v, want the misused line %q", answer.stdout, answer.err, want)
		}
	}
	if steps := ct.gate.log.steps(); len(steps) != 0 {
		t.Errorf("the misused lines called %q, want nothing", steps)
	}
}

func TestStatusReportsAWorkspaceItCannotAskAbout(t *testing.T) {
	t.Parallel()

	ct := newCommandTest(t)
	unknownID := uuid.Must(uuid.NewV7())

	ct.gate.err = fmt.Errorf("read tenant by id: %w", pgx.ErrNoRows)
	unknownAnswer := ct.run("email:status", workspaceLine(unknownID))
	ct.gate.err = errGateDown
	failedAnswer := ct.run("email:status", workspaceLine(sdk.DefaultTenantID))

	want := "email:status: no workspace has the id " + unknownID.String()
	if unknownAnswer.err == nil || unknownAnswer.err.Error() != want || errors.Is(unknownAnswer.err, gonsole.ErrMisused) {
		t.Errorf("email:status of an unknown workspace = %v, want %q", unknownAnswer.err, want)
	}
	if !errors.Is(failedAnswer.err, errGateDown) {
		t.Errorf("email:status under a failing gate = %v, want %v", failedAnswer.err, errGateDown)
	}
}

func TestStatusReportsEachReadThatFails(t *testing.T) {
	t.Parallel()

	for table, want := range map[string]string{
		"mailboxes":           "email: read the workspace mailbox: ",
		"mailbox_connections": "email: read the connection: ",
		"failed_mail":         "email: read the mail set aside: ",
	} {
		t.Run(table, func(t *testing.T) {
			t.Parallel()
			ct := newCommandTest(t)
			ct.renameTable(table)

			answer := ct.run("email:status", workspaceLine(sdk.DefaultTenantID))

			if pgCode(answer.err) != undefinedTable || !strings.HasPrefix(answer.err.Error(), want) || answer.stdout != "" {
				t.Errorf("email:status = %q, %v, want no answer and the error %q", answer.stdout, answer.err, want)
			}
		})
	}
}

func TestStatusReportsACountOfTheMailToRetryThatFails(t *testing.T) {
	t.Parallel()

	ct := newCommandTest(t)
	ct.exec("ALTER TABLE plugin_email.failed_mail RENAME COLUMN attempts TO renamed")

	answer := ct.run("email:status", workspaceLine(sdk.DefaultTenantID))

	if want := "email: count the mail to try again: "; answer.err == nil ||
		!strings.HasPrefix(answer.err.Error(), want) || answer.stdout != "" {
		t.Errorf("email:status = %q, %v, want no answer and the error %q", answer.stdout, answer.err, want)
	}
}

func TestStatusReportsAnAnswerItCannotWrite(t *testing.T) {
	t.Parallel()

	ct := newCommandTest(t)
	line := workspaceLine(sdk.DefaultTenantID)
	line.stdout = lostAnswer{}

	if answer := ct.run("email:status", line); !errors.Is(answer.err, errAnswerLost) {
		t.Errorf("email:status error = %v, want the failed write of the answer", answer.err)
	}
}
