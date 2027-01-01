// SPDX-License-Identifier: Elastic-2.0

package microsoft

import (
	"errors"
	"reflect"
	"testing"

	"github.com/gopherium/alphone/plugins/email/provider"
)

func TestACursorReadsBackAsItWasWritten(t *testing.T) {
	t.Parallel()

	for name, want := range map[string]cursor{
		"the start": {Folder: inbox, Links: map[string]string{}},
		"in the middle of the sent mail": {
			Folder: sentItems, EntryCount: 200,
			Links: map[string]string{
				inbox:     "https://graph.example.com/v1.0/inbox/delta?$deltatoken=a&b=c",
				sentItems: "https://graph.example.com/v1.0/sentitems/delta?$skiptoken=d",
			},
		},
		"in the middle of a list": {
			Folder: inbox, ListLink: "https://graph.example.com/v1.0/inbox/messages?%24skip=100",
			Links: map[string]string{inbox: "https://graph.example.com/v1.0/inbox/delta?$deltatoken=a"},
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			got, err := readCursor(want.text())

			if err != nil || !reflect.DeepEqual(got, want) {
				t.Errorf("readCursor(%s) = %+v, %v, want %+v", want.text(), got, err, want)
			}
		})
	}
}

func TestReadCursorStartsAtTheInboxForAnEmptyText(t *testing.T) {
	t.Parallel()

	got, err := readCursor("")

	if want := (cursor{Folder: inbox, Links: map[string]string{}}); err != nil || !reflect.DeepEqual(got, want) {
		t.Errorf("readCursor(\"\") = %+v, %v, want %+v", got, err, want)
	}
}

func TestReadCursorReportsATextItDidNotWriteAsExpired(t *testing.T) {
	t.Parallel()

	for name, text := range map[string]string{
		"no JSON":           "history-4711",
		"an empty object":   "{}",
		"an unknown folder": `{"folder":"archive","links":{}}`,
		"no links":          `{"folder":"inbox"}`,
		"a cut text":        `{"folder":"inbox","links":{`,
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			if _, err := readCursor(text); !errors.Is(err, provider.ErrCursorExpired) {
				t.Errorf("readCursor(%q) = %v, want %v", text, err, provider.ErrCursorExpired)
			}
		})
	}
}
