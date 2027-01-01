// SPDX-License-Identifier: Elastic-2.0

package microsoft_test

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/gopherium/alphone/plugins/email/microsoft"
	"github.com/gopherium/alphone/plugins/email/microsoft/microsofttest"
	"github.com/gopherium/alphone/plugins/email/provider"
)

var _ provider.Provider = (*microsoft.Mailbox)(nil)

// monthAgo returns the time a listing of 30 days starts at.
func monthAgo() time.Time {
	return time.Now().AddDate(0, 0, -30)
}

// listPage returns the page at cursor.
func listPage(t *testing.T, mailbox *microsoft.Mailbox, cursor string) provider.Page {
	t.Helper()
	page, err := mailbox.List(t.Context(), cursor, monthAgo())
	if err != nil {
		t.Fatalf("List(%s) = %v", cursor, err)
	}
	return page
}

// listRound returns every mail from cursor to the end of the round and the cursor behind it.
func listRound(t *testing.T, mailbox *microsoft.Mailbox, cursor string) ([]provider.Message, string) {
	t.Helper()
	var messages []provider.Message
	for {
		page := listPage(t, mailbox, cursor)
		messages, cursor = append(messages, page.Messages...), page.Cursor
		if !page.HasMore {
			return messages, cursor
		}
	}
}

// idsOf returns the id of each mail.
func idsOf(messages []provider.Message) []string {
	ids := make([]string, 0, len(messages))
	for _, message := range messages {
		ids = append(ids, message.ID)
	}
	return ids
}

// deliverDaysAgo puts a mail of an age in days into the inbox and returns its id.
func deliverDaysAgo(server *microsofttest.Server, days int) string {
	return server.Deliver(mailboxAddress, microsofttest.Mail{
		From: "maria.perez@example.com", To: []string{mailboxAddress}, Subject: fmt.Sprintf("%d days ago", days),
		ReceivedAt: time.Now().AddDate(0, 0, -days),
	})
}

func TestListReadsTheInboxThenTheSentMailThenEndsTheRound(t *testing.T) {
	t.Parallel()

	server, mailbox := newServer(t)
	deliverDaysAgo(server, 31)
	thirdID, secondID, firstID := deliverDaysAgo(server, 3), deliverDaysAgo(server, 2), deliverDaysAgo(server, 1)
	sentID := server.Send(mailboxAddress, microsofttest.Mail{
		From: mailboxAddress, To: []string{"maria.perez@example.com"},
	})

	cursor := ""
	for i, want := range []struct {
		ids     []string
		hasMore bool
	}{{[]string{firstID, secondID}, true}, {[]string{thirdID}, true}, {[]string{sentID}, false}} {
		page := listPage(t, mailbox, cursor)
		if got := idsOf(page.Messages); !slices.Equal(got, want.ids) || page.HasMore != want.hasMore {
			t.Errorf("page %d = %q, more %v, want %q, more %v", i+1, got, page.HasMore, want.ids, want.hasMore)
		}
		cursor = page.Cursor
	}
}

func TestListGoesOnPastAnEmptyPage(t *testing.T) {
	t.Parallel()

	mailbox := stubMailbox(t, func(w http.ResponseWriter, r *http.Request) {
		base := "http://" + r.Host + "/v1.0"
		switch {
		case r.URL.Path == "/v1.0/second":
			_, _ = fmt.Fprintf(w, `{"value":[{"id":"one"}],"@odata.deltaLink":"%s/third"}`, base)
		case strings.Contains(r.URL.Path, "/inbox/"):
			answerPage(w, "nextLink", base+"/second")
		default:
			answerPage(w, "deltaLink", base+"/fourth")
		}
	})

	firstPage := listPage(t, mailbox, "")
	if len(firstPage.Messages) != 0 || !firstPage.HasMore {
		t.Fatalf("first page = %+v, want it empty and the round to go on", firstPage)
	}
	if messages, _ := listRound(t, mailbox, firstPage.Cursor); !slices.Equal(idsOf(messages), []string{"one"}) {
		t.Errorf("round = %+v, want the mail behind the empty page", messages)
	}
}

func TestListStartsTheNextRoundFromTheLinksOfTheLast(t *testing.T) {
	t.Parallel()

	server, mailbox := newServer(t)
	deliverDaysAgo(server, 1)
	_, cursor := listRound(t, mailbox, "")
	receivedID := deliverDaysAgo(server, 0)
	sentID := server.Send(mailboxAddress, microsofttest.Mail{Subject: "Your quote"})

	messages, cursor := listRound(t, mailbox, cursor)
	if got := idsOf(messages); !slices.Equal(got, []string{receivedID, sentID}) {
		t.Errorf("next round = %q, want the two mails that came since, %q and %q", got, receivedID, sentID)
	}

	calls := server.Calls()
	if messages, _ := listRound(t, mailbox, cursor); len(messages) != 0 {
		t.Errorf("quiet round = %+v, want no mail", messages)
	}
	if got := server.Calls() - calls; got != 2 {
		t.Errorf("calls of a quiet round = %d, want one for each folder", got)
	}
}

func TestListLeavesOutDraftsAndRemovedEntries(t *testing.T) {
	t.Parallel()

	server, mailbox := newServer(t)
	id := deliverDaysAgo(server, 2)
	server.AddDraft(mailboxAddress, microsofttest.Mail{Subject: "Not finished"})
	messages, cursor := listRound(t, mailbox, "")
	if got := idsOf(messages); !slices.Equal(got, []string{id}) {
		t.Errorf("first round = %q, want the mail alone", got)
	}

	server.MoveOutAndBack(id)

	messages, _ = listRound(t, mailbox, cursor)
	if got := idsOf(messages); !slices.Equal(got, []string{id}) {
		t.Errorf("round after a move = %q, want the mail once", got)
	}
}

func TestListMarksTheCopiesOfTheSentMail(t *testing.T) {
	t.Parallel()

	server, mailbox := newServer(t)
	receivedID := deliverDaysAgo(server, 1)
	sentID := server.Send(mailboxAddress, microsofttest.Mail{Subject: "Your quote"})

	messages, _ := listRound(t, mailbox, "")

	for _, message := range messages {
		if message.SentCopy != (message.ID == sentID) {
			t.Errorf("SentCopy of %s = %v, want it for %s and not for %s",
				message.ID, message.SentCopy, sentID, receivedID)
		}
	}
	if len(messages) != 2 {
		t.Errorf("round = %+v, want both mails", messages)
	}
}

func TestListAnswersEveryAddressOfTheFiveFields(t *testing.T) {
	t.Parallel()

	const person = `{"emailAddress":{"name":"A name","address":"%s"}}`
	entry := `{"value":[{"@odata.type":"#microsoft.graph.message","@odata.etag":"W/\"CQAAABYAAAAN\"",` +
		`"id":"AAkALgAAAAAAHYQDEapmEc2byACqAC-EWg0A","receivedDateTime":"2026-12-30T00:20:57Z",` +
		`"conversationId":"AAQkAGY0NDhi=","isDraft":false,` +
		`"from":` + fmt.Sprintf(person, "Maria.Perez@Example.com") + `,` +
		`"toRecipients":[` + fmt.Sprintf(person, "info@example.com") + `,` + fmt.Sprintf(person, "sales@example.com") + `],` +
		`"ccRecipients":[` + fmt.Sprintf(person, "/O=EXCHANGELABS/OU=EXAMPLE") + `],` +
		`"bccRecipients":[{"emailAddress":{"name":"A group"}}],` +
		`"replyTo":[` + fmt.Sprintf(person, "answers@example.com") + `]}],` +
		`"@odata.deltaLink":"http://%s/v1.0/next"}`
	mailbox := stubMailbox(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = fmt.Fprintf(w, entry, r.Host)
	})

	page := listPage(t, mailbox, "")

	want := []provider.Message{{
		ID: "AAkALgAAAAAAHYQDEapmEc2byACqAC-EWg0A", ThreadID: "AAQkAGY0NDhi=",
		ReceivedAt: time.Date(2026, time.December, 30, 0, 20, 57, 0, time.UTC),
		Addresses: []string{
			"Maria.Perez@Example.com", "answers@example.com", "info@example.com", "sales@example.com",
			"/O=EXCHANGELABS/OU=EXAMPLE", "",
		},
	}}
	if !reflect.DeepEqual(page.Messages, want) {
		t.Errorf("page = %+v, want %+v", page.Messages, want)
	}
}

func TestListAsksForTheFieldsTheWindowAndTheNewestMailFirst(t *testing.T) {
	t.Parallel()

	requestURIs := make(chan string, 1)
	mailbox := stubMailbox(t, func(w http.ResponseWriter, r *http.Request) {
		requestURIs <- r.RequestURI
		answerPage(w, "nextLink", "http://"+r.Host+"/v1.0/next")
	})
	since := time.Date(2026, time.November, 30, 21, 2, 41, 0, time.FixedZone("CET", 3600))

	if _, err := mailbox.List(t.Context(), "", since); err != nil {
		t.Fatalf("List() = %v", err)
	}

	const want = "/v1.0/users/info@example.com/mailFolders/inbox/messages/delta?$select=receivedDateTime,isDraft," +
		"conversationId,from,replyTo,toRecipients,ccRecipients,bccRecipients" +
		"&$filter=receivedDateTime+ge+2026-11-30T20%3A02%3A41Z&$orderby=receivedDateTime+desc"
	if got := <-requestURIs; got != want {
		t.Errorf("request URI = %q, want %q", got, want)
	}
}

func TestListFollowsALinkAsItCame(t *testing.T) {
	t.Parallel()

	const link = "/v1.0/users/info@example.com/mailFolders('inbox')/messages/delta?$skiptoken=a_B-c%2b%24&%24top=2"
	requestURIs := make(chan string, 2)
	mailbox := stubMailbox(t, func(w http.ResponseWriter, r *http.Request) {
		requestURIs <- r.RequestURI
		answerPage(w, "nextLink", "http://"+r.Host+link)
	})

	listPage(t, mailbox, listPage(t, mailbox, "").Cursor)

	<-requestURIs
	if got := <-requestURIs; got != link {
		t.Errorf("request URI = %q, want %q", got, link)
	}
}

// fiveThousandChanges is the answer to a round of changes at Microsoft's limit, GRAPH in place of the server.
var fiveThousandChanges = `{"value":[` + strings.Repeat(`{"id":"one"},`, 4999) + `{"id":"one"}],` +
	`"@odata.deltaLink":"GRAPH/changes"}`

func TestListPagesTheListAfterFiveThousandChangesByTime(t *testing.T) {
	t.Parallel()

	answers := []string{
		fiveThousandChanges,
		`{"value":[{"receivedDateTime":"2026-12-30T09:00:05Z"},{"receivedDateTime":"2026-12-30T09:00:03Z"}],` +
			`"@odata.nextLink":"GRAPH/after-two-seconds"}`,
		`{"value":[{"receivedDateTime":"2026-12-30T09:00:03.7Z"},{"receivedDateTime":"2026-12-30T09:00:03.2Z"}],` +
			`"@odata.nextLink":"GRAPH/after-one-second"}`,
		`{"value":[{"receivedDateTime":"2026-12-30T09:00:03.7Z"},{"receivedDateTime":"2026-12-30T09:00:03.2Z"},` +
			`{"receivedDateTime":"2026-12-30T09:00:03.1Z"},{"receivedDateTime":"2026-12-30T09:00:02Z"}],` +
			`"@odata.nextLink":"GRAPH/after-four-mails"}`,
		`{"value":[],"@odata.nextLink":"GRAPH/after-no-mail"}`,
		`{"value":[{"receivedDateTime":"2026-12-30T09:00:02Z"},{"receivedDateTime":"2026-12-30T09:00:01Z"}]}`,
		fiveThousandChanges,
		`{"value":[{"receivedDateTime":"2026-12-30T09:00:08Z"},{"receivedDateTime":"2026-12-30T09:00:06Z"}],` +
			`"@odata.nextLink":"GRAPH/after-two-seconds"}`,
		`{"value":[{"receivedDateTime":"2026-12-30T09:00:04Z"}]}`,
	}
	requestURIs := make(chan string, len(answers))
	mailbox := stubMailbox(t, func(w http.ResponseWriter, r *http.Request) {
		answer := answers[len(requestURIs)]
		requestURIs <- r.RequestURI
		_, _ = io.WriteString(w, strings.ReplaceAll(answer, "GRAPH", "http://"+r.Host+"/v1.0"))
	})

	since := time.Date(2026, time.November, 30, 20, 2, 41, 0, time.UTC)

	cursor, mailCount := "", 0
	for hasMore := true; hasMore; {
		page, err := mailbox.List(t.Context(), cursor, since)
		if err != nil {
			t.Fatalf("List(%s) = %v", cursor, err)
		}
		cursor, hasMore, mailCount = page.Cursor, page.HasMore, mailCount+len(page.Messages)
	}
	close(requestURIs)

	if mailCount != 10013 {
		t.Errorf("mails listed = %d, want the 5,000 changes of each folder and the 13 of both lists", mailCount)
	}
	const inboxURI, sentMailURI = "/v1.0/users/info@example.com/mailFolders/inbox/messages",
		"/v1.0/users/info@example.com/mailFolders/sentitems/messages"
	const query = "?$select=receivedDateTime,isDraft,conversationId,from,replyTo,toRecipients,ccRecipients,bccRecipients" +
		"&$filter=receivedDateTime+ge+2026-11-30T20%3A02%3A41Z"
	const orderBy = "&$orderby=receivedDateTime+desc"
	for i, want := range []string{
		inboxURI + "/delta" + query + orderBy,
		inboxURI + query + orderBy + "&$top=2",
		inboxURI + query + "+and+receivedDateTime+lt+2026-12-30T09%3A00%3A04Z" + orderBy + "&$top=2",
		inboxURI + query + "+and+receivedDateTime+lt+2026-12-30T09%3A00%3A04Z" + orderBy + "&$top=4",
		inboxURI + query + "+and+receivedDateTime+lt+2026-12-30T09%3A00%3A03Z" + orderBy + "&$top=2",
		"/v1.0/after-no-mail",
		sentMailURI + "/delta" + query + orderBy,
		sentMailURI + query + orderBy + "&$top=2",
		sentMailURI + query + "+and+receivedDateTime+lt+2026-12-30T09%3A00%3A07Z" + orderBy + "&$top=2",
	} {
		if got := <-requestURIs; got != want {
			t.Errorf("request URI %d = %q, want %q", i+1, got, want)
		}
	}
}

func TestListAsksForALargerPageOfASecondThatFillsOneUpToTheLargest(t *testing.T) {
	t.Parallel()

	wantSizes := []string{"", "2", "4", "8", "16", "32", "64", "128", "256", "512", "1000", "", ""}
	pageSizes := make(chan string, len(wantSizes))
	mailbox := stubMailbox(t, func(w http.ResponseWriter, r *http.Request) {
		answer := `{"value":[{"receivedDateTime":"2026-12-30T09:00:03.7Z"},{"receivedDateTime":"2026-12-30T09:00:03.2Z"}],` +
			`"@odata.nextLink":"GRAPH/next"}`
		if len(pageSizes) == 0 {
			answer = fiveThousandChanges
		}
		pageSizes <- r.URL.Query().Get("$top")
		_, _ = io.WriteString(w, strings.ReplaceAll(answer, "GRAPH", "http://"+r.Host+"/v1.0"))
	})

	cursor := ""
	for range wantSizes {
		cursor = listPage(t, mailbox, cursor).Cursor
	}

	for i, want := range wantSizes {
		if got := <-pageSizes; got != want {
			t.Errorf("page %d asks for %q mails, want %q", i+1, got, want)
		}
	}
}

func TestListReadsEveryMailOfALargeFolderThatMailLeavesMeanwhile(t *testing.T) {
	t.Parallel()

	for name, test := range map[string]struct{ mailsPerSecond, pageSize int }{
		"seconds that fit on one page":     {3, 1000},
		"seconds with more than one page":  {600, 500},
		"seconds of just one page of mail": {500, 500},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			const mailCount = 6200
			server, _ := newServer(t)
			newestAt := time.Now().Truncate(time.Second)
			for i := range mailCount {
				server.Deliver(mailboxAddress, microsofttest.Mail{
					ReceivedAt: newestAt.Add(-time.Duration(i/test.mailsPerSecond) * time.Second),
				})
			}
			cfg := testConfig(t, server.GraphURL, server.LoginURL)
			cfg.PageSize = test.pageSize
			mailboxes := []*microsoft.Mailbox{
				newClient(t, cfg).Mailbox(mailboxAddress, credentialsOf(server)),
				newClient(t, cfg).Mailbox(mailboxAddress, credentialsOf(server)),
			}

			ids, cursor, hasMore := map[string]bool{}, "", true
			for pages := 0; hasMore; pages++ {
				page := listPage(t, mailboxes[pages%2], cursor)
				for _, message := range page.Messages {
					ids[message.ID] = true
				}
				if len(page.Messages) > 0 {
					server.Delete(page.Messages[0].ID)
				}
				cursor, hasMore = page.Cursor, page.HasMore
			}
			if len(ids) != mailCount {
				t.Errorf("mails listed = %d, want all %d", len(ids), mailCount)
			}

			calls := server.Calls()
			listRound(t, mailboxes[0], cursor)
			if got := server.Calls() - calls; got != 2 {
				t.Errorf("calls of the round after it = %d, want one for each folder and no list", got)
			}
		})
	}
}

func TestListReportsAnExpiredCursorForEvery400And404And410OnAStoredLink(t *testing.T) {
	t.Parallel()

	for name, tc := range map[string]struct {
		status int
		code   string
	}{
		"a spoiled token":             {http.StatusBadRequest, "BadRequest"},
		"a mailbox that is not there": {http.StatusNotFound, "ErrorInvalidUser"},
		"a mail that is not there":    {http.StatusNotFound, "ErrorItemNotFound"},
		"a state Exchange dropped":    {http.StatusGone, "SyncStateNotFound"},
		"a 410 with no code":          {http.StatusGone, ""},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			server, mailbox := newServer(t)
			_, cursor := listRound(t, mailbox, "")
			server.Reject(mailboxAddress, tc.status, tc.code)

			_, err := mailbox.List(t.Context(), cursor, monthAgo())

			if !errors.Is(err, provider.ErrCursorExpired) {
				t.Errorf("List() = %v, want %v", err, provider.ErrCursorExpired)
			}
		})
	}
}

func TestListReportsAnyOtherAnswerOnAStoredLinkAsItsOwnFault(t *testing.T) {
	t.Parallel()

	for status, want := range map[int]error{
		http.StatusForbidden:           provider.ErrAccessDenied,
		http.StatusTooManyRequests:     provider.ThrottledError{},
		http.StatusInternalServerError: provider.ErrUnavailable,
	} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			t.Parallel()

			server, mailbox := newServer(t)
			_, cursor := listRound(t, mailbox, "")
			server.Reject(mailboxAddress, status, "SomeCode")

			if _, err := mailbox.List(t.Context(), cursor, monthAgo()); !errors.Is(err, want) {
				t.Errorf("List() = %v, want %v", err, want)
			}
		})
	}
}

func TestListReportsARejectedAppOnAStoredLinkAsTheCredentials(t *testing.T) {
	t.Parallel()

	server, mailbox := newServer(t)
	_, cursor := listRound(t, mailbox, "")
	credentials := credentialsOf(server)
	credentials.ClientID = "another-app"
	client := newClient(t, testConfig(t, server.GraphURL, server.LoginURL))

	_, err := client.Mailbox(mailboxAddress, credentials).List(t.Context(), cursor, monthAgo())

	if answer, _ := errors.AsType[microsoft.Error](err); !errors.Is(err, provider.ErrInvalidCredentials) ||
		answer.Status != http.StatusBadRequest {
		t.Errorf("List() = %v, want %v with the status 400", err, provider.ErrInvalidCredentials)
	}
}

func TestListReportsTheSameAnswersOfAnEmptyCursorAsTheirOwnFault(t *testing.T) {
	t.Parallel()

	for name, tc := range map[string]struct {
		status int
		code   string
		want   error
	}{
		"a bad request":               {http.StatusBadRequest, "BadRequest", provider.ErrUnavailable},
		"a mailbox that is not there": {http.StatusNotFound, "ErrorInvalidUser", provider.ErrMailboxNotFound},
		"a user that is not there":    {http.StatusNotFound, "ResourceNotFound", provider.ErrMailboxNotFound},
		"an address of nobody":        {http.StatusNotFound, "ErrorNonExistentMailbox", provider.ErrMailboxNotFound},
		"a state Exchange dropped":    {http.StatusGone, "SyncStateNotFound", provider.ErrUnavailable},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			server, mailbox := newServer(t)
			sentMailCursor := listPage(t, mailbox, "").Cursor
			server.Reject(mailboxAddress, tc.status, tc.code)

			for folder, cursor := range map[string]string{"the inbox": "", "the sent mail": sentMailCursor} {
				_, err := mailbox.List(t.Context(), cursor, monthAgo())

				if !errors.Is(err, tc.want) || errors.Is(err, provider.ErrCursorExpired) {
					t.Errorf("List() of the first page of %s = %v, want %v", folder, err, tc.want)
				}
			}
			if err := mailbox.CheckAccess(t.Context()); !errors.Is(err, tc.want) {
				t.Errorf("CheckAccess() = %v, want %v", err, tc.want)
			}
		})
	}
}

func TestListReportsAStoredLinkToAnotherHostAsExpired(t *testing.T) {
	t.Parallel()

	server, mailbox := newServer(t)
	_, cursor := listRound(t, mailbox, "")
	for name, graphURL := range map[string]string{
		"another host":   strings.Replace(server.GraphURL, "127.0.0.1", "localhost", 1),
		"another scheme": strings.Replace(server.GraphURL, "http://", "https://", 1),
	} {
		client := newClient(t, testConfig(t, graphURL, server.LoginURL))
		otherMailbox := client.Mailbox(mailboxAddress, credentialsOf(server))
		calls := server.Calls()

		_, err := otherMailbox.List(t.Context(), cursor, monthAgo())

		if !errors.Is(err, provider.ErrCursorExpired) || server.Calls() != calls {
			t.Errorf("List() with %s = %v after %d calls, want %v and no call",
				name, err, server.Calls()-calls, provider.ErrCursorExpired)
		}
	}
	if _, err := mailbox.List(t.Context(), "history-4711", monthAgo()); !errors.Is(err, provider.ErrCursorExpired) {
		t.Errorf("List() of a text of another reader = %v, want %v", err, provider.ErrCursorExpired)
	}
}

func TestListRejectsAnAnswerThatNamesALinkToAnotherHost(t *testing.T) {
	t.Parallel()

	for name, link := range map[string]string{
		"a next page elsewhere":      "https://graph.example.com/v1.0/next",
		"a link that does not parse": "http://graph.example.com/%zz",
		"a link with no host":        "/v1.0/next",
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			mailbox := stubMailbox(t, func(w http.ResponseWriter, _ *http.Request) { answerPage(w, "nextLink", link) })

			page, err := mailbox.List(t.Context(), "", monthAgo())

			if !errors.Is(err, provider.ErrUnexpectedLink) || page.Cursor != "" {
				t.Errorf("List() = %+v, %v, want %v", page, err, provider.ErrUnexpectedLink)
			}
			if strings.Contains(err.Error(), "graph.example.com") {
				t.Errorf("Error() = %q, want no link in it", err)
			}
		})
	}
}

func TestListKeepsTheCursorWhenTheAnswerIsCutShort(t *testing.T) {
	t.Parallel()

	for name, answer := range map[string]http.HandlerFunc{
		"JSON that ends early": func(w http.ResponseWriter, _ *http.Request) {
			_, _ = io.WriteString(w, `{"value":[{"id":"one","isDraft":fal`)
		},
		"a connection that breaks": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Length", "1000")
			_, _ = io.WriteString(w, `{"value":[{"id":"one"}`)
		},
		"a page with no link": func(w http.ResponseWriter, _ *http.Request) {
			_, _ = io.WriteString(w, `{"value":[{"id":"one"}]}`)
		},
		"no JSON": func(w http.ResponseWriter, _ *http.Request) {
			_, _ = io.WriteString(w, `<html>info@example.com</html>`)
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			page, err := stubMailbox(t, answer).List(t.Context(), "", monthAgo())

			if !errors.Is(err, provider.ErrUnavailable) || !reflect.DeepEqual(page, provider.Page{}) {
				t.Errorf("List() = %+v, %v, want no page and %v", page, err, provider.ErrUnavailable)
			}
		})
	}
}

func TestFetchStreamsTheRawMail(t *testing.T) {
	t.Parallel()

	firstPartRead := make(chan struct{})
	mailbox := stubMailbox(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "Subject: Opening hours\r\n")
		_ = http.NewResponseController(w).Flush()
		select {
		case <-firstPartRead:
		case <-r.Context().Done():
		}
		_, _ = io.WriteString(w, "\r\nHello\r\n")
	})

	raw, err := mailbox.Fetch(t.Context(), "some-id")
	if err != nil {
		t.Fatalf("Fetch() = %v", err)
	}
	firstPart := make([]byte, len("Subject: Opening hours\r\n"))
	if _, err := io.ReadFull(raw, firstPart); err != nil {
		t.Fatalf("reading the first part: %v", err)
	}
	close(firstPartRead)
	secondPart, err := readBody(t, raw)

	if err != nil || string(firstPart)+secondPart != "Subject: Opening hours\r\n\r\nHello\r\n" {
		t.Errorf("raw mail = %q, %v, want both parts", string(firstPart)+secondPart, err)
	}
}

func TestFetchEscapesTheIDAndKeepsItsCase(t *testing.T) {
	t.Parallel()

	mailbox := stubMailbox(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, r.RequestURI)
	})

	raw, err := mailbox.Fetch(t.Context(), "AAk/aAk?b#c%d-_=")
	if err != nil {
		t.Fatalf("Fetch() = %v", err)
	}

	const want = "/v1.0/users/info@example.com/messages/AAk%2FaAk%3Fb%23c%25d-_=/$value"
	if got, err := readBody(t, raw); err != nil || got != want {
		t.Errorf("request URI = %q, %v, want %q", got, err, want)
	}
}

func TestFetchTellsAMailThatIsGoneFromAMailboxThatIsGone(t *testing.T) {
	t.Parallel()

	for code, want := range map[string]error{
		"ErrorItemNotFound":             provider.ErrMessageNotFound,
		"ErrorInvalidUser":              provider.ErrMailboxNotFound,
		"MailboxNotEnabledForRESTAPI":   provider.ErrMailboxNotFound,
		"MailboxNotSupportedForRESTAPI": provider.ErrMailboxNotFound,
		"ResourceNotFound":              nil,
	} {
		t.Run(code, func(t *testing.T) {
			t.Parallel()

			server, mailbox := newServer(t)
			server.Reject(mailboxAddress, http.StatusNotFound, code)

			_, err := mailbox.Fetch(t.Context(), "some-id")

			if answer, ok := errors.AsType[microsoft.Error](err); !ok || answer.Err != want || answer.Code != code {
				t.Errorf("Fetch() = %v, want %v", err, want)
			}
		})
	}
}

func TestFetchTellsAFaultOfOneMailFromAFaultOfEveryMail(t *testing.T) {
	t.Parallel()

	for status, want := range map[int]error{
		http.StatusBadRequest:          nil,
		http.StatusInternalServerError: nil,
		http.StatusBadGateway:          nil,
		http.StatusGatewayTimeout:      nil,
		http.StatusServiceUnavailable:  provider.ErrUnavailable,
		http.StatusForbidden:           provider.ErrAccessDenied,
		http.StatusTooManyRequests:     provider.ThrottledError{},
	} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			t.Parallel()

			server, mailbox := newServer(t)
			server.Reject(mailboxAddress, status, "SomeCode")

			_, err := mailbox.Fetch(t.Context(), "some-id")

			if answer, ok := errors.AsType[microsoft.Error](err); !ok || answer.Err != want {
				t.Errorf("Fetch() = %v, want %v", err, want)
			}
		})
	}
}

func TestFetchReportsARawMailThatBreaksOffAsAFaultOfTheMail(t *testing.T) {
	t.Parallel()

	mailbox := stubMailbox(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Length", "1000")
		_, _ = io.WriteString(w, "Subject: Opening hours\r\n")
	})

	raw, err := mailbox.Fetch(t.Context(), "some-id")
	if err != nil {
		t.Fatalf("Fetch() = %v", err)
	}
	_, err = readBody(t, raw)

	if err == nil || errors.Is(err, provider.ErrUnavailable) ||
		err.Error() != "microsoft: download a mail: the answer broke off" {
		t.Errorf("reading the mail = %v, want an error of the mail alone", err)
	}
}

func TestCheckAccessReadsBothFolders(t *testing.T) {
	t.Parallel()

	requestURIs := make(chan string, 2)
	mailbox := stubMailbox(t, func(w http.ResponseWriter, r *http.Request) {
		requestURIs <- r.RequestURI
		if strings.Contains(r.URL.Path, "sentitems") {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		_, _ = io.WriteString(w, `{"value":[]}`)
	})

	err := mailbox.CheckAccess(t.Context())

	const folders = "/v1.0/users/info@example.com/mailFolders/"
	for _, want := range []string{
		folders + "inbox/messages?$top=1&$select=id", folders + "sentitems/messages?$top=1&$select=id",
	} {
		if got := <-requestURIs; got != want {
			t.Errorf("request URI = %q, want %q", got, want)
		}
	}
	if !errors.Is(err, provider.ErrAccessDenied) {
		t.Errorf("CheckAccess() = %v, want the answer for the sent mail, %v", err, provider.ErrAccessDenied)
	}
}
