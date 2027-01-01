// SPDX-License-Identifier: Elastic-2.0

package microsoft

import (
	"encoding/json"
	"fmt"

	"github.com/gopherium/alphone/plugins/email/provider"
)

const (
	// inbox is the name Microsoft Graph gives the folder new mail comes into.
	inbox = "inbox"
	// sentItems is the name Microsoft Graph gives the folder of the sent mail.
	sentItems = "sentitems"
)

// cursor is how far a round over the inbox and the sent mail got.
type cursor struct {
	// Folder is the folder the next page comes from.
	Folder string `json:"folder"`
	// Links are the links to the next changes of each folder, none for a folder nobody listed yet.
	Links map[string]string `json:"links"`
	// EntryCount counts the entries the changes of the folder brought in this round.
	EntryCount int `json:"entry_count,omitempty"`
	// ListLink is the link to the next page of the list that follows a round at Microsoft's limit, empty for no list.
	ListLink string `json:"list_link,omitempty"`
}

// readCursor returns the cursor in text, the start for an empty text, ErrCursorExpired for a text of another reader.
func readCursor(text string) (cursor, error) {
	if text == "" {
		return cursor{Folder: inbox, Links: map[string]string{}}, nil
	}
	var c cursor
	err := json.Unmarshal([]byte(text), &c)
	if err != nil || !c.isValid() {
		return cursor{}, fmt.Errorf("microsoft: the cursor is not one of this reader: %w", provider.ErrCursorExpired)
	}
	return c, nil
}

// isValid reports whether the cursor names one of the two folders and holds links.
func (c cursor) isValid() bool {
	return c.Links != nil && folderOps[c.Folder] != ""
}

// nextFolder returns the cursor in the folder after this one, the inbox and false once the round went over both.
func (c cursor) nextFolder() (cursor, bool) {
	hasMore := c.Folder == inbox
	c.Folder, c.EntryCount = inbox, 0
	if hasMore {
		c.Folder = sentItems
	}
	return c, hasMore
}

// text returns the cursor as readCursor reads it.
func (c cursor) text() string {
	text, _ := json.Marshal(c)
	return string(text)
}
