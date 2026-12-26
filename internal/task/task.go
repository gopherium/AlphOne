// SPDX-License-Identifier: Elastic-2.0

// Package task defines the unit of work a CRM user acts on.
package task

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
)

// ErrEmptyTitle reports that a task title is empty or only whitespace.
var ErrEmptyTitle = errors.New("task: empty title")

// ErrInvalidPriority reports that a task priority falls outside 0 to 9.
var ErrInvalidPriority = errors.New("task: invalid priority")

// ErrNotFound reports that no task exists for the requested ID.
var ErrNotFound = errors.New("task: not found")

// ErrUnattributedOrigin reports an origin event without an origin source.
var ErrUnattributedOrigin = errors.New("task: origin event without a source")

// EventData returns the fields a task event carries.
func EventData(t Task) map[string]any {
	var dueTime any
	if t.DueTime.Set {
		dueTime = t.DueTime.String()
	}
	return map[string]any{
		"id":       t.ID.String(),
		"title":    t.Title,
		"status":   t.Status,
		"due_on":   t.DueOn.Format(time.DateOnly),
		"due_time": dueTime,
		"priority": t.Priority,
	}
}

// Task statuses.
const (
	StatusOpen = "open"
	StatusDone = "done"
)

// StatusAll is the listing filter that matches tasks of every status.
const StatusAll = "all"

// maxPriority is the highest priority a task accepts.
const maxPriority = 9

// Origin references the event a task was created from.
type Origin struct {
	Source  string
	EventID uuid.UUID
}

// Page bounds one keyset paginated page of a task listing.
type Page struct {
	AfterRank  int
	AfterDueOn time.Time
	AfterClock Clock
	AfterID    uuid.UUID
	Limit      int
}

// PageAfter returns the page of at most limit tasks that follows last in a listing.
func PageAfter(last Task, limit int) Page {
	return Page{
		AfterRank:  last.Rank(),
		AfterDueOn: last.DueOn,
		AfterClock: last.SortClock(),
		AfterID:    last.ID,
		Limit:      limit,
	}
}

// StartRank returns the rank p starts after, below every rank when p names no position.
func (p Page) StartRank() int {
	if p.AfterID == uuid.Nil {
		return -maxPriority - 1
	}
	return p.AfterRank
}

// Input carries the values a new [Task] is built from.
type Input struct {
	Title      string
	DueOn      time.Time
	DueTime    Clock
	Priority   int
	AssigneeID uuid.UUID
	ContactID  uuid.UUID
	Origin     Origin
}

// Task is a single piece of work owned by a user.
type Task struct {
	ID         uuid.UUID
	AssigneeID uuid.UUID
	ContactID  uuid.UUID
	Title      string
	Status     string
	Priority   int
	DueOn      time.Time
	DueTime    Clock
	Origin     Origin
	CreatedAt  time.Time
}

// Rank returns the place t takes in a listing, higher priority open work first and done work at zero.
func (t Task) Rank() int {
	if t.Status == StatusOpen {
		return -t.Priority
	}
	return 0
}

// SortClock returns the time of day t takes in a listing, its due time while open and no time once done.
func (t Task) SortClock() Clock {
	if t.Status == StatusOpen {
		return t.DueTime
	}
	return Clock{}
}

// New returns an open [Task] built from in, with its title trimmed of
// surrounding whitespace.
func New(in Input) (Task, error) {
	title, err := ValidateTitle(in.Title)
	if err != nil {
		return Task{}, err
	}
	if err := ValidatePriority(in.Priority); err != nil {
		return Task{}, err
	}
	if err := ValidateOrigin(in.Origin); err != nil {
		return Task{}, err
	}
	id, err := uuid.NewV7()
	if err != nil {
		return Task{}, fmt.Errorf("task: generate id: %w", err)
	}
	return Task{
		ID:         id,
		AssigneeID: in.AssigneeID,
		ContactID:  in.ContactID,
		Title:      title,
		Status:     StatusOpen,
		Priority:   in.Priority,
		DueOn:      in.DueOn,
		DueTime:    in.DueTime,
		Origin:     in.Origin,
		CreatedAt:  time.Now().UTC(),
	}, nil
}

// ValidateOrigin reports [ErrUnattributedOrigin] for an event without a source.
func ValidateOrigin(origin Origin) error {
	if origin.EventID != uuid.Nil && origin.Source == "" {
		return ErrUnattributedOrigin
	}
	return nil
}

// ValidateTitle returns the title trimmed, or [ErrEmptyTitle] when blank.
func ValidateTitle(title string) (string, error) {
	trimmedTitle := strings.TrimSpace(title)
	if trimmedTitle == "" {
		return "", ErrEmptyTitle
	}
	return trimmedTitle, nil
}

// ValidatePriority reports [ErrInvalidPriority] for a priority outside 0 to 9.
func ValidatePriority(priority int) error {
	if priority < 0 || priority > maxPriority {
		return ErrInvalidPriority
	}
	return nil
}
