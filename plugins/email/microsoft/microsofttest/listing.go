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
	// placesPerListing is how many of the last places in one listing Exchange answers for.
	placesPerListing = 3
	// defaultPageSize is the page size of a call that asks for none.
	defaultPageSize = 10
)

// filterPattern reads the one filter Microsoft takes in a listing of changes.
var filterPattern = regexp.MustCompile(`^receivedDateTime ge (\S+)$`)

// selection is what a listing asks for.
type selection struct {
	// fields are the names of the fields each entry holds beside its id.
	fields []string
	// since is the oldest time a listed mail was received at.
	since time.Time
	// isNewestFirst reports a listing that starts with the mail received last.
	isNewestFirst bool
}

// listing is one listing of changes, from its first page on.
type listing struct {
	// folder is the folder the listing reads.
	folder *folder
	// selection is what the listing asks for.
	selection selection
	// generation is the generation of places the listing started in.
	generation int
	// lastPlace is the number of the last place the server gave.
	lastPlace int
}

// place is one place in a listing of changes.
type place struct {
	// listing is the listing the place stands in.
	listing *listing
	// number counts the places from the first page to this one.
	number int
	// entries are the entries of the round after the place.
	entries []map[string]any
	// changeCount is how many changes of the folder the round covers.
	changeCount int
	// isRoundEnd reports a place the next round starts from.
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
		return s.placeReply(token, pageSize(r))
	}
	selection, ok := readSelection(query)
	if !ok {
		return invalidFilterReply()
	}
	entries := selection.entries(folder.mails)
	return s.pageReply(place{
		listing:     &listing{folder: folder, selection: selection, generation: s.generation},
		entries:     entries[:min(len(entries), firstRoundLimit)],
		changeCount: len(folder.changes),
	}, pageSize(r))
}

// placeReply returns the page after the place token names, an error for one Exchange no longer knows.
func (s *Server) placeReply(token string, size int) reply {
	start, ok := s.places[token]
	if !ok {
		return errorReply(http.StatusBadRequest, "BadRequest", "Badly formed token.")
	}
	if start.listing.generation != s.generation || start.number <= start.listing.lastPlace-placesPerListing {
		return errorReply(http.StatusGone, "SyncStateNotFound", "The sync state generation is not found.")
	}
	if start.isRoundEnd {
		changes := start.listing.folder.changes
		start.entries = start.listing.selection.changeEntries(changes[start.changeCount:])
		start.changeCount = len(changes)
	}
	return s.pageReply(start, size)
}

// pageReply returns the first size entries after a place and the link to the place behind them.
func (s *Server) pageReply(start place, size int) reply {
	page := start.entries[:min(len(start.entries), size)]
	end := place{
		listing: start.listing, number: start.number + 1, entries: start.entries[len(page):],
		changeCount: start.changeCount, isRoundEnd: len(page) == len(start.entries),
	}
	end.listing.lastPlace = max(end.listing.lastPlace, end.number)
	token := fmt.Sprintf("place-%d", len(s.places)+1)
	s.places[token] = end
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
		return invalidFilterReply()
	}
	size := pageSize(r)
	if top, err := strconv.Atoi(query.Get("$top")); err == nil {
		size = top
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

// invalidFilterReply returns the error of a filter Microsoft does not take.
func invalidFilterReply() reply {
	return errorReply(http.StatusBadRequest, "ErrorInvalidUrlQueryFilter", "The query filter contains an error.")
}

// pageSize returns how many entries a call asks for on one page.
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
	since, err := time.Parse(time.RFC3339, match[1])
	s.since = since
	return s, err == nil
}

// entries returns the entry of each mail the selection covers, in its order.
func (s selection) entries(mails []*storedMail) []map[string]any {
	if s.isNewestFirst {
		mails = newestFirst(mails)
	}
	entries := make([]map[string]any, 0, len(mails))
	for _, mail := range mails {
		if !mail.ReceivedAt.Before(s.since) {
			entries = append(entries, s.entry(mail))
		}
	}
	return entries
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
