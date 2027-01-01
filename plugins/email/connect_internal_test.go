// SPDX-License-Identifier: Elastic-2.0

package email

import (
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/gopherium/framework/gonsole"

	"github.com/gopherium/alphone/plugins/email/microsoft/microsofttest"
	"github.com/gopherium/alphone/sdk"
)

// connectNow is when the lines of the connect tests run.
var connectNow = time.Date(2026, time.December, 30, 17, 20, 0, 0, time.UTC)

// connectTest is one test of the commands that connect and disconnect a mailbox, beside its Microsoft 365.
type connectTest struct {
	*commandTest
	microsoft *microsofttest.Server
}

// storeContactEmail stores a contact of the workspace tenant that is known by email.
func storeContactEmail(t *testing.T, pool *pgxpool.Pool, tenant uuid.UUID, email string) {
	t.Helper()
	if _, err := pool.Exec(t.Context(), `INSERT INTO core.contact_identities
			(id, contact_id, channel, identifier, display_name, created_at, tenant_id)
		VALUES (gen_random_uuid(), $1, 'email', $2, 'Maria Perez', now(), $3)`,
		storeContact(t, pool, tenant, "Maria Perez"), email, tenant); err != nil {
		t.Fatalf("storing the email address of a contact: %v", err)
	}
}

// newConnectTest returns a connect test with one known contact whose Microsoft 365 holds the mailboxes info and hello.
func newConnectTest(t *testing.T) *connectTest {
	t.Helper()
	server := microsofttest.NewServer(t)
	server.AddMailbox("info@example.com")
	server.AddMailbox("hello@example.com")
	ct := newCommandTest(t, func(deps *sdk.Deps) {
		deps.Env = sdk.Env{Getenv: func(name string) string {
			return map[string]string{
				"EMAIL_MICROSOFT_GRAPH_URL": server.GraphURL, "EMAIL_MICROSOFT_LOGIN_URL": server.LoginURL,
			}[name]
		}}
	})
	ct.plugin.UseEncrypter(workspaceEncrypter{})
	ct.plugin.now = func() time.Time { return connectNow }
	storeContactEmail(t, ct.pool, sdk.DefaultTenantID, "maria.perez@example.com")
	return &connectTest{commandTest: ct, microsoft: server}
}

// line returns a line that connects address to the default workspace with the right values, args added at its end.
func (ct *connectTest) line(address string, args ...string) commandLine {
	return commandLine{
		workspace: sdk.DefaultTenantID.String(), stdin: strings.NewReader(ct.microsoft.ClientSecret() + "\n"),
		args: append([]string{
			"-mailbox", address, "-tenant-id", microsofttest.TenantID, "-client-id", microsofttest.ClientID,
		}, args...),
	}
}

// preview runs line without -yes, failing the test when it connects a workspace or shows the client secret.
func (ct *connectTest) preview(line commandLine) commandAnswer {
	ct.t.Helper()
	before := ct.connectionCount()
	answer := ct.run("email:connect-microsoft", line)
	if after := ct.connectionCount(); after != before {
		ct.t.Errorf("the preview left %d connections, want the %d from before", after, before)
	}
	ct.checkSecretIsHidden(answer)
	return answer
}

// apply runs line with -yes, failing the test when it shows the client secret.
func (ct *connectTest) apply(line commandLine) commandAnswer {
	ct.t.Helper()
	line.apply = true
	answer := ct.run("email:connect-microsoft", line)
	ct.checkSecretIsHidden(answer)
	return answer
}

// connectionCount counts the connections of every workspace.
func (ct *connectTest) connectionCount() int {
	ct.t.Helper()
	return countRows(ct.t, ct.pool, "SELECT count(*) FROM plugin_email.mailbox_connections WHERE provider = $1",
		"microsoft")
}

// checkSecretIsHidden fails the test when answer shows the client secret.
func (ct *connectTest) checkSecretIsHidden(answer commandAnswer) {
	ct.t.Helper()
	if text := fmt.Sprint(answer); strings.Contains(text, ct.microsoft.ClientSecret()) {
		ct.t.Errorf("the answer %q shows the client secret, want it nowhere", text)
	}
}

// checkFailure fails the test unless answer is the error want with no answer after the prompt.
func checkFailure(t *testing.T, answer commandAnswer, want string) {
	t.Helper()
	if answer.err == nil || answer.err.Error() != want || errors.Is(answer.err, gonsole.ErrMisused) {
		t.Errorf("the command error = %v, want %q", answer.err, want)
	}
	if answer.stdout != "Client secret: " || answer.stderr != "" {
		t.Errorf("the command wrote %q and %q, want the prompt alone", answer.stdout, answer.stderr)
	}
}

func TestConnectMicrosoftPreviewsUntilTheLineApplies(t *testing.T) {
	t.Parallel()

	ct := newConnectTest(t)

	previewAnswer := ct.preview(ct.line("Info@Example.com", "-alias", "Sales@Example.com, orders@example.com"))
	applyAnswer := ct.apply(ct.line("Info@Example.com", "-alias", "Sales@Example.com, orders@example.com"))

	if want := (commandAnswer{
		stdout: "Client secret: would connect info@example.com, its inbox and its sent mail can be read\n" +
			"aliases: sales@example.com, orders@example.com\n" +
			"would import the mail of known contacts received since 2026-11-30\n",
	}); previewAnswer != want {
		t.Errorf("the preview = %+v, want %+v", previewAnswer, want)
	}
	if want := (commandAnswer{
		stdout: "Client secret: connected info@example.com, its inbox and its sent mail can be read\n" +
			"aliases: sales@example.com, orders@example.com\n" +
			"AlphOne imports the mail of known contacts received since 2026-11-30, email:status says how far it is\n",
	}); applyAnswer != want {
		t.Errorf("the line with -yes = %+v, want %+v", applyAnswer, want)
	}
	box, _, err := readWorkspaceMailbox(t.Context(), ct.pool, sdk.DefaultTenantID)
	if err != nil || !slices.Equal(box.ownAddresses(),
		[]string{"info@example.com", "sales@example.com", "orders@example.com"}) {
		t.Errorf("the workspace has the mailbox %+v, %v, want info@example.com with its two aliases", box, err)
	}
	conn := storedConnection(t, ct.pool, sdk.DefaultTenantID)
	if conn.address != "info@example.com" || conn.lastError != "" ||
		conn.config != (microsoftConfig{TenantID: organisationID, ClientID: appID}) {
		t.Errorf("the connection = %+v, want info@example.com with the two ids and no error", conn)
	}
}

func TestConnectMicrosoftReadsTheSecretFromTheFirstLineOfItsInput(t *testing.T) {
	t.Parallel()

	ct := newConnectTest(t)
	secret := ct.microsoft.ClientSecret()

	for name, input := range map[string]string{
		"one line":                    secret + "\n",
		"a line that never ends":      secret,
		"a line with blanks around":   "  " + secret + "\t\r\n",
		"a line with others after it": secret + "\nnot the secret\n",
	} {
		line := ct.line("info@example.com")
		line.stdin = strings.NewReader(input)

		if answer := ct.apply(line); answer.err != nil {
			t.Errorf("%s: email:connect-microsoft error = %v, want nil", name, answer.err)
		}

		conn := storedConnection(t, ct.pool, sdk.DefaultTenantID)
		if got, err := decryptClientSecret(t.Context(), workspaceEncrypter{}, conn); err != nil || got != secret {
			t.Errorf("%s: the stored secret decrypts to %q, %v, want the first line %q", name, got, err, secret)
		}
		if strings.Contains(string(conn.encryptedSecret), secret) {
			t.Errorf("%s: the connection keeps the secret as it was typed, want it encrypted", name)
		}
	}
}

func TestConnectMicrosoftRejectsALineItCannotRead(t *testing.T) {
	t.Parallel()

	ct := newConnectTest(t)
	noSecret, blankSecret := ct.line("info@example.com"), ct.line("info@example.com")
	noSecret.stdin, blankSecret.stdin = strings.NewReader(""), strings.NewReader(" \n"+ct.microsoft.ClientSecret())

	for _, test := range []struct {
		line commandLine
		want string
	}{
		{ct.line("info"), `-mailbox "info" is no email address`},
		{
			ct.line("info@example.com, sales@example.com"),
			`-mailbox "info@example.com, sales@example.com" is no email address`,
		},
		{ct.line("Info <info@example.com>"), `-mailbox "Info <info@example.com>" is no email address`},
		{
			ct.line("info@example.com", "-alias", "orders@example.com,sales"),
			`-alias "sales" is no email address`,
		},
		{
			ct.line("info@example.com", "-tenant-id", "contoso"),
			`-tenant-id "contoso" is no UUID, copy the Directory (tenant) ID of the app at Microsoft`,
		},
		{
			ct.line("info@example.com", "-client-id", "alphone"),
			`-client-id "alphone" is no UUID, copy the Application (client) ID of the app at Microsoft`,
		},
		{noSecret, "no client secret on the input"},
		{blankSecret, "no client secret on the input"},
	} {
		answer := ct.preview(test.line)

		if want := "email:connect-microsoft: " + test.want; !errors.Is(answer.err, gonsole.ErrMisused) ||
			answer.err.Error() != want {
			t.Errorf("email:connect-microsoft error = %v, want the misused line %q", answer.err, want)
		}
	}
	if calls, steps := ct.microsoft.Calls(), ct.gate.log.steps(); calls != 0 || len(steps) != 0 {
		t.Errorf("the misused lines asked Microsoft %d times and called %q, want nothing", calls, steps)
	}
}

func TestConnectMicrosoftRejectsTheWorkspaceIDAsTheTenantID(t *testing.T) {
	t.Parallel()

	ct := newConnectTest(t)

	answer := ct.preview(ct.line("info@example.com", "-tenant-id", sdk.DefaultTenantID.String()))

	want := "email:connect-microsoft: -tenant-id is the id of the workspace, " +
		"copy the Directory (tenant) ID of the app at Microsoft instead"
	if !errors.Is(answer.err, gonsole.ErrMisused) || answer.err.Error() != want {
		t.Errorf("email:connect-microsoft error = %v, want the misused line %q", answer.err, want)
	}
}

func TestConnectMicrosoftReportsAnInputItCannotRead(t *testing.T) {
	t.Parallel()

	ct := newConnectTest(t)
	line := ct.line("info@example.com")
	line.stdin = failingReader{}

	answer := ct.preview(line)

	if !errors.Is(answer.err, errEntropy) || errors.Is(answer.err, gonsole.ErrMisused) {
		t.Errorf("email:connect-microsoft error = %v, want the failed read of the input", answer.err)
	}
}

func TestConnectMicrosoftNamesEachWrongValue(t *testing.T) {
	t.Parallel()

	const unknownID = "99999999-8888-4777-8666-555555555555"
	for name, test := range map[string]struct {
		address string
		args    []string
		arrange func(ct *connectTest, line *commandLine)
		want    string
	}{
		"a wrong secret": {
			arrange: func(_ *connectTest, line *commandLine) { line.stdin = strings.NewReader("not-the-secret\n") },
			want: "Microsoft rejects the client secret (AADSTS7000215). Copy the Value of the secret, " +
				"not its Secret ID. Make a new one when it has expired",
		},
		"an expired secret": {
			arrange: func(ct *connectTest, _ *commandLine) { ct.microsoft.EndSecret() },
			want: "Microsoft rejects the client secret (AADSTS7000222). Copy the Value of the secret, " +
				"not its Secret ID. Make a new one when it has expired",
		},
		"an unknown organisation": {
			args: []string{"-tenant-id", unknownID},
			want: "Microsoft rejects the app (AADSTS90002). Compare -tenant-id " + unknownID +
				" with the Directory (tenant) ID and -client-id " + microsofttest.ClientID +
				" with the Application (client) ID of the app at Microsoft",
		},
		"an unknown app": {
			args: []string{"-client-id", unknownID},
			want: "Microsoft rejects the app (AADSTS700016). Compare -tenant-id " + microsofttest.TenantID +
				" with the Directory (tenant) ID and -client-id " + unknownID +
				" with the Application (client) ID of the app at Microsoft",
		},
		"a rejected token": {
			arrange: func(ct *connectTest, _ *commandLine) {
				ct.microsoft.Reject("info@example.com", http.StatusUnauthorized, "InvalidAuthenticationToken")
			},
			want: "Microsoft rejects the app (InvalidAuthenticationToken). Compare -tenant-id " + microsofttest.TenantID +
				" with the Directory (tenant) ID and -client-id " + microsofttest.ClientID +
				" with the Application (client) ID of the app at Microsoft",
		},
		"no such mailbox": {address: "Nobody@example.com", want: "Microsoft knows no mailbox nobody@example.com"},
		"a mailbox with no mail service": {
			arrange: func(ct *connectTest, _ *commandLine) {
				ct.microsoft.Reject("info@example.com", http.StatusNotFound, "MailboxNotEnabledForRESTAPI")
			},
			want: "Microsoft knows no mailbox info@example.com",
		},
		"a user that is not there": {
			arrange: func(ct *connectTest, _ *commandLine) {
				ct.microsoft.Reject("info@example.com", http.StatusNotFound, "ResourceNotFound")
			},
			want: "Microsoft knows no mailbox info@example.com",
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			ct := newConnectTest(t)
			for _, run := range []func(commandLine) commandAnswer{ct.preview, ct.apply} {
				line := ct.line("info@example.com", test.args...)
				if test.address != "" {
					line = ct.line(test.address)
				}
				if test.arrange != nil {
					test.arrange(ct, &line)
				}

				checkFailure(t, run(line), "email:connect-microsoft: "+test.want)
			}
			if saved := ct.connectionCount(); saved != 0 {
				t.Errorf("the rejected lines saved %d connections, want none", saved)
			}
		})
	}
}

func TestConnectMicrosoftSaysThatMicrosoftDoesNotAnswer(t *testing.T) {
	t.Parallel()

	for name, arrange := range map[string]func(ct *connectTest){
		"a pause": func(ct *connectTest) { ct.microsoft.Throttle("info@example.com", time.Minute) },
		"an outage": func(ct *connectTest) {
			ct.microsoft.Reject("info@example.com", http.StatusBadGateway, "UnknownError")
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			ct := newConnectTest(t)
			arrange(ct)

			answer := ct.apply(ct.line("info@example.com"))

			want := "email:connect-microsoft: Microsoft does not answer now, try again: microsoft: read the inbox: status "
			if !strings.HasPrefix(fmt.Sprint(answer.err), want) {
				t.Errorf("email:connect-microsoft error = %v, want %q and what Microsoft answered", answer.err, want)
			}
			if saved := ct.connectionCount(); saved != 0 {
				t.Errorf("the line saved %d connections, want none", saved)
			}
		})
	}
}

func TestConnectMicrosoftSavesAMailboxTheAppMayNotReadYet(t *testing.T) {
	t.Parallel()

	ct := newConnectTest(t)
	ct.microsoft.Deny("info@example.com")

	previewAnswer := ct.preview(ct.line("info@example.com"))
	applyAnswer := ct.apply(ct.line("info@example.com"))

	warning := "warning: Microsoft does not let the app read info@example.com. New rights can take up to 2 hours, " +
		"the scope may leave this mailbox out, or the address is misspelt. AlphOne tries again, " +
		"at most 30 minutes apart. Run this command again to check at once\n"
	if want := (commandAnswer{
		stdout: "Client secret: would connect info@example.com\naliases: none\n" +
			"would import the mail of known contacts received since 2026-11-30\n",
		stderr: warning,
	}); previewAnswer != want {
		t.Errorf("the preview = %+v, want %+v", previewAnswer, want)
	}
	if !strings.HasPrefix(applyAnswer.stdout, "Client secret: connected info@example.com\n") ||
		applyAnswer.stderr != warning || applyAnswer.err != nil {
		t.Errorf("the line with -yes = %+v, want the mailbox connected with the warning %q", applyAnswer, warning)
	}
	if conn := storedConnection(t, ct.pool, sdk.DefaultTenantID); conn.lastError != "access_denied" {
		t.Errorf("the connection keeps the error %q, want access_denied", conn.lastError)
	}
	if got := ct.status(); !strings.Contains(got, "state           waiting\n") {
		t.Errorf("email:status =\n%s\nwant the state waiting", got)
	}
}

func TestConnectMicrosoftNeedsTheEncryptionKey(t *testing.T) {
	t.Parallel()

	ct := newConnectTest(t)
	ct.plugin.UseEncrypter(keylessEncrypter{})

	answer := ct.preview(ct.line("info@example.com"))

	checkFailure(t, answer, "email:connect-microsoft: AlphOne has no key to encrypt the client secret with. "+
		"Set ALPHONE_ENCRYPTION_KEY, restart AlphOne, then run this command again")
	if calls, steps := ct.microsoft.Calls(), ct.gate.log.steps(); calls != 0 || len(steps) != 0 {
		t.Errorf("the line asked Microsoft %d times and called %q, want nothing", calls, steps)
	}
}

func TestConnectMicrosoftAsksTheGateBeforeMicrosoft(t *testing.T) {
	t.Parallel()

	for name, test := range map[string]struct {
		closed bool
		err    error
		want   string
	}{
		"a closed workspace": {closed: true, want: "email:connect-microsoft: the workspace is closed and takes no mail"},
		"an unknown workspace": {
			err:  fmt.Errorf("read tenant by id: %w", pgx.ErrNoRows),
			want: "email:connect-microsoft: no workspace has the id " + sdk.DefaultTenantID.String(),
		},
		"a gate that fails": {
			err: errGateDown, want: "email: ask whether the workspace takes mail: tenant gate unreachable",
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			ct := newConnectTest(t)
			ct.gate.closed, ct.gate.err = test.closed, test.err

			checkFailure(t, ct.apply(ct.line("info@example.com")), test.want)

			if calls, saved := ct.microsoft.Calls(), ct.connectionCount(); calls != 0 || saved != 0 {
				t.Errorf("the line asked Microsoft %d times and saved %d connections, want nothing", calls, saved)
			}
		})
	}
}

func TestConnectMicrosoftChecksTheMailboxOnThePreviewToo(t *testing.T) {
	t.Parallel()

	ct := newConnectTest(t)

	if answer := ct.preview(ct.line("info@example.com")); answer.err != nil {
		t.Fatalf("the preview error = %v, want nil", answer.err)
	}

	if tokens, calls := ct.microsoft.TokenRequests(), ct.microsoft.Calls(); tokens != 1 || calls != 3 {
		t.Errorf("the preview asked for %d tokens in %d calls, want one token and a look into both folders", tokens, calls)
	}
}

func TestConnectMicrosoftWarnsWhenNoContactHasAnEmailAddress(t *testing.T) {
	t.Parallel()

	ct := newConnectTest(t)
	storeContactEmail(t, ct.pool, storeWorkspace(t, ct.pool), "ada@example.com")
	ct.exec("UPDATE core.contact_identities SET channel = 'whatsapp' WHERE identifier = 'maria.perez@example.com'")

	previewAnswer, applyAnswer := ct.preview(ct.line("info@example.com")), ct.apply(ct.line("info@example.com"))

	previewWarning := "warning: no contact has an email address yet, so nothing would be imported. Add them first\n"
	if previewAnswer.err != nil || previewAnswer.stderr != previewWarning {
		t.Errorf("the preview = %+v, want the warning %q", previewAnswer, previewWarning)
	}
	applyWarning := "warning: no contact has an email address yet, so nothing is imported. " +
		"Add them, run email:disconnect, then run this command again\n"
	if applyAnswer.err != nil || applyAnswer.stderr != applyWarning {
		t.Errorf("the line with -yes = %+v, want the warning %q", applyAnswer, applyWarning)
	}
}

func TestConnectMicrosoftSeesAContactAddedWhileAnotherTransactionIsOpen(t *testing.T) {
	t.Parallel()

	ct := newConnectTest(t)
	ct.exec("DELETE FROM core.contact_identities")
	if _, err := beginTx(t, ct.pool).Exec(t.Context(), "SELECT pg_current_xact_id()"); err != nil {
		t.Fatalf("writing in a transaction that stays open: %v", err)
	}
	storeContactEmail(t, ct.pool, sdk.DefaultTenantID, "maria.perez@example.com")

	if answer := ct.preview(ct.line("info@example.com")); answer.err != nil || answer.stderr != "" {
		t.Errorf("the preview = %+v, want no warning about a contact that has an email address", answer)
	}
}

func TestConnectMicrosoftSavesNothingWhenItCannotReadTheContacts(t *testing.T) {
	t.Parallel()

	ct := newConnectTest(t)
	ct.exec("ALTER TABLE core.contact_identities RENAME TO moved_identities")

	answer := ct.apply(ct.line("info@example.com"))

	if want := "email: read whether a contact has an email address: "; pgCode(answer.err) != undefinedTable ||
		!strings.HasPrefix(answer.err.Error(), want) {
		t.Errorf("email:connect-microsoft error = %v, want %q", answer.err, want)
	}
	if saved := ct.connectionCount(); saved != 0 {
		t.Errorf("the line saved %d connections, want none", saved)
	}
}

func TestConnectMicrosoftKeepsTheAliasesTheLineLeavesOut(t *testing.T) {
	t.Parallel()

	ct := newConnectTest(t)
	firstAnswer := ct.apply(ct.line("info@example.com", "-alias", "sales@example.com"))
	setColumns(t, ct.pool, sdk.DefaultTenantID, "sync_cursor = 'the third page'")

	previewAnswer := ct.preview(ct.line("info@example.com"))
	noFlagAnswer := ct.apply(ct.line("info@example.com"))
	cursor := storedConnection(t, ct.pool, sdk.DefaultTenantID).syncCursor
	emptyFlagAnswer := ct.apply(ct.line("info@example.com", "-alias", ""))

	if err := errors.Join(firstAnswer.err, previewAnswer.err, noFlagAnswer.err, emptyFlagAnswer.err); err != nil {
		t.Fatalf("email:connect-microsoft error = %v, want nil", err)
	}
	if want := "aliases: sales@example.com\nwould go on where the last read stopped, " +
		"and would try the mail that failed again\n"; !strings.HasSuffix(previewAnswer.stdout, want) ||
		previewAnswer.stderr != "" {
		t.Errorf("the preview = %+v, want it to end in %q", previewAnswer, want)
	}
	if want := "aliases: sales@example.com\nAlphOne goes on where the last read stopped, " +
		"and tries the mail that failed again\n"; !strings.HasSuffix(noFlagAnswer.stdout, want) ||
		noFlagAnswer.stderr != "" {
		t.Errorf("the line with no -alias = %+v, want it to end in %q", noFlagAnswer, want)
	}
	if cursor != "the third page" {
		t.Errorf("the connection stands at %q, want the place from before", cursor)
	}
	if !strings.Contains(emptyFlagAnswer.stdout, "\naliases: none\n") {
		t.Errorf("the line with an empty -alias = %+v, want no alias left", emptyFlagAnswer)
	}
}

func TestConnectMicrosoftSaysWhatAnotherAddressReplaces(t *testing.T) {
	t.Parallel()

	ct := newConnectTest(t)
	if answer := ct.apply(ct.line("info@example.com", "-alias", "sales@example.com")); answer.err != nil {
		t.Fatalf("email:connect-microsoft error = %v, want nil", answer.err)
	}
	box, _, err := readWorkspaceMailbox(t.Context(), ct.pool, sdk.DefaultTenantID)
	if err != nil {
		t.Fatalf("readWorkspaceMailbox() error = %v, want nil", err)
	}
	storeFailures(t, ct.pool, sdk.DefaultTenantID, box,
		failedMailAt("microsoft:a", providerError, mailReceived, time.Time{}),
		failedMailAt("microsoft:b", providerError, mailReceived, time.Time{}))

	previewAnswer := ct.preview(ct.line("hello@example.com"))
	aliasAnswer := ct.preview(ct.line("hello@example.com", "-alias", "Info@Example.com"))
	applyAnswer := ct.apply(ct.line("hello@example.com"))

	replacementWarning := "warning: hello@example.com replaces info@example.com, the mail stored so far stays"
	aliasSuggestion := ". Add -alias info@example.com when mail still comes in at the old address\n"
	if want := (commandAnswer{
		stdout: "Client secret: would connect hello@example.com, its inbox and its sent mail can be read\n" +
			"aliases: none\n" +
			"would import the mail of known contacts received since 2026-11-30\n" +
			"would delete the record of 2 mails of info@example.com that could not be stored\n",
		stderr: replacementWarning + aliasSuggestion,
	}); previewAnswer != want {
		t.Errorf("the preview = %+v, want %+v", previewAnswer, want)
	}
	if aliasAnswer.err != nil || aliasAnswer.stderr != replacementWarning+"\n" ||
		!strings.Contains(aliasAnswer.stdout, "\naliases: info@example.com\n") {
		t.Errorf("the preview with the old address as an alias = %+v, want the warning %q alone", aliasAnswer,
			replacementWarning)
	}
	if want := "deleted the record of 2 mails of info@example.com that could not be stored\n"; applyAnswer.err != nil ||
		!strings.HasSuffix(applyAnswer.stdout, want) || applyAnswer.stderr != replacementWarning+aliasSuggestion {
		t.Errorf("the line with -yes = %+v, want it to end in %q", applyAnswer, want)
	}
	if refs := failedRefs(t, ct.pool, sdk.DefaultTenantID); len(refs) != 0 {
		t.Errorf("the workspace keeps the failed mail %q, want none", refs)
	}
}

func TestConnectMicrosoftRejectsAMailboxAnotherWorkspaceHolds(t *testing.T) {
	t.Parallel()

	ct := newConnectTest(t)
	connect(t, ct.pool, storeWorkspace(t, ct.pool), valuesAt("info@example.com"))

	for _, run := range []func(commandLine) commandAnswer{ct.preview, ct.apply} {
		checkFailure(t, run(ct.line("Info@Example.com")),
			"email:connect-microsoft: another workspace already holds info@example.com")
	}

	if boxes := mailboxRows(t, ct.pool, sdk.DefaultTenantID); boxes != 0 {
		t.Errorf("the rejected lines left %d mailboxes in the workspace, want none", boxes)
	}
	wrongSecret := ct.line("info@example.com")
	wrongSecret.stdin = strings.NewReader("not-the-secret\n")
	if answer := ct.preview(wrongSecret); !strings.Contains(fmt.Sprint(answer.err), "rejects the client secret") {
		t.Errorf("a line with a wrong secret error = %v, want the answer of Microsoft ahead of the other workspace",
			answer.err)
	}
}

func TestConnectMicrosoftReportsADatabaseThatFails(t *testing.T) {
	t.Parallel()

	ct := newConnectTest(t)
	ct.renameTable("mailboxes")

	answer := ct.apply(ct.line("info@example.com"))

	if pgCode(answer.err) != undefinedTable {
		t.Errorf("email:connect-microsoft error = %v, want the failed read of the mailbox", answer.err)
	}
}

func TestConnectMicrosoftKeepsWhatItSavedWhenItsAnswerIsLost(t *testing.T) {
	t.Parallel()

	ct := newConnectTest(t)
	line := ct.line("info@example.com")
	line.stdout = lostAnswer{}

	if answer := ct.apply(line); answer.err != nil {
		t.Errorf("email:connect-microsoft error = %v, want nil so that the line is recorded", answer.err)
	}

	if saved := ct.connectionCount(); saved != 1 {
		t.Errorf("the line saved %d connections, want 1", saved)
	}
}

func TestDisconnectPreviewsUntilTheLineApplies(t *testing.T) {
	t.Parallel()

	ct := newConnectTest(t)
	box := connect(t, ct.pool, sdk.DefaultTenantID, valuesAt("info@example.com")).box
	storeFailures(t, ct.pool, sdk.DefaultTenantID, box,
		failedMailAt("microsoft:a", providerError, mailReceived, time.Time{}))

	line := workspaceLine(sdk.DefaultTenantID)
	previewAnswer := ct.run("email:disconnect", line)
	previewCount := ct.connectionCount()
	line.apply = true
	applyAnswer := ct.run("email:disconnect", line)

	if want := (commandAnswer{
		stdout: "would disconnect info@example.com, the mail stored so far stays\n" +
			"would delete the record of 1 mail of info@example.com that could not be stored\n",
	}); previewAnswer != want || previewCount != 1 {
		t.Errorf("the preview = %+v and left %d connections, want %+v and the connection kept", previewAnswer,
			previewCount, want)
	}
	if want := (commandAnswer{
		stdout: "disconnected info@example.com, the mail stored so far stays\n" +
			"deleted the record of 1 mail of info@example.com that could not be stored\n",
	}); applyAnswer != want || ct.connectionCount() != 0 {
		t.Errorf("the line with -yes = %+v, want %+v and no connection left", applyAnswer, want)
	}
	if boxes := mailboxRows(t, ct.pool, sdk.DefaultTenantID); boxes != 1 {
		t.Errorf("the workspace has %d mailboxes, want its mailbox kept", boxes)
	}
}

func TestDisconnectOfAWorkspaceWithNoConnectionSaysSo(t *testing.T) {
	t.Parallel()

	ct := newConnectTest(t)
	connect(t, ct.pool, storeWorkspace(t, ct.pool), valuesAt("info@example.com"))
	line := workspaceLine(sdk.DefaultTenantID)
	line.apply = true

	answer := ct.run("email:disconnect", line)

	if want := "email:disconnect: the workspace has no connected mailbox"; answer.err == nil ||
		answer.err.Error() != want || errors.Is(answer.err, gonsole.ErrMisused) || answer.stdout != "" {
		t.Errorf("email:disconnect = %q, %v, want the error %q", answer.stdout, answer.err, want)
	}
	if left := ct.connectionCount(); left != 1 {
		t.Errorf("%d connections are left, want the one of the other workspace", left)
	}
}

func TestDisconnectReportsADatabaseThatFails(t *testing.T) {
	t.Parallel()

	for table, want := range map[string]string{
		"mailbox_connections": "email: read the connection: ",
		"failed_mail":         "email: delete the failed mail of the mailbox: ",
	} {
		t.Run(table, func(t *testing.T) {
			t.Parallel()
			ct := newConnectTest(t)
			connect(t, ct.pool, sdk.DefaultTenantID, valuesAt("info@example.com"))
			ct.renameTable(table)

			answer := ct.run("email:disconnect", workspaceLine(sdk.DefaultTenantID))

			if pgCode(answer.err) != undefinedTable || !strings.HasPrefix(answer.err.Error(), want) {
				t.Errorf("email:disconnect error = %v, want %q", answer.err, want)
			}
		})
	}
}

func TestRegisterKeepsATokenForEachWorkspaceTheHostKeeps(t *testing.T) {
	t.Parallel()

	for tenantsHeld, want := range map[int]int{-1: 256, 0: 256, 8: 8} {
		if got := tokenCacheSize(tenantsHeld); got != want {
			t.Errorf("tokenCacheSize(%d) = %d, want %d", tenantsHeld, got, want)
		}
	}
}
