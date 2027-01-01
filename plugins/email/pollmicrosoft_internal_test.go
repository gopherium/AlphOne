// SPDX-License-Identifier: Elastic-2.0

package email

import (
	"context"
	"io"
	"slices"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/gopherium/alphone/plugins/email/microsoft/microsofttest"
	"github.com/gopherium/alphone/plugins/email/provider"
	"github.com/gopherium/alphone/sdk"
)

// microsoftPollTest is one test of a run whose mailbox stands on a fake Microsoft 365.
type microsoftPollTest struct {
	*pollTest
	// server is the Microsoft 365 that holds the mailbox.
	server *microsofttest.Server
}

// newMicrosoftPollTest returns a test whose run reads info@example.com on a fake Microsoft 365, two mails a page.
func newMicrosoftPollTest(t *testing.T, downloadTimeout time.Duration) *microsoftPollTest {
	t.Helper()
	pt, server := newPollTest(t), microsofttest.NewServer(t)
	server.AddMailbox("info@example.com")
	cfg, err := readSettings(sdk.Deps{Env: settingsEnv(map[string]string{
		"ALPHONE_EMAIL_MICROSOFT_GRAPH_URL": server.GraphURL, "ALPHONE_EMAIL_MICROSOFT_LOGIN_URL": server.LoginURL,
		pollBatchSetting: "2",
	})})
	if err != nil {
		t.Fatalf("readSettings() error = %v, want nil", err)
	}
	cfg.provider.downloadTimeout = downloadTimeout
	client, err := newMicrosoftClient(sdk.Deps{}, cfg)
	if err != nil {
		t.Fatalf("newMicrosoftClient() error = %v, want nil", err)
	}
	pt.fetcher = newMailFetcher(pt.ingester, client, pt.fetcher.cfg)
	pt.fetcher.encrypter = workspaceEncrypter{}
	mt := &microsoftPollTest{pollTest: pt, server: server}
	mt.saveSecret()
	return mt
}

// saveSecret connects the mailbox with the client secret the server takes now.
func (mt *microsoftPollTest) saveSecret() {
	mt.t.Helper()
	encrypted, err := encryptClientSecret(
		mt.t.Context(), workspaceEncrypter{}, sdk.DefaultTenantID, mt.server.ClientSecret())
	if err != nil {
		mt.t.Fatalf("encryptClientSecret() error = %v, want nil", err)
	}
	setColumns(mt.t, mt.pool, sdk.DefaultTenantID, "provider_secret = $2", encrypted)
}

// deliver puts a mail with subject from sender into the inbox age before now and returns its id.
func (mt *microsoftPollTest) deliver(subject, sender string, age time.Duration) string {
	return mt.server.Deliver("info@example.com", microsofttest.Mail{
		From: sender, To: []string{"info@example.com"}, Subject: subject, Text: "Please send one lamp.",
		ReceivedAt: time.Now().Add(-age),
	})
}

// subjects returns the subject of every stored mail in order.
func (mt *microsoftPollTest) subjects() []string {
	mt.t.Helper()
	rows, _ := mt.pool.Query(mt.t.Context(), "SELECT subject FROM plugin_email.messages ORDER BY subject")
	subjects, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		mt.t.Fatalf("reading the subjects: %v", err)
	}
	return subjects
}

func TestARunReadsAWholeFirstRoundOfMicrosoft(t *testing.T) {
	t.Parallel()

	mt := newMicrosoftPollTest(t, defaultDownloadTimeout)
	for _, subject := range []string{"Order 1", "Order 2", "Order 3"} {
		mt.deliver(subject, "maria.perez@example.com", time.Hour)
	}
	mt.deliver("Offer", "stranger@example.com", time.Hour)
	mt.deliver("Old order", "maria.perez@example.com", 31*24*time.Hour)
	mt.server.Send("info@example.com", microsofttest.Mail{
		From: "info@example.com", To: []string{"maria.perez@example.com"}, Subject: "Reply", Text: "Here it is.",
		ReceivedAt: time.Now().Add(-time.Minute),
	})

	conn := mt.poll()

	if want := []string{"Order 1", "Order 2", "Order 3", "Reply"}; !slices.Equal(mt.subjects(), want) ||
		mt.server.Downloads() != len(want) || len(mt.events()) != 0 {
		t.Errorf("the run stored %q after %d downloads and raised %d events, want %q, one download each and no event",
			mt.subjects(), mt.server.Downloads(), len(mt.events()), want)
	}
	wantFault(t, conn, "", 0)
	if conn.lastPolledAt.IsZero() || conn.syncCursor == "" || conn.listedMails < 5 || conn.matchedMails < 4 {
		t.Errorf("the connection = %+v, want a finished round and its counts", conn)
	}
	mt.deliver("Order 4", "maria.perez@example.com", 0)
	nextConn := mt.poll()
	if events := mt.eventSubjects(); !slices.Equal(events, []string{"Order 4"}) || mt.server.Downloads() != 5 {
		t.Errorf("the next run raised the events %q after %d downloads in all, want that of the new mail and 5", events,
			mt.server.Downloads())
	}
	wantFault(t, nextConn, "", 0)
}

func TestARunStartsOverWhenMicrosoftForgetsItsPlace(t *testing.T) {
	t.Parallel()

	mt := newMicrosoftPollTest(t, defaultDownloadTimeout)
	for _, subject := range []string{"Order 1", "Order 2", "Order 3"} {
		mt.deliver(subject, "maria.perez@example.com", time.Hour)
	}
	polledAt := mt.poll().lastPolledAt
	mt.server.ExpireLinks()
	mt.deliver("Order 4", "maria.perez@example.com", 0)
	mt.deliver("Order 5", "maria.perez@example.com", 30*time.Minute)

	conn := mt.poll()

	if len(mt.subjects()) != 5 || mt.server.Downloads() != 5 {
		t.Errorf("the runs stored %q after %d downloads, want 5 mails and one download each", mt.subjects(),
			mt.server.Downloads())
	}
	if events := mt.eventSubjects(); !slices.Equal(events, []string{"Order 4"}) {
		t.Errorf("the run raised the events %q, want that of the mail after the last round", events)
	}
	wantFault(t, conn, "", 0)
	if conn.restartedRounds != 0 || !conn.lastPolledAt.After(polledAt) || !conn.backfillBefore.Equal(polledAt) {
		t.Errorf("the connection = %+v, want a new round finished after the one at %v", conn, polledAt)
	}
	mt.logLine(restartLine)
}

func TestARunDropsAMailMicrosoftSaysTwiceItDoesNotHold(t *testing.T) {
	t.Parallel()

	mt := newMicrosoftPollTest(t, defaultDownloadTimeout)
	mt.server.AddMailbox("hello@example.com")
	id := mt.server.Deliver("hello@example.com", microsofttest.Mail{
		From: "maria.perez@example.com", To: []string{"hello@example.com"}, Subject: "Moved", Text: "Hello.",
	})
	mt.storeFailure(mt.message(id, nil), providerError)

	conn := mt.poll()

	wantFault(t, conn, "", 0)
	mt.wantRetry(id, mailNotFound, time.Minute, 2*time.Minute)
	mt.makeFailuresDue()
	nextConn := mt.poll()
	wantFault(t, nextConn, "", 0)
	mt.wantFailedRefs()
	if downloads := mt.server.Downloads(); downloads != 2 || mt.mails() != 0 {
		t.Errorf("the runs asked for %d downloads and stored %d mails, want 2 and none", downloads, mt.mails())
	}
}

func TestARunWaitsAsLongAsMicrosoftAsks(t *testing.T) {
	t.Parallel()

	mt := newMicrosoftPollTest(t, defaultDownloadTimeout)
	mt.server.Throttle("info@example.com", 10*time.Minute)

	conn := mt.poll()

	wantFault(t, conn, "throttled", 1)
	wantWait(t, conn, 10*time.Minute, 10*time.Minute)
}

func TestARunSurvivesDownloadsOfMicrosoftThatFailOrNeverEnd(t *testing.T) {
	t.Parallel()

	mt := newMicrosoftPollTest(t, 2*time.Second)
	failingID := mt.deliver("Order 1", "maria.perez@example.com", time.Hour)
	mt.server.FailDownloads(failingID, 1)
	endlessID := mt.deliver("Order 2", "maria.perez@example.com", 2*time.Hour)
	mt.server.HangDownloads(endlessID)
	mt.deliver("Order 3", "maria.perez@example.com", 3*time.Hour)

	conn := mt.poll()

	if subjects := mt.subjects(); !slices.Equal(subjects, []string{"Order 3"}) {
		t.Errorf("the run stored %q, want the mail whose download works", subjects)
	}
	mt.wantFailedRefs(failingID, endlessID)
	mt.wantRetry(failingID, providerError, time.Minute, time.Minute)
	mt.wantRetry(endlessID, providerError, time.Minute, time.Minute)
	wantFault(t, conn, "", 0)
}

// stoppingMailbox is a mailbox that ends the run once a download is open.
type stoppingMailbox struct {
	provider.Provider
	// stop ends the run.
	stop func()
}

// Fetch opens the raw mail id names and ends the run.
func (m stoppingMailbox) Fetch(ctx context.Context, id string) (io.ReadCloser, error) {
	defer m.stop()
	return m.Provider.Fetch(ctx, id)
}

func TestAStopInTheMiddleOfADownloadOfMicrosoftLeavesNoFailedMail(t *testing.T) {
	t.Parallel()

	mt := newMicrosoftPollTest(t, defaultDownloadTimeout)
	mt.server.HangDownloads(mt.deliver("Order 1", "maria.perez@example.com", time.Hour))
	ctx, stop := context.WithCancel(t.Context())
	openMailbox := mt.fetcher.openMailbox
	mt.fetcher.openMailbox = func(conn connection, secret string) provider.Provider {
		return stoppingMailbox{Provider: openMailbox(conn, secret), stop: stop}
	}

	conn := mt.pollIn(ctx)

	mt.wantFailedRefs()
	wantFault(t, conn, "", 0)
	wantWait(t, conn, 0, 0)
	if conn.syncCursor != "" || mt.server.Downloads() != 1 {
		t.Errorf("the run stands at %q after %d downloads, want the start and one", conn.syncCursor, mt.server.Downloads())
	}
}

func TestARunReportsASecretMicrosoftRejects(t *testing.T) {
	t.Parallel()

	mt := newMicrosoftPollTest(t, defaultDownloadTimeout)
	mt.deliver("Order 1", "maria.perez@example.com", time.Hour)
	mt.server.EndSecret()

	conn := mt.poll()

	wantFault(t, conn, "invalid_credentials", 1)
	mt.saveSecret()
	nextConn := mt.poll()
	wantFault(t, nextConn, "", 0)
	if subjects := mt.subjects(); !slices.Equal(subjects, []string{"Order 1"}) {
		t.Errorf("the runs stored %q, want the mail once the secret is good", subjects)
	}
}
