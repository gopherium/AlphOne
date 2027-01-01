// SPDX-License-Identifier: Elastic-2.0

package main

import (
	"errors"
	"fmt"
	"maps"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/cucumber/godog"
	"github.com/google/uuid"

	"github.com/gopherium/framework/gonsole"
	"github.com/gopherium/framework/gonsole/testkit"

	"github.com/gopherium/alphone/plugins/email/microsoft/microsofttest"
)

// emailSyncFeature is the feature fetching the mail of a Microsoft 365 mailbox answers to.
const emailSyncFeature = "../../test/features/features/email-sync.feature"

// syncPollInterval is the pause between two reads of a mailbox within one scenario.
const syncPollInterval = 200 * time.Millisecond

// syncTimes are the settings that let AlphOne read a mailbox many times within one scenario, no lease running out.
var syncTimes = map[string]string{
	"ALPHONE_EMAIL_POLL_INTERVAL":       syncPollInterval.String(),
	"ALPHONE_EMAIL_POLL_CLAIM_INTERVAL": "50ms",
	"ALPHONE_EMAIL_PROVIDER_TIMEOUT":    "2s",
	"ALPHONE_EMAIL_DOWNLOAD_TIMEOUT":    "2s",
	"ALPHONE_EMAIL_POLL_BUDGET":         "5s",
	"ALPHONE_EMAIL_POLL_LEASE":          "1m",
}

// syncScenario is what one email sync scenario keeps between its steps, beside what the email steps keep.
type syncScenario struct {
	*emailScenario
	microsoft    *microsofttest.Server
	mailIDs      map[string]string
	secondServer *emailScenario
}

// initializeEmailSync returns the binding of the email sync steps beside the email steps, t holding their databases.
func initializeEmailSync(t *testing.T) func(*godog.ScenarioContext) {
	return func(sc *godog.ScenarioContext) {
		s := newSyncScenario(t)
		bindEmailSteps(sc, s.emailScenario)
		s.bindConnections(sc)
		s.bindMicrosoft(sc)
		s.bindMailboxMails(sc)
		s.bindMicrosoftFaults(sc)
		s.bindServing(sc)
		s.bindOutcomes(sc)
	}
}

// newSyncScenario returns the state of one email sync scenario whose settings name a Microsoft 365 of its own.
func newSyncScenario(t *testing.T) *syncScenario {
	s := &syncScenario{
		emailScenario: newEmailScenario(t), microsoft: microsofttest.NewServer(t), mailIDs: map[string]string{},
		secondServer: newEmailScenario(t),
	}
	maps.Copy(s.env, syncTimes)
	s.env["ALPHONE_ENCRYPTION_KEY"] = currentEncryptionKey
	s.env["ALPHONE_EMAIL_MICROSOFT_GRAPH_URL"] = s.microsoft.GraphURL
	s.env["ALPHONE_EMAIL_MICROSOFT_LOGIN_URL"] = s.microsoft.LoginURL
	return s
}

// bindConnections binds the steps that connect a mailbox and read what the commands answer.
func (s *syncScenario) bindConnections(sc *godog.ScenarioContext) {
	sc.When(`^the administrator previews connecting "([^"]*)" to "([^"]*)"$`, s.previewConnecting)
	sc.When(`^the administrator connects "([^"]*)" to "([^"]*)"$`, s.connect)
	sc.Given(`^the administrator connected "([^"]*)" to "([^"]*)"$`, s.connectOrFail)
	sc.When(`^the administrator connects "([^"]*)" to "([^"]*)" with the client secret "([^"]*)"$`, s.connectWithSecret)
	sc.When(`^the administrator connects "([^"]*)" to "([^"]*)" with a new client secret$`, s.connect)
	sc.When(`^the administrator disconnects the mailbox of "([^"]*)"$`, s.disconnect)
	sc.When(`^the member "([^"]*)" connects "([^"]*)" to "([^"]*)"$`, s.connectAsMember)
	sc.Then(`^the answer says "([^"]*)"$`, s.stdoutCarries)
	sc.Then(`^the mailbox of "([^"]*)" is "([^"]*)"$`, s.wantState)
}

// bindMicrosoft binds the steps that prepare Microsoft 365 and count what it was asked.
func (s *syncScenario) bindMicrosoft(sc *godog.ScenarioContext) {
	sc.Given(`^Microsoft 365 holds the shared mailbox "([^"]*)"$`, s.microsoft.AddMailbox)
	sc.Then(`^Microsoft 365 was asked nothing$`, s.wantNoCalls)
}

// runConnect runs email:connect-microsoft of address for the workspace acting as actor, typing clientSecret.
func (s *syncScenario) runConnect(address, workspace, actor, clientSecret string, flags ...string) {
	s.result = s.answer(clientSecret+"\n", append([]string{
		"email:connect-microsoft", s.workspaces[workspace].String(), "-as", actor, "-mailbox", address,
		"-tenant-id", microsofttest.TenantID, "-client-id", microsofttest.ClientID,
	}, flags...)...)
}

// previewConnecting connects the mailbox at address to the workspace with no -yes.
func (s *syncScenario) previewConnecting(address, workspace string) {
	s.runConnect(address, workspace, s.operator, s.microsoft.ClientSecret())
}

// connect connects the mailbox at address to the workspace, confirmed with -yes.
func (s *syncScenario) connect(address, workspace string) {
	s.connectWithSecret(address, workspace, s.microsoft.ClientSecret())
}

// connectOrFail connects the mailbox at address to the workspace and fails unless the command exits 0.
func (s *syncScenario) connectOrFail(address, workspace string) error {
	s.connect(address, workspace)
	return s.wantExitZero()
}

// connectWithSecret connects the mailbox at address to the workspace with clientSecret, confirmed with -yes.
func (s *syncScenario) connectWithSecret(address, workspace, clientSecret string) {
	s.runConnect(address, workspace, s.operator, clientSecret, "-yes")
}

// connectAsMember connects the mailbox at address to the workspace acting as the member at email.
func (s *syncScenario) connectAsMember(email, address, workspace string) {
	s.runConnect(address, workspace, email, s.microsoft.ClientSecret(), "-yes")
}

// stdoutCarries fails unless the last command wrote text on stdout.
func (s *syncScenario) stdoutCarries(text string) error {
	if !strings.Contains(s.result.Stdout, text) {
		return fmt.Errorf("stdout %q does not carry %q", s.result.Stdout, text)
	}
	return nil
}

// status returns what email:status prints about the workspace, an error unless it exits 0.
func (s *syncScenario) status(workspace string) (string, error) {
	got := s.answer("", "email:status", s.workspaces[workspace].String())
	if got.Code != gonsole.ExitDone {
		return "", fmt.Errorf("email:status of %s exited with %d and stderr %q, want 0", workspace, got.Code, got.Stderr)
	}
	return got.Stdout, nil
}

// wantState fails unless email:status names state for the mailbox of the workspace.
func (s *syncScenario) wantState(workspace, state string) error {
	status, err := s.status(workspace)
	if err != nil {
		return err
	}
	if !regexp.MustCompile(`(?m)^state +` + regexp.QuoteMeta(state) + `$`).MatchString(status) {
		return fmt.Errorf("email:status of %s answers %q, want the state %q", workspace, status, state)
	}
	return nil
}

// wantNoCalls fails unless Microsoft 365 got no request.
func (s *syncScenario) wantNoCalls() error {
	if calls := s.microsoft.Calls(); calls != 0 {
		return fmt.Errorf("Microsoft 365 got %d requests, want none", calls)
	}
	return nil
}

func TestEmailSync(t *testing.T) {
	runFeature(t, emailSyncFeature, initializeEmailSync(t))
}

// newAcmeSyncScenario returns a sync scenario with an administrator, the workspace Acme and the mailbox to connect.
func newAcmeSyncScenario(t *testing.T) *syncScenario {
	t.Helper()
	if testing.Short() {
		t.Skip("skipping database test in short mode")
	}
	s := newSyncScenario(t)
	s.microsoft.AddMailbox(mailboxAddress)
	if err := s.migrateTheDatabase(t.Context()); err != nil {
		t.Fatalf("migrating the database: %v", err)
	}
	t.Cleanup(func() {
		if err := s.stop(); err != nil {
			t.Errorf("stopping AlphOne: %v", err)
		}
	})
	if err := errors.Join(
		s.holdAdministrator("admin@example.com"), s.createWorkspace(t.Context(), "Acme"),
	); err != nil {
		t.Fatalf("preparing the workspace: %v", err)
	}
	return s
}

func TestTheRecordsNameAConnectedMailboxAndNeverItsClientSecret(t *testing.T) {
	t.Parallel()

	s := newAcmeSyncScenario(t)
	if err := s.connectOrFail(mailboxAddress, "Acme"); err != nil {
		t.Fatal(err)
	}

	records := s.answer("", "account:records")

	if records.Code != gonsole.ExitDone || !strings.Contains(records.Stdout, "email:connect-microsoft") ||
		!strings.Contains(records.Stdout, mailboxAddress) {
		t.Errorf("account:records = %+v, want the connected mailbox on record", records)
	}
	for _, result := range []testkit.Result{s.result, records} {
		if text := fmt.Sprint(result); strings.Contains(text, s.microsoft.ClientSecret()) {
			t.Errorf("the client secret shows in %q, want it nowhere", text)
		}
	}
}

func TestTheMailboxCommandsWorkWhileAlphOneServes(t *testing.T) {
	t.Parallel()

	s := newAcmeSyncScenario(t)
	if err := s.serveAlphOne(); err != nil {
		t.Fatal(err)
	}

	if err := s.connectOrFail(mailboxAddress, "Acme"); err != nil {
		t.Error(err)
	}
	if status, err := s.status("Acme"); err != nil || !strings.Contains(status, mailboxAddress) {
		t.Errorf("email:status = %q, %v, want the connected mailbox", status, err)
	}
	if err := s.disconnect("Acme"); err != nil {
		t.Error(err)
	}
	if err := s.wantState("Acme", "not connected"); err != nil {
		t.Error(err)
	}
}

func TestTheMailboxCommandsNameAWorkspaceThatDoesNotExist(t *testing.T) {
	t.Parallel()

	s := newAcmeSyncScenario(t)
	unknownID := uuid.Must(uuid.NewV7())
	s.workspaces["Globex"] = unknownID

	s.connect(mailboxAddress, "Globex")
	status := s.answer("", "email:status", unknownID.String())

	for command, result := range map[string]testkit.Result{"email:connect-microsoft": s.result, "email:status": status} {
		want := "alphone: " + command + ": no workspace has the id " + unknownID.String() + "\n"
		if result.Code != gonsole.ExitFailed || result.Stderr != want {
			t.Errorf("%s = %+v, want exit code %d and %q", command, result, gonsole.ExitFailed, want)
		}
	}
}
