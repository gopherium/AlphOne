// SPDX-License-Identifier: Elastic-2.0

package microsofttest

import (
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	// firstRoundLimit is the most mails Microsoft answers in the first round of a filtered listing of changes.
	firstRoundLimit = 5000
	// syncStatesPerListing is how many of the last sync states of one listing Exchange answers for.
	syncStatesPerListing = 3
	// defaultPageSize is the page size of a call that asks for none.
	defaultPageSize = 10
)

// filterPattern reads the start of the times a listing covers, and their end when it names one.
var filterPattern = regexp.MustCompile(`^receivedDateTime ge (\S+)(?: and receivedDateTime lt (\S+))?$`)

// selection is what a listing asks for.
type selection struct {
	// fields are the names of the fields each entry holds beside its id.
	fields []string
	// since is the oldest time a listed mail was received at.
	since time.Time
	// before is the time every listed mail was received before, zero for no end.
	before time.Time
	// isNewestFirst reports a listing that starts with the mail received last.
	isNewestFirst bool
}

// listing is one listing of changes, from its first page on.
type listing struct {
	// folder is the folder the listing reads.
	folder *folder
	// selection is what the listing asks for.
	selection selection
	// generation is the generation of sync states the listing started in.
	generation int
	// lastSyncStateNumber is the number of the last sync state the server gave.
	lastSyncStateNumber int
}

// syncState is how far a listing of changes got at the end of one page.
type syncState struct {
	// listing is the listing the sync state belongs to.
	listing *listing
	// number counts the sync states from the first page to this one.
	number int
	// entries are the entries of the round that follow.
	entries []map[string]any
	// changeCount is how many changes of the folder the round covers.
	changeCount int
	// isRoundEnd reports a sync state the next round starts from.
	isRoundEnd bool
}

// readFolder returns the answer of replyOf for the folder a call names, failing the test on one no reader opens.
func (s *Server) readFolder(replyOf func(folder *folder, r *http.Request) reply) func(*mailbox, *http.Request) reply {
	return func(box *mailbox, r *http.Request) reply {
		name := strings.TrimSuffix(strings.TrimPrefix(r.PathValue("folder"), "mailFolders('"), "')")
		folder, ok := box.folders[name]
		if !ok {
			s.t.Errorf("microsofttest: %s is no folder a reader opens", name)
			return errorReply(http.StatusNotFound, "ErrorFolderNotFound", "The specified folder was not found.")
		}
		return replyOf(folder, r)
	}
}

// changesReply returns one page of the changes of a folder.
func (s *Server) changesReply(folder *folder, r *http.Request) reply {
	query := r.URL.Query()
	if token := query.Get("$skiptoken") + query.Get("$deltatoken"); token != "" {
		return s.syncStateReply(token, pageSize(r))
	}
	selection, ok := readSelection(query)
	if !ok || !selection.before.IsZero() {
		return errorReply(http.StatusBadRequest, "ErrorInvalidUrlQuery", "The '$filter' parameter value is not supported.")
	}
	entries := selection.entries(folder.mails)
	return s.pageReply(syncState{
		listing:     &listing{folder: folder, selection: selection, generation: s.generation},
		entries:     entries[:min(len(entries), firstRoundLimit)],
		changeCount: len(folder.changes),
	}, pageSize(r))
}

// syncStateReply returns the page after the sync state token names, an error for one Exchange no longer knows.
func (s *Server) syncStateReply(token string, size int) reply {
	start, ok := s.syncStates[token]
	if !ok {
		return errorReply(http.StatusBadRequest, "BadRequest", "Badly formed token.")
	}
	if start.listing.generation != s.generation ||
		start.number <= start.listing.lastSyncStateNumber-syncStatesPerListing {
		return errorReply(http.StatusGone, "SyncStateNotFound", "The sync state generation is not found.")
	}
	if start.isRoundEnd {
		changes := start.listing.folder.changes
		start.entries = start.listing.selection.changeEntries(changes[start.changeCount:])
		start.changeCount = len(changes)
	}
	return s.pageReply(start, size)
}

// pageReply returns the first size entries after a sync state and the link to the sync state behind them.
func (s *Server) pageReply(start syncState, size int) reply {
	page := start.entries[:min(len(start.entries), size)]
	end := syncState{
		listing: start.listing, number: start.number + 1, entries: start.entries[len(page):],
		changeCount: start.changeCount, isRoundEnd: len(page) == len(start.entries),
	}
	end.listing.lastSyncStateNumber = max(end.listing.lastSyncStateNumber, end.number)
	token := fmt.Sprintf("state-%d", len(s.syncStates)+1)
	s.syncStates[token] = end
	link := s.folderURL(start.listing.folder) + "/delta?"
	if end.isRoundEnd {
		return listingReply(page, "@odata.deltaLink", link+"$deltatoken="+token)
	}
	return listingReply(page, "@odata.nextLink", link+"$skiptoken="+token)
}

// listReply returns one page of the mails of a folder.
func (s *Server) listReply(folder *folder, r *http.Request) reply {
	query := r.URL.Query()
	selection, ok := readSelection(query)
	if !ok {
		return errorReply(http.StatusBadRequest, "ErrorInvalidUrlQueryFilter", "The query filter contains an error.")
	}
	size, err := strconv.Atoi(query.Get("$top"))
	if err != nil {
		size = defaultPageSize
	}
	skip, _ := strconv.Atoi(query.Get("$skip"))
	entries := selection.entries(folder.mails)
	entries = entries[min(skip, len(entries)):]
	if len(entries) <= size {
		return listingReply(entries, "", "")
	}
	query.Set("$top", strconv.Itoa(size))
	query.Set("$skip", strconv.Itoa(skip+size))
	return listingReply(entries[:size], "@odata.nextLink", s.folderURL(folder)+"?"+query.Encode())
}

// folderURL returns the address of the mails of a folder as Microsoft writes it in a link.
func (s *Server) folderURL(folder *folder) string {
	return s.GraphURL + "/users/" + folder.address + "/mailFolders('" + folder.name + "')/messages"
}

// listingReply returns a page of entries, with a link under linkName unless that is empty.
func listingReply(entries []map[string]any, linkName, link string) reply {
	body := map[string]any{"value": entries}
	if linkName != "" {
		body[linkName] = link
	}
	return reply{status: http.StatusOK, body: body}
}

// pageSize returns how many changes a call prefers on one page.
func pageSize(r *http.Request) int {
	match := pageSizePattern.FindStringSubmatch(strings.Join(r.Header.Values("Prefer"), ", "))
	if match == nil {
		return defaultPageSize
	}
	size, _ := strconv.Atoi(match[1])
	return size
}

// readSelection returns what the query of a listing asks for, false for a filter Microsoft does not take.
func readSelection(query url.Values) (selection, bool) {
	s := selection{
		fields:        strings.Split(query.Get("$select"), ","),
		isNewestFirst: query.Get("$orderby") == "receivedDateTime desc",
	}
	filter := query.Get("$filter")
	if filter == "" {
		return s, true
	}
	match := filterPattern.FindStringSubmatch(filter)
	if match == nil {
		return s, false
	}
	since, sinceErr := time.Parse(time.RFC3339, match[1])
	before, beforeErr := time.Parse(time.RFC3339, match[2])
	s.since, s.before = since, before
	return s, sinceErr == nil && (beforeErr == nil || match[2] == "")
}

// entries returns the entry of each mail the selection covers, in its order.
func (s selection) entries(mails []*storedMail) []map[string]any {
	if s.isNewestFirst {
		mails = newestFirst(mails)
	}
	entries := make([]map[string]any, 0, len(mails))
	for _, mail := range mails {
		if s.covers(mail.ReceivedAt) {
			entries = append(entries, s.entry(mail))
		}
	}
	return entries
}

// covers reports whether the selection holds the mail received at a time.
func (s selection) covers(receivedAt time.Time) bool {
	return !receivedAt.Before(s.since) && (s.before.IsZero() || receivedAt.Before(s.before))
}

// entry returns one mail with the fields the selection names.
func (s selection) entry(mail *storedMail) map[string]any {
	entry := map[string]any{"@odata.type": "#microsoft.graph.message", "id": mail.id}
	fields := mail.fields()
	for _, name := range s.fields {
		if value, ok := fields[name]; ok {
			entry[name] = value
		}
	}
	return entry
}

// changeEntries returns the entry of each change the selection covers, oldest first.
func (s selection) changeEntries(changes []change) []map[string]any {
	entries := make([]map[string]any, 0, len(changes))
	for _, change := range changes {
		if change.isRemoval {
			entries = append(entries, map[string]any{
				"@odata.type": "#microsoft.graph.message", "id": change.mail.id,
				"@removed": map[string]any{"reason": "deleted"},
			})
			continue
		}
		entries = append(entries, s.entries([]*storedMail{change.mail})...)
	}
	return entries
}
