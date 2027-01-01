// SPDX-License-Identifier: Elastic-2.0

package microsoft

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/gopherium/alphone/plugins/email/provider"
)

// changesLimit is the most mails Microsoft promises in one round of the changes of a folder since a date.
const changesLimit = 5000

// folderOps are what a read of each folder is for, in the text of its errors.
var folderOps = map[string]string{inbox: "read the inbox", sentItems: "read the sent mail"}

// Mailbox reads one mailbox of Microsoft 365 as a provider.Provider and keeps nothing between two calls.
type Mailbox struct {
	// client sends every call.
	client *Client
	// address is the email address of the mailbox.
	address string
	// credentials sign every call in.
	credentials Credentials
}

// rawMail is the body of a download, whose read errors name no address.
type rawMail struct {
	io.ReadCloser
	// ctx bounds the download.
	ctx context.Context
	// cancel ends ctx.
	cancel context.CancelFunc
	// op is what the download is for, in the text of its errors.
	op string
}

// Read reads the mail.
func (r *rawMail) Read(p []byte) (int, error) {
	n, err := r.ReadCloser.Read(p)
	if err != nil && err != io.EOF {
		err = callError(r.ctx, r.op, errTruncated)
	}
	return n, err
}

// Close ends the download.
func (r *rawMail) Close() error {
	defer r.cancel()
	return r.ReadCloser.Close()
}

// CheckAccess reads the inbox and the sent mail once, an error naming why the mailbox cannot be read.
func (m *Mailbox) CheckAccess(ctx context.Context) error {
	for _, folder := range []string{inbox, sentItems} {
		call := listingCall(folder, m.folderURL(folder, "", "$top=1&$select=id"))
		if _, err := m.readListing(ctx, call); err != nil {
			return err
		}
	}
	return nil
}

// List returns the page of mail at cursor, the first page for an empty one, received since the given time.
func (m *Mailbox) List(ctx context.Context, cursor string, since time.Time) (provider.Page, error) {
	currentCursor, err := readCursor(cursor)
	if err != nil {
		return provider.Page{}, err
	}
	call, err := m.pageCall(currentCursor, since)
	if err != nil {
		return provider.Page{}, err
	}
	page, err := m.readListing(ctx, call)
	if err != nil {
		return provider.Page{}, err
	}
	nextCursor, hasMore, err := m.cursorAfter(currentCursor, page, since)
	if err != nil {
		return provider.Page{}, err
	}
	return provider.Page{
		Messages: page.messages(currentCursor.Folder), Cursor: nextCursor.text(), HasMore: hasMore,
	}, nil
}

// Fetch opens the raw mail id names, ErrMessageNotFound once the mailbox holds it no more.
func (m *Mailbox) Fetch(ctx context.Context, id string) (io.ReadCloser, error) {
	const op = "download a mail"
	ctx, cancel := context.WithTimeout(ctx, m.client.cfg.DownloadTimeout)
	response, err := m.client.open(ctx, m.credentials, call{
		op: op, url: m.resourceURL("messages", url.PathEscape(id), "$value"),
		timeoutErr: context.DeadlineExceeded, faultOf: downloadFault,
	})
	if err != nil {
		cancel()
		return nil, err
	}
	return &rawMail{ReadCloser: response.Body, ctx: ctx, cancel: cancel, op: op}, nil
}

// resourceURL returns the address of a part of the mailbox, each element of its path escaped already.
func (m *Mailbox) resourceURL(elements ...string) *url.URL {
	return m.client.cfg.GraphURL.JoinPath("users", url.PathEscape(m.address)).JoinPath(elements...)
}

// folderURL returns the address of the mails of folder, or of one function of theirs, with a query.
func (m *Mailbox) folderURL(folder, function, query string) *url.URL {
	folderURL := m.resourceURL("mailFolders", folder, "messages", function)
	folderURL.RawQuery = query
	return folderURL
}

// receivedSinceFilter returns the filter of the mail received at since or later.
func receivedSinceFilter(since time.Time) string {
	return "receivedDateTime ge " + since.UTC().Format(time.RFC3339)
}

// listingQuery returns the query of a listing of the mail filter takes, newest first.
func listingQuery(filter string) string {
	return "$select=" + listedFields + "&$filter=" + url.QueryEscape(filter) +
		"&$orderby=" + url.QueryEscape("receivedDateTime desc")
}

// listingCall returns the call that reads a page of folder at pageURL.
func listingCall(folder string, pageURL *url.URL) call {
	return call{op: folderOps[folder], url: pageURL, timeoutErr: errTimeout, faultOf: listingFault}
}

// pageCall returns the call that reads the page at currentCursor.
func (m *Mailbox) pageCall(currentCursor cursor, since time.Time) (call, error) {
	folder := currentCursor.Folder
	link := cmp.Or(currentCursor.ListLink, currentCursor.Links[folder])
	if link == "" {
		return listingCall(folder, m.folderURL(folder, "delta", listingQuery(receivedSinceFilter(since)))), nil
	}
	linkURL, ok := m.client.parseLink(link)
	if !ok {
		return call{}, fmt.Errorf("microsoft: %s: the cursor names another host: %w",
			folderOps[folder], provider.ErrCursorExpired)
	}
	linkCall := listingCall(folder, linkURL)
	linkCall.faultOf = linkFault
	return linkCall, nil
}

// readListing returns the page a call answers.
func (m *Mailbox) readListing(ctx context.Context, call call) (listing, error) {
	ctx, cancel := context.WithTimeoutCause(ctx, m.client.cfg.RequestTimeout, call.timeoutErr)
	defer cancel()
	response, err := m.client.open(ctx, m.credentials, call)
	if err != nil {
		return listing{}, err
	}
	defer func() { _ = response.Body.Close() }()
	var page listing
	if err := json.NewDecoder(response.Body).Decode(&page); err != nil {
		return listing{}, callError(ctx, call.op, errInvalidPage)
	}
	return page, nil
}

// cursorAfter returns the cursor after a page read at currentCursor and whether the round goes on there.
func (m *Mailbox) cursorAfter(currentCursor cursor, page listing, since time.Time) (cursor, bool, error) {
	folder, nextCursor := currentCursor.Folder, currentCursor
	op := folderOps[folder]
	link := cmp.Or(page.NextLink, page.DeltaLink)
	switch {
	case m.client.leavesGraph(link):
		return cursor{}, false, fmt.Errorf("microsoft: %s: %w", op, provider.ErrUnexpectedLink)
	case currentCursor.ListLink != "":
		nextCursor.ListLink = m.nextListLink(folder, page, since)
	case link == "":
		return cursor{}, false, fmt.Errorf("microsoft: %s: %w", op, errInvalidPage)
	default:
		nextCursor.Links[folder] = link
		nextCursor.EntryCount += len(page.Entries)
		if page.NextLink == "" && nextCursor.EntryCount >= changesLimit {
			nextCursor.ListLink = m.listLink(folder, receivedSinceFilter(since))
		}
	}
	if cmp.Or(page.NextLink, nextCursor.ListLink) != "" {
		return nextCursor, true, nil
	}
	nextCursor, hasMore := nextCursor.nextFolder()
	return nextCursor, hasMore, nil
}

// listLink returns the link to the first page of the list of the mail in folder that filter takes, newest first.
func (m *Mailbox) listLink(folder, filter string) string {
	query := listingQuery(filter) + "&$top=" + strconv.Itoa(m.client.cfg.PageSize)
	return m.folderURL(folder, "", query).String()
}

// nextListLink returns the link to the page that follows page in the list of folder, empty after the last one.
func (m *Mailbox) nextListLink(folder string, page listing, since time.Time) string {
	if page.NextLink == "" || page.isWithinOneSecond() {
		return page.NextLink
	}
	oldestAt := page.Entries[len(page.Entries)-1].ReceivedAt
	before := oldestAt.Add(time.Second).UTC().Format(time.RFC3339)
	return m.listLink(folder, receivedSinceFilter(since)+" and receivedDateTime lt "+before)
}

// listingFault returns the provider error an answer to the first page of a folder stands for.
func listingFault(answer Error) error {
	if answer.Status == http.StatusNotFound {
		return provider.ErrMailboxNotFound
	}
	return answer.Err
}

// linkFault returns the provider error an answer to a link of a cursor stands for.
func linkFault(answer Error) error {
	switch answer.Status {
	case http.StatusBadRequest, http.StatusNotFound, http.StatusGone:
		return provider.ErrCursorExpired
	}
	return answer.Err
}

// downloadFault returns the provider error an answer to a download stands for, nil for a fault of the one mail.
func downloadFault(answer Error) error {
	switch {
	case answer.Status == http.StatusNotFound && answer.Code == "ErrorItemNotFound":
		return provider.ErrMessageNotFound
	case answer.Err == provider.ErrUnavailable && answer.Status != http.StatusServiceUnavailable:
		return nil
	}
	return answer.Err
}
