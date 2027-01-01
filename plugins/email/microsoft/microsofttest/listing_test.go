// SPDX-License-Identifier: Elastic-2.0

package microsofttest_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/gopherium/alphone/plugins/email/microsoft/microsofttest"
)

// listedMail is one entry of a listing as a test reads it.
type listedMail struct {
	ID         string          `json:"id"`
	Subject    string          `json:"subject"`
	ReceivedAt time.Time       `json:"receivedDateTime"`
	IsDraft    bool            `json:"isDraft"`
	From       json.RawMessage `json:"from"`
	Removed    json.RawMessage `json:"@removed"`
}

// listedPage is one page of a listing as a test reads it.
type listedPage struct {
	Entries   []listedMail `json:"value"`
	NextLink  string       `json:"@odata.nextLink"`
	DeltaLink string       `json:"@odata.deltaLink"`
}

// subjects returns the subject of each entry, a dash for one that left the folder.
func (p listedPage) subjects() []string {
	subjects := make([]string, 0, len(p.Entries))
	for _, entry := range p.Entries {
		if entry.Removed != nil {
			subjects = append(subjects, "-")
			continue
		}
		subjects = append(subjects, entry.Subject)
	}
	return subjects
}

// openPage returns the page at target.
func openPage(t *testing.T, token, target string) listedPage {
	t.Helper()
	got := send(t, graphRequest(t, http.MethodGet, token, target))
	if got.status != http.StatusOK {
		t.Fatalf("GET %s = %d %s, want a page", target, got.status, got.body)
	}
	var page listedPage
	if err := json.Unmarshal([]byte(got.body), &page); err != nil {
		t.Fatalf("reading %s: %v", got.body, err)
	}
	return page
}

// filteredURL returns the address of a listing of the mail filter takes, newest first.
func filteredURL(server *microsofttest.Server, path, filter string) string {
	return server.GraphURL + "/users/info@example.com/mailFolders/" + path +
		"?$select=subject,receivedDateTime,isDraft&$filter=" + url.QueryEscape(filter) +
		"&$orderby=" + url.QueryEscape("receivedDateTime desc")
}

// listingURL returns the address of a listing of the mail received since a time, newest first.
func listingURL(server *microsofttest.Server, path string, since time.Time) string {
	return filteredURL(server, path, "receivedDateTime ge "+since.UTC().Format(time.RFC3339))
}

// serverWithMails returns a server whose mailbox got count mails, one a day, the last one a day ago.
func serverWithMails(t *testing.T, count int) *microsofttest.Server {
	t.Helper()
	server := microsofttest.NewServer(t)
	server.AddMailbox(mailboxAddress)
	for days := count; days > 0; days-- {
		server.Deliver(mailboxAddress, microsofttest.Mail{
			From: "maria.perez@example.com", To: []string{mailboxAddress},
			Subject: fmt.Sprintf("%d days ago", days), ReceivedAt: time.Now().AddDate(0, 0, -days),
		})
	}
	return server
}

func TestTheServerAnswersADeltaRoundInPages(t *testing.T) {
	t.Parallel()

	server := serverWithMails(t, 4)
	token := signIn(t, server)

	page1 := openPage(t, token, listingURL(server, "inbox/messages/delta", time.Now().Add(-84*time.Hour)))
	server.Deliver(mailboxAddress, microsofttest.Mail{Subject: "In the middle of the round"})
	page2 := openPage(t, token, page1.NextLink)
	round2 := openPage(t, token, page2.DeltaLink)
	round3 := openPage(t, token, round2.DeltaLink)

	if got := page1.subjects(); !slices.Equal(got, []string{"1 days ago", "2 days ago"}) || page1.DeltaLink != "" {
		t.Errorf("first page = %q with the delta link %q, want the two newest and a next link", got, page1.DeltaLink)
	}
	if got := page2.subjects(); !slices.Equal(got, []string{"3 days ago"}) || page2.NextLink != "" {
		t.Errorf("last page = %q with the next link %q, want the third mail and a delta link", got, page2.NextLink)
	}
	if got := round2.subjects(); !slices.Equal(got, []string{"In the middle of the round"}) {
		t.Errorf("second round = %q, want the mail that came in between", got)
	}
	if len(round3.Entries) != 0 || round3.DeltaLink == "" {
		t.Errorf("third round = %+v, want no mail and a delta link", round3)
	}
}

func TestTheServerShowsWhatLeftAFolderAndCameBack(t *testing.T) {
	t.Parallel()

	server := serverWithMails(t, 1)
	token := signIn(t, server)
	round1 := openPage(t, token, listingURL(server, "inbox/messages/delta", time.Now().AddDate(0, 0, -30)))
	id := round1.Entries[0].ID

	server.MoveOutAndBack(id)

	round2 := openPage(t, token, round1.DeltaLink)
	if got := round2.subjects(); !slices.Equal(got, []string{"-", "1 days ago"}) {
		t.Fatalf("entries = %q, want one that left and the same mail again", got)
	}
	if round2.Entries[0].ID != id || round2.Entries[1].ID != id {
		t.Errorf("ids = %s and %s, want %s twice", round2.Entries[0].ID, round2.Entries[1].ID, id)
	}
}

func TestADeletedMailLeavesItsMailbox(t *testing.T) {
	t.Parallel()

	server := serverWithMails(t, 2)
	token := signIn(t, server)
	since := time.Now().AddDate(0, 0, -30)
	round1 := openPage(t, token, listingURL(server, "inbox/messages/delta", since))
	id := round1.Entries[0].ID

	server.Delete(id)

	if round2 := openPage(t, token, round1.DeltaLink); len(round2.Entries) != 1 || round2.Entries[0].ID != id ||
		round2.Entries[0].Removed == nil {
		t.Errorf("changes = %+v, want the mail that left alone", round2.Entries)
	}
	if got := openPage(t, token, listingURL(server, "inbox/messages", since)).subjects(); !slices.Equal(
		got, []string{"2 days ago"}) {
		t.Errorf("list = %q, want the other mail alone", got)
	}
	got := send(t, graphRequest(t, http.MethodGet, token, downloadURL(server, id)))
	if got.status != http.StatusNotFound || !strings.Contains(got.body, "ErrorItemNotFound") {
		t.Errorf("download = %d %s, want 404 ErrorItemNotFound", got.status, got.body)
	}
	if newID := server.Deliver(mailboxAddress, microsofttest.Mail{}); newID == round1.Entries[1].ID || newID == id {
		t.Errorf("the next mail got the id %s, want one no mail had before", newID)
	}
}

func TestTheServerKeepsTheSentMailAndItsDraftsApart(t *testing.T) {
	t.Parallel()

	server := serverWithMails(t, 1)
	server.Send(mailboxAddress, microsofttest.Mail{Subject: "Your quote"})
	server.AddDraft(mailboxAddress, microsofttest.Mail{Subject: "Not finished"})

	page := openPage(t, signIn(t, server), listingURL(server, "sentitems/messages/delta", time.Now().AddDate(0, 0, -30)))

	if got := page.subjects(); !slices.Equal(got, []string{"Not finished", "Your quote"}) {
		t.Fatalf("sent mail = %q, want the draft and the sent mail", got)
	}
	if !page.Entries[0].IsDraft || page.Entries[1].IsDraft {
		t.Errorf("drafts = %v and %v, want the first alone", page.Entries[0].IsDraft, page.Entries[1].IsDraft)
	}
}

func TestTheServerAnswersOnlyTheFieldsACallSelects(t *testing.T) {
	t.Parallel()

	server := serverWithMails(t, 1)

	page := openPage(t, signIn(t, server), server.GraphURL+
		"/users/info@example.com/mailFolders/inbox/messages?$select=from")

	if entry := page.Entries[0]; entry.From == nil || entry.ID == "" || entry.Subject != "" {
		t.Errorf("entry = %+v, want the id and the sender alone", entry)
	}
}

func TestTheServerForgetsItsLinks(t *testing.T) {
	t.Parallel()

	server := serverWithMails(t, 9)
	token := signIn(t, server)
	page1 := openPage(t, token, listingURL(server, "inbox/messages/delta", time.Now().AddDate(0, 0, -30)))
	page2 := openPage(t, token, page1.NextLink)
	page3 := openPage(t, token, page2.NextLink)
	openPage(t, token, page1.NextLink)
	page4 := openPage(t, token, page3.NextLink)

	checkError := func(t *testing.T, link string, status int, code string) {
		t.Helper()
		got := send(t, graphRequest(t, http.MethodGet, token, link))
		if got.status != status || !strings.Contains(got.body, `"code":"`+code+`"`) {
			t.Errorf("answer = %d %s, want %d %s", got.status, got.body, status, code)
		}
	}
	checkError(t, page1.NextLink, http.StatusGone, "SyncStateNotFound")
	openPage(t, token, page2.NextLink)
	server.ExpireLinks()
	checkError(t, page4.NextLink, http.StatusGone, "SyncStateNotFound")
	checkError(t, page1.NextLink+"spoiled", http.StatusBadRequest, "BadRequest")
}

func TestTheServerListsEveryMailInPages(t *testing.T) {
	t.Parallel()

	server := serverWithMails(t, 4)
	token := signIn(t, server)

	page1 := openPage(t, token, listingURL(server, "inbox/messages", time.Now().Add(-84*time.Hour))+"&$top=2")
	page2 := openPage(t, token, page1.NextLink)

	if got := page1.subjects(); !slices.Equal(got, []string{"1 days ago", "2 days ago"}) {
		t.Errorf("first page = %q, want the two newest", got)
	}
	if got := page2.subjects(); !slices.Equal(got, []string{"3 days ago"}) || page2.NextLink != "" ||
		page2.DeltaLink != "" {
		t.Errorf("last page = %q with the links %q and %q, want the third mail and no link",
			got, page2.NextLink, page2.DeltaLink)
	}
}

func TestTheServerReadsThePageSizeOfAListFromItsTopAlone(t *testing.T) {
	t.Parallel()

	server := serverWithMails(t, 12)
	token := signIn(t, server)
	target := listingURL(server, "inbox/messages", time.Now().AddDate(0, 0, -30))

	for top, want := range map[string]int{"": 10, "&$top=3": 3, "&$top=20": 12} {
		if got := len(openPage(t, token, target+top).Entries); got != want {
			t.Errorf("page for %q = %d mails, want %d", top, got, want)
		}
	}
}

func TestTheServerFiltersAListByTimesFinerThanTheOnesItNames(t *testing.T) {
	t.Parallel()

	server := serverWithMails(t, 0)
	wholeSecond := time.Date(2026, time.December, 30, 9, 0, 0, 0, time.UTC)
	for _, offset := range []time.Duration{0, 500 * time.Millisecond, 999 * time.Millisecond, time.Second} {
		server.Deliver(mailboxAddress, microsofttest.Mail{Subject: offset.String(), ReceivedAt: wholeSecond.Add(offset)})
	}

	page := openPage(t, signIn(t, server), filteredURL(server, "inbox/messages",
		"receivedDateTime ge 2026-12-30T09:00:00.5Z and receivedDateTime lt 2026-12-30T09:00:01Z"))

	if got := page.subjects(); !slices.Equal(got, []string{"999ms", "500ms"}) {
		t.Errorf("page = %q, want the two mails of the second half of that second", got)
	}
	for _, entry := range page.Entries {
		if !entry.ReceivedAt.Equal(wholeSecond) {
			t.Errorf("%s was received at %v, want the whole second %v", entry.Subject, entry.ReceivedAt, wholeSecond)
		}
	}
}

func TestTheServerListsMailInTheOrderItCameWhenNobodyAsksForAnother(t *testing.T) {
	t.Parallel()

	server := serverWithMails(t, 2)
	server.Deliver(mailboxAddress, microsofttest.Mail{Subject: "Late", ReceivedAt: time.Now().AddDate(0, 0, -5)})

	page := openPage(t, signIn(t, server), server.GraphURL+
		"/users/info@example.com/mailFolders/inbox/messages?$top=3&$select=subject")

	if got := page.subjects(); !slices.Equal(got, []string{"2 days ago", "1 days ago", "Late"}) {
		t.Errorf("page = %q, want the order the mails came in", got)
	}
}

func TestAFirstRoundEndsAtFiveThousandMailsAndTheListDoesNot(t *testing.T) {
	t.Parallel()

	server := serverWithMails(t, 0)
	for range 5001 {
		server.Deliver(mailboxAddress, microsofttest.Mail{Subject: "Opening hours"})
	}
	token := signIn(t, server)
	countMails := func(target string) int {
		total := 0
		for target != "" {
			request := graphRequest(t, http.MethodGet, token, target)
			request.Header.Set("Prefer", `IdType="ImmutableId", odata.maxpagesize=1000`)
			var page listedPage
			if err := json.Unmarshal([]byte(send(t, request).body), &page); err != nil {
				t.Fatalf("reading a page: %v", err)
			}
			total += len(page.Entries)
			target = page.NextLink
		}
		return total
	}

	since := time.Now().AddDate(0, 0, -30)
	if got := countMails(listingURL(server, "inbox/messages/delta", since)); got != 5000 {
		t.Errorf("first round = %d mails, want 5000", got)
	}
	if got := countMails(listingURL(server, "inbox/messages", since) + "&$top=1000"); got != 5001 {
		t.Errorf("list = %d mails, want 5001", got)
	}
}

func TestTheServerRejectsAFilterMicrosoftDoesNotTake(t *testing.T) {
	t.Parallel()

	server := serverWithMails(t, 1)
	token := signIn(t, server)

	for _, tc := range []struct {
		path   string
		filter string
		code   string
	}{
		{"inbox/messages/delta", "subject eq 'Opening hours'", "ErrorInvalidUrlQuery"},
		{
			"inbox/messages/delta", "receivedDateTime ge 2026-12-30T09:00:00Z and receivedDateTime lt 2026-12-30T09:00:01Z",
			"ErrorInvalidUrlQuery",
		},
		{"inbox/messages", "subject eq 'Opening hours'", "ErrorInvalidUrlQueryFilter"},
		{"inbox/messages", "receivedDateTime ge yesterday", "ErrorInvalidUrlQueryFilter"},
		{
			"inbox/messages", "receivedDateTime ge 2026-12-30T09:00:00Z and receivedDateTime lt tomorrow",
			"ErrorInvalidUrlQueryFilter",
		},
	} {
		got := send(t, graphRequest(t, http.MethodGet, token, filteredURL(server, tc.path, tc.filter)))

		if got.status != http.StatusBadRequest || !strings.Contains(got.body, `"code":"`+tc.code+`"`) {
			t.Errorf("%s with %q = %d %s, want 400 %s", tc.path, tc.filter, got.status, got.body, tc.code)
		}
	}
}

func TestTheServerFailsTheTestOnAFolderNoReaderOpens(t *testing.T) {
	t.Parallel()

	for _, path := range []string{"archive/messages/delta", "archive/messages"} {
		recorder := &failureRecorder{TB: t}
		server := microsofttest.NewServer(recorder)
		server.AddMailbox(mailboxAddress)

		got := send(t, graphRequest(t, http.MethodGet, signIn(t, server),
			server.GraphURL+"/users/info@example.com/mailFolders/"+path))

		if got.status != http.StatusNotFound || len(recorder.failures()) != 1 {
			t.Errorf("%s = %d with the failures %q, want 404 and one failure", path, got.status, recorder.failures())
		}
	}
}
