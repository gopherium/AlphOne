// SPDX-License-Identifier: Elastic-2.0

package microsoft

import (
	"encoding/json"
	"slices"
	"time"

	"github.com/gopherium/alphone/plugins/email/provider"
)

// listedFields are the fields a listing selects, none of which changes when a mail is read.
const listedFields = "receivedDateTime,isDraft,conversationId,from,replyTo,toRecipients,ccRecipients,bccRecipients"

// listing is one page of the mails or of the changes of a folder, as Microsoft Graph writes it.
type listing struct {
	// Entries are the mails that came, changed or left.
	Entries []entry `json:"value"`
	// NextLink is the address of the next page, empty on the last one.
	NextLink string `json:"@odata.nextLink"`
	// DeltaLink is the address of the next round of changes, on the last page of a round alone.
	DeltaLink string `json:"@odata.deltaLink"`
}

// entry is one mail in a listing.
type entry struct {
	// ID is the immutable id of the mail.
	ID string `json:"id"`
	// Removed names why the mail left the folder, empty for one that is there.
	Removed json.RawMessage `json:"@removed"`
	// ReceivedAt is when the mailbox received the mail.
	ReceivedAt time.Time `json:"receivedDateTime"`
	// IsDraft reports a mail nobody sent yet.
	IsDraft bool `json:"isDraft"`
	// ConversationID is the id of the conversation the mail stands in.
	ConversationID string `json:"conversationId"`
	// From is the sender, nil when the mail names none.
	From *recipient `json:"from"`
	// ReplyTo are the people an answer goes to.
	ReplyTo []recipient `json:"replyTo"`
	// To are the people the mail goes to.
	To []recipient `json:"toRecipients"`
	// Cc are the people that get a copy.
	Cc []recipient `json:"ccRecipients"`
	// Bcc are the people that get a copy the others do not see.
	Bcc []recipient `json:"bccRecipients"`
}

// recipient is one person or group a mail names.
type recipient struct {
	// EmailAddress holds the address beside the display name.
	EmailAddress struct {
		// Address is the address, empty when Microsoft lists none.
		Address string `json:"address"`
	} `json:"emailAddress"`
}

// messages returns the mails of the page, without drafts and without the ones that left the folder.
func (l listing) messages(folder string) []provider.Message {
	messages := make([]provider.Message, 0, len(l.Entries))
	for _, entry := range l.Entries {
		if entry.IsDraft || entry.Removed != nil {
			continue
		}
		messages = append(messages, provider.Message{
			ID: entry.ID, ThreadID: entry.ConversationID, ReceivedAt: entry.ReceivedAt,
			SentCopy: folder == sentItems, Addresses: entry.addresses(),
		})
	}
	return messages
}

// isWithinOneSecond reports whether every mail of the page came in the same second, true for a page of none.
func (l listing) isWithinOneSecond() bool {
	if len(l.Entries) == 0 {
		return true
	}
	newestAt, oldestAt := l.Entries[0].ReceivedAt, l.Entries[len(l.Entries)-1].ReceivedAt
	return newestAt.Truncate(time.Second).Equal(oldestAt.Truncate(time.Second))
}

// addresses returns every address of the mail, an empty one for a person or a group listed without.
func (e entry) addresses() []string {
	var from []recipient
	if e.From != nil {
		from = []recipient{*e.From}
	}
	var addresses []string
	for _, person := range slices.Concat(from, e.ReplyTo, e.To, e.Cc, e.Bcc) {
		addresses = append(addresses, person.EmailAddress.Address)
	}
	return addresses
}
