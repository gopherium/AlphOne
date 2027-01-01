// SPDX-License-Identifier: Elastic-2.0

// Package provider defines the interface every mail provider is read through.
package provider

import (
	"context"
	"errors"
	"fmt"
	"io"
	"time"
)

// ErrMessageNotFound reports a mail the mailbox holds no more.
var ErrMessageNotFound = errors.New("provider: the mailbox holds no such mail")

// ErrCursorExpired reports a cursor the provider no longer knows, so the listing starts again from an empty one.
var ErrCursorExpired = errors.New("provider: the provider no longer knows the place in the listing")

// ErrUnexpectedLink reports an answer that sends the reader to an address outside the provider.
var ErrUnexpectedLink = errors.New("provider: the answer names a link outside the provider")

// ErrInvalidCredentials reports credentials the provider rejects.
var ErrInvalidCredentials = errors.New("provider: the provider rejects the credentials")

// ErrAccessDenied reports credentials that may not read the mailbox.
var ErrAccessDenied = errors.New("provider: the credentials may not read the mailbox")

// ErrMailboxNotFound reports an address the provider holds no mailbox for.
var ErrMailboxNotFound = errors.New("provider: the provider holds no such mailbox")

// ErrUnavailable reports a provider that cannot answer for any mail now.
var ErrUnavailable = errors.New("provider: the provider does not answer")

// ThrottledError reports a provider that asks for a pause.
type ThrottledError struct {
	// RetryAfter is the pause the provider asks for, zero when it names none.
	RetryAfter time.Duration
}

// Error names the pause.
func (e ThrottledError) Error() string {
	if e.RetryAfter == 0 {
		return "provider: the provider asks for a pause"
	}
	return fmt.Sprintf("provider: the provider asks for a pause of %s", e.RetryAfter)
}

// Provider reads one mailbox and changes nothing in it.
type Provider interface {
	// CheckAccess reads the inbox and the sent mail once, an error naming why the mailbox cannot be read.
	CheckAccess(ctx context.Context) error
	// List returns the page of mail at cursor, the first page for an empty one, received since the given time.
	List(ctx context.Context, cursor string, since time.Time) (Page, error)
	// Fetch opens the raw mail id names, ErrMessageNotFound once the mailbox holds it no more.
	Fetch(ctx context.Context, id string) (io.ReadCloser, error)
}

// Page is one page of a listing.
type Page struct {
	// Messages are the mails of the page.
	Messages []Message
	// Cursor is the place after the page, a text only its provider reads.
	Cursor string
	// HasMore reports whether the round goes on past the page.
	HasMore bool
}

// Message is one mail as a listing names it.
type Message struct {
	// ID is the provider's own id of this copy.
	ID string
	// ThreadID is the provider's own thread id, empty for none.
	ThreadID string
	// ReceivedAt is when the mailbox received the mail.
	ReceivedAt time.Time
	// SentCopy reports a copy from the sent mail.
	SentCopy bool
	// Addresses are the addresses the listing names, as the provider writes them, empty when it names none.
	Addresses []string
}
