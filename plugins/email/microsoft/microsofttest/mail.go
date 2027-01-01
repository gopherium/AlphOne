// SPDX-License-Identifier: Elastic-2.0

package microsofttest

import (
	"cmp"
	"fmt"
	"mime"
	"slices"
	"strings"
	"time"
)

const (
	// inbox is the name of the folder new mail comes into.
	inbox = "inbox"
	// sentItems is the name of the folder of the sent mail.
	sentItems = "sentitems"
)

// Mail is one mail as a test describes it, its addresses with no display name.
type Mail struct {
	// From is the address of the sender.
	From string
	// ReplyTo are the addresses an answer goes to.
	ReplyTo []string
	// To are the addresses the mail goes to.
	To []string
	// Cc are the addresses that get a copy.
	Cc []string
	// Bcc are the addresses that get a copy the others do not see.
	Bcc []string
	// Subject is the subject.
	Subject string
	// Text is the text body.
	Text string
	// ReceivedAt is when the mailbox received the mail, kept to the second, zero for now.
	ReceivedAt time.Time
}

// storedMail is one mail in a folder.
type storedMail struct {
	Mail
	// id is the immutable id of the mail.
	id string
	// serial is the number of the mail on the server.
	serial int
	// folder is the folder that holds the mail.
	folder *folder
	// isSentCopy reports a mail of the sent mail.
	isSentCopy bool
	// isDraft reports a mail nobody sent yet.
	isDraft bool
	// failuresLeft is how many downloads fail before one works.
	failuresLeft int
	// isEndless reports a mail whose download never ends.
	isEndless bool
}

// change is one mail that came into a folder or left it.
type change struct {
	// mail is the mail.
	mail *storedMail
	// isRemoval reports a mail that left the folder.
	isRemoval bool
}

// folder is one folder of a mailbox.
type folder struct {
	// name is the name of the folder.
	name string
	// address is the address of the mailbox.
	address string
	// mails are the mails of the folder in the order they came.
	mails []*storedMail
	// changes are what happened in the folder, oldest first.
	changes []change
}

// mailbox is one mailbox of the organisation.
type mailbox struct {
	// folders are the folders by name.
	folders map[string]*folder
	// rejection is what every call about the mailbox answers, nil for its mail.
	rejection *reply
}

// newMailbox returns the empty mailbox at address.
func newMailbox(address string) *mailbox {
	return &mailbox{folders: map[string]*folder{
		inbox:     {name: inbox, address: address},
		sentItems: {name: sentItems, address: address},
	}}
}

// store puts a mail into a folder of the mailbox at address and returns its id.
func (s *Server) store(address, folderName string, mail storedMail) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	mail.folder = s.mailboxAt(address).folders[folderName]
	mail.serial = len(s.mails) + 1
	mail.id = fmt.Sprintf("AAkALgAAAAAAHYQDEapmEc2byACqAC-EWg0A%08d", mail.serial)
	if mail.ReceivedAt.IsZero() {
		mail.ReceivedAt = time.Now()
	}
	mail.ReceivedAt = mail.ReceivedAt.UTC().Truncate(time.Second)
	s.mails[mail.id] = &mail
	mail.folder.mails = append(mail.folder.mails, &mail)
	mail.folder.changes = append(mail.folder.changes, change{mail: &mail})
	return mail.id
}

// messageID returns the Message-ID of the mail.
func (m *storedMail) messageID() string {
	return fmt.Sprintf("<%08d@example.com>", m.serial)
}

// fields returns every field of the mail a listing can name.
func (m *storedMail) fields() map[string]any {
	return map[string]any{
		"receivedDateTime": m.ReceivedAt.Format(time.RFC3339),
		"conversationId":   fmt.Sprintf("AAQkAGY0NDhiOWFm%08d=", m.serial),
		"subject":          m.Subject,
		"isDraft":          m.isDraft,
		"from":             recipient(m.From),
		"replyTo":          recipients(m.ReplyTo),
		"toRecipients":     recipients(m.To),
		"ccRecipients":     recipients(m.Cc),
		"bccRecipients":    recipients(m.Bcc),
	}
}

// recipient returns an address the way Microsoft Graph names a person.
func recipient(address string) map[string]any {
	return map[string]any{"emailAddress": map[string]any{"name": address, "address": address}}
}

// recipients returns each address the way Microsoft Graph names a person.
func recipients(addresses []string) []map[string]any {
	people := make([]map[string]any, 0, len(addresses))
	for _, address := range addresses {
		people = append(people, recipient(address))
	}
	return people
}

// raw returns the mail as it goes over the wire, its Bcc on a sent copy alone.
func (m *storedMail) raw() string {
	var bcc []string
	if m.isSentCopy {
		bcc = m.Bcc
	}
	var lines []string
	for _, header := range [][2]string{
		{"From", m.From},
		{"Reply-To", strings.Join(m.ReplyTo, ", ")},
		{"To", strings.Join(m.To, ", ")},
		{"Cc", strings.Join(m.Cc, ", ")},
		{"Bcc", strings.Join(bcc, ", ")},
		{"Subject", mime.QEncoding.Encode("utf-8", m.Subject)},
		{"Date", m.ReceivedAt.Format(time.RFC1123Z)},
		{"Message-ID", m.messageID()},
		{"MIME-Version", "1.0"},
		{"Content-Type", "text/plain; charset=utf-8"},
	} {
		if header[1] != "" {
			lines = append(lines, header[0]+": "+header[1])
		}
	}
	body := strings.ReplaceAll(m.Text, "\n", "\r\n")
	return strings.Join(lines, "\r\n") + "\r\n\r\n" + body + "\r\n"
}

// newestFirst returns the mails with the one received last first.
func newestFirst(mails []*storedMail) []*storedMail {
	return slices.SortedFunc(slices.Values(mails), func(a, b *storedMail) int {
		return cmp.Or(b.ReceivedAt.Compare(a.ReceivedAt), cmp.Compare(b.serial, a.serial))
	})
}
