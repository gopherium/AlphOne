// SPDX-License-Identifier: Elastic-2.0

package email

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"testing"
	"testing/iotest"
	"time"

	"github.com/google/uuid"

	"github.com/gopherium/alphone/plugins/email/provider"
	"github.com/gopherium/alphone/sdk"
)

// errDownloadFailed is the failure of a download that says nothing about the other mail.
var errDownloadFailed = errors.New("the download answered 500")

// fakeProvider is a mail provider whose pages and raw mails a test sets, recording every call.
type fakeProvider struct {
	// pages are the pages by the cursor they are read at, any other cursor answering a page with no mail.
	pages map[string]provider.Page
	// rawMails are the raw mails by id.
	rawMails map[string][]byte
	// beforeList runs ahead of each List when set, and its error replaces the page.
	beforeList func(cursor string) error
	// beforeFetch runs ahead of each Fetch when set, and its error replaces the mail.
	beforeFetch func(ctx context.Context, id string) error
	// breaksOff ends every raw mail in its middle with an error when set.
	breaksOff bool
	// listCursors are the cursors of each List in order.
	listCursors []string
	// listStarts are the times each List was asked for mail from, in order.
	listStarts []time.Time
	// fetchIDs are the ids of each Fetch in order.
	fetchIDs []string
	// openDownloads counts the downloads opened and not closed yet.
	openDownloads int
}

// CheckAccess answers that the mailbox can be read.
func (p *fakeProvider) CheckAccess(context.Context) error {
	return nil
}

// List records the call, runs beforeList and answers the page at cursor.
func (p *fakeProvider) List(_ context.Context, cursor string, since time.Time) (provider.Page, error) {
	p.listCursors, p.listStarts = append(p.listCursors, cursor), append(p.listStarts, since)
	if p.beforeList != nil {
		if err := p.beforeList(cursor); err != nil {
			return provider.Page{}, err
		}
	}
	page, ok := p.pages[cursor]
	if !ok {
		return provider.Page{Cursor: cursor}, nil
	}
	return page, nil
}

// Fetch records the call, runs beforeFetch and answers the raw mail id names.
func (p *fakeProvider) Fetch(ctx context.Context, id string) (io.ReadCloser, error) {
	p.fetchIDs = append(p.fetchIDs, id)
	if p.beforeFetch != nil {
		if err := p.beforeFetch(ctx, id); err != nil {
			return nil, err
		}
	}
	raw, ok := p.rawMails[id]
	if !ok {
		return nil, provider.ErrMessageNotFound
	}
	p.openDownloads++
	var body io.Reader = bytes.NewReader(raw)
	if p.breaksOff {
		body = io.MultiReader(bytes.NewReader(raw[:len(raw)/2]), iotest.ErrReader(errDownloadFailed))
	}
	return &openDownload{Reader: body, provider: p}, nil
}

// openDownload is a raw mail its provider counts as open until its Close.
type openDownload struct {
	io.Reader
	// provider is the provider that opened the mail.
	provider *fakeProvider
}

// Close takes the mail off the count.
func (d *openDownload) Close() error {
	d.provider.openDownloads--
	return nil
}

// pollTest is one test of a run over the mailbox of the default workspace, beside its provider and its clock.
type pollTest struct {
	*ingestTest
	// fetcher runs over the mailbox.
	fetcher *mailFetcher
	// provider hands over the mail.
	provider *fakeProvider
	// connectedAt is when the mailbox was connected.
	connectedAt time.Time
	// clock is the time the fetcher sees.
	clock time.Time
	// spendBudget ends the time of the run that goes on.
	spendBudget func()
}

// newPollTest returns a test whose default workspace holds the connected mailbox info@example.com, due at once.
func newPollTest(t *testing.T, change ...func(*settings)) *pollTest {
	t.Helper()
	var cfg settings
	it := newIngestTest(t, append(change, func(s *settings) { cfg = *s })...)
	pt := &pollTest{
		ingestTest: it, clock: ingestNow,
		provider: &fakeProvider{pages: map[string]provider.Page{}, rawMails: map[string][]byte{}},
	}
	pt.connect(sdk.DefaultTenantID, "info@example.com")
	pt.connectedAt = storedConnection(t, it.pool, sdk.DefaultTenantID).backfillBefore
	pt.fetcher = newMailFetcher(it.ingester, nil, cfg)
	pt.fetcher.encrypter = workspaceEncrypter{}
	pt.fetcher.openMailbox = func(conn connection, secret string) provider.Provider {
		if secret != clientSecret {
			t.Errorf("the run opened %s with the client secret %q, want the one that was saved", conn.address, secret)
		}
		return pt.provider
	}
	pt.fetcher.now = func() time.Time { return pt.clock }
	pt.fetcher.afterFunc = func(d time.Duration, f func()) *time.Timer {
		pt.spendBudget = f
		return time.AfterFunc(d, f)
	}
	t.Cleanup(pt.wantNoMailInTheLog)
	return pt
}

// connect connects the workspace tenant to the mailbox at address with the client secret of the connection tests.
func (pt *pollTest) connect(tenant uuid.UUID, address string) {
	pt.t.Helper()
	encrypted, err := encryptClientSecret(pt.t.Context(), workspaceEncrypter{}, tenant, clientSecret)
	if err != nil {
		pt.t.Fatalf("encryptClientSecret() error = %v, want nil", err)
	}
	values := valuesAt(address)
	values.encryptedSecret = encrypted
	connect(pt.t, pt.pool, tenant, values)
}

// message puts raw into the provider under id and returns its place in a listing, received an hour before the connect.
func (pt *pollTest) message(id string, raw []byte, change ...func(*provider.Message)) provider.Message {
	pt.provider.rawMails[id] = raw
	message := provider.Message{
		ID: id, ReceivedAt: pt.connectedAt.Add(-time.Hour).Truncate(time.Second),
		Addresses: []string{"maria.perez@example.com", "info@example.com"},
	}
	for _, apply := range change {
		apply(&message)
	}
	return message
}

// order returns the place in a listing of the order n of Maria Perez, whose id is order-n.
func (pt *pollTest) order(n int, change ...func(*provider.Message)) provider.Message {
	return pt.message(fmt.Sprintf("order-%d", n), numberedMail(n), change...)
}

// orders returns the places in a listing of the orders 1 to count.
func (pt *pollTest) orders(count int) []provider.Message {
	messages := make([]provider.Message, count)
	for i := range messages {
		messages[i] = pt.order(i + 1)
	}
	return messages
}

// receivedAt returns a change that sets when a mail was received, cut to the second as a provider gives it.
func receivedAt(at time.Time) func(*provider.Message) {
	return func(message *provider.Message) { message.ReceivedAt = at.Truncate(time.Second) }
}

// fromAddress returns a change that lists a mail from address to the mailbox.
func fromAddress(address string) func(*provider.Message) {
	return func(message *provider.Message) { message.Addresses = []string{address, "info@example.com"} }
}

// setLastPage has the provider answer messages at cursor as the last page of a round.
func (pt *pollTest) setLastPage(cursor string, messages ...provider.Message) {
	pt.provider.pages[cursor] = provider.Page{Messages: messages, Cursor: "the next round"}
}

// setPageBefore has the provider answer messages at cursor with more of the round at nextCursor.
func (pt *pollTest) setPageBefore(nextCursor, cursor string, messages ...provider.Message) {
	pt.provider.pages[cursor] = provider.Page{Messages: messages, Cursor: nextCursor, HasMore: true}
}

// failDownloads has every download of the mails ids fail with err.
func (pt *pollTest) failDownloads(err error, ids ...string) {
	pt.provider.beforeFetch = func(_ context.Context, id string) error {
		if slices.Contains(ids, id) {
			return err
		}
		return nil
	}
}

// claim claims the mailbox of the default workspace as one that is due now.
func (pt *pollTest) claim() connection {
	pt.t.Helper()
	setColumns(pt.t, pt.pool, sdk.DefaultTenantID, "next_poll_at = now()")
	conn := claim(pt.t, pt.pool)
	if conn.tenantID != sdk.DefaultTenantID {
		pt.t.Fatalf("claimConnection() = %+v, want the mailbox of the default workspace", conn)
	}
	return conn
}

// poll runs once over the mailbox of the default workspace and returns its connection after the run.
func (pt *pollTest) poll() connection {
	pt.t.Helper()
	return pt.pollIn(pt.t.Context())
}

// pollIn runs once over the mailbox of the default workspace within ctx and returns its connection after the run.
func (pt *pollTest) pollIn(ctx context.Context) connection {
	pt.t.Helper()
	pt.fetcher.poll(ctx, pt.claim())
	return storedConnection(pt.t, pt.pool, sdk.DefaultTenantID)
}

// storeFailure stores mail as a failed mail of the mailbox whose next try has come, changed by each of change.
func (pt *pollTest) storeFailure(message provider.Message, reason string, change ...func(*dueMail)) {
	pt.t.Helper()
	mail := failedMailAt(microsoftPrefix+message.ID, reason, message.ReceivedAt, databaseTime(pt.t, pt.pool))
	mail.in.Backfill = true
	for _, apply := range change {
		apply(&mail)
	}
	storeFailures(pt.t, pt.pool, sdk.DefaultTenantID, pt.box, mail)
}

// makeFailuresDue lets the next try of every failed mail that has one come now.
func (pt *pollTest) makeFailuresDue() {
	pt.t.Helper()
	pt.exec("UPDATE plugin_email.failed_mail SET next_attempt_at = now() WHERE next_attempt_at IS NOT NULL")
}

// failure returns the failure of the mail id, failing the test when there is none.
func (pt *pollTest) failure(id string) failedMail {
	pt.t.Helper()
	return heldFailure(pt.t, pt.pool, pt.box, microsoftPrefix+id)
}

// failureIfAny returns the failure of the mail id, and whether it has one.
func (pt *pollTest) failureIfAny(id string) (failedMail, bool) {
	pt.t.Helper()
	failure, found, err := readFailedMail(pt.t.Context(), pt.pool, sdk.DefaultTenantID, pt.box.id, microsoftPrefix+id)
	if err != nil {
		pt.t.Fatalf("readFailedMail() error = %v, want nil", err)
	}
	return failure, found
}

// wantRetryUntouched fails the test unless the mail id is still due as storeFailure left it.
func (pt *pollTest) wantRetryUntouched(id string) {
	pt.t.Helper()
	if failure := pt.failure(id); failure.attempts != 1 || failure.nextAttemptAt.After(databaseTime(pt.t, pt.pool)) {
		pt.t.Errorf("the failure of %s = %+v, want no try of it", id, failure)
	}
}

// wantFetched fails the test unless the provider was asked for exactly the raw mails ids, in order.
func (pt *pollTest) wantFetched(ids ...string) {
	pt.t.Helper()
	if !slices.Equal(pt.provider.fetchIDs, ids) {
		pt.t.Errorf("the provider was asked for the raw mails %q, want %q", pt.provider.fetchIDs, ids)
	}
	if pt.provider.openDownloads != 0 {
		pt.t.Errorf("%d downloads are open after the run, want every one closed", pt.provider.openDownloads)
	}
}

// wantFailedRefs fails the test unless exactly the mails ids are failed mail of the default workspace.
func (pt *pollTest) wantFailedRefs(ids ...string) {
	pt.t.Helper()
	want := mapEach(ids, func(id string) string { return microsoftPrefix + id })
	slices.Sort(want)
	if refs := failedRefs(pt.t, pt.pool, sdk.DefaultTenantID); !slices.Equal(refs, want) {
		pt.t.Errorf("the failed mail of the workspace is %q, want %q", refs, want)
	}
}

// wantWait fails the test unless conn is read again minWait to maxWait after its run, which ended a moment ago.
func wantWait(t *testing.T, conn connection, minWait, maxWait time.Duration) {
	t.Helper()
	const runTimeMax = 30 * time.Second
	if wait := conn.nextPollAt.Sub(conn.readAt); wait > maxWait || wait < minWait-runTimeMax {
		t.Errorf("the mailbox is read again in %v, want %v to %v", wait, minWait, maxWait)
	}
}

// wantNoMailInTheLog fails the test when the log names an address, a subject, a place in the listing or the secret.
func (pt *pollTest) wantNoMailInTheLog() {
	pt.t.Helper()
	for _, privateText := range []string{"@", "example.com", "Order ", "Your quote", "the next round", clientSecret} {
		if strings.Contains(pt.logged.String(), privateText) {
			pt.t.Errorf("the log names %q:\n%s", privateText, pt.logged)
		}
	}
}

// logLine returns the one line of the log with msg, failing the test unless exactly one holds it.
func (pt *pollTest) logLine(msg string) map[string]any {
	pt.t.Helper()
	var lines []map[string]any
	for _, line := range loggedLines(pt.t, pt.logged) {
		if line["msg"] == msg {
			lines = append(lines, line)
		}
	}
	if len(lines) != 1 {
		pt.t.Fatalf("the log holds %d lines %q, want one:\n%s", len(lines), msg, pt.logged)
	}
	return lines[0]
}
