// SPDX-License-Identifier: Elastic-2.0

package email

import (
	"maps"
	"net/url"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/gopherium/alphone/plugins/email/message"
	"github.com/gopherium/alphone/sdk"
)

// workspaceMaxBytesSetting is the one setting that takes zero, as no workspace limit.
const workspaceMaxBytesSetting = "ALPHONE_EMAIL_WORKSPACE_MAX_BYTES"

// syncWindowSetting is the one duration setting with a ceiling, 720h.
const syncWindowSetting = "ALPHONE_EMAIL_SYNC_WINDOW"

// pollBatchSetting is the one count setting with a ceiling, the largest page Microsoft answers.
const pollBatchSetting = "ALPHONE_EMAIL_POLL_BATCH"

// countKeys lists every setting the plugin reads as a whole number.
var countKeys = []string{
	"ALPHONE_EMAIL_MESSAGE_MAX_BYTES",
	"ALPHONE_EMAIL_MESSAGE_MAX_PARTS",
	"ALPHONE_EMAIL_MESSAGE_MAX_CONTAINERS",
	"ALPHONE_EMAIL_MESSAGE_MAX_FIELD_BYTES",
	"ALPHONE_EMAIL_HEADER_MAX_BYTES",
	"ALPHONE_EMAIL_BODY_MAX_BYTES",
	"ALPHONE_EMAIL_SUBJECT_MAX_BYTES",
	"ALPHONE_EMAIL_NAME_MAX_BYTES",
	"ALPHONE_EMAIL_RECIPIENTS_MAX",
	"ALPHONE_EMAIL_MAILS_IN_MEMORY_MAX",
	"ALPHONE_EMAIL_SNIPPET_LETTERS",
	"ALPHONE_EMAIL_ATTACHMENT_MAX_BYTES",
	workspaceMaxBytesSetting,
	"ALPHONE_EMAIL_EVENT_TEXT_MAX_BYTES",
	"ALPHONE_EMAIL_THREAD_REFERENCES_MAX",
	"ALPHONE_EMAIL_SWEEP_BATCH",
	"ALPHONE_EMAIL_BODIES_PER_REQUEST",
	"ALPHONE_EMAIL_LISTS_PER_REQUEST",
	"ALPHONE_EMAIL_POLL_WORKERS",
	pollBatchSetting,
	"ALPHONE_EMAIL_POLL_ATTEMPTS_MAX",
}

// durationKeys lists every setting the plugin reads as a duration.
var durationKeys = []string{
	"ALPHONE_EMAIL_THREAD_WINDOW",
	"ALPHONE_EMAIL_RETRY_WINDOW",
	"ALPHONE_EMAIL_CLEANUP_TIMEOUT",
	"ALPHONE_EMAIL_SWEEP_INTERVAL",
	"ALPHONE_EMAIL_SWEEP_BUDGET",
	"ALPHONE_EMAIL_ORPHAN_AGE",
	syncWindowSetting,
	"ALPHONE_EMAIL_POLL_INTERVAL",
	"ALPHONE_EMAIL_POLL_CLAIM_INTERVAL",
	"ALPHONE_EMAIL_POLL_BUDGET",
	"ALPHONE_EMAIL_POLL_LEASE",
	"ALPHONE_EMAIL_POLL_BACKOFF_MAX",
	"ALPHONE_EMAIL_POLL_PAUSE_MAX",
	"ALPHONE_EMAIL_PROVIDER_TIMEOUT",
	"ALPHONE_EMAIL_DOWNLOAD_TIMEOUT",
}

// urlKeys lists every setting the plugin reads as a web address.
var urlKeys = []string{"ALPHONE_EMAIL_MICROSOFT_GRAPH_URL", "ALPHONE_EMAIL_MICROSOFT_LOGIN_URL"}

// distinctValues sets every setting to a value apart from its default and from every other setting's value.
var distinctValues = map[string]string{
	"ALPHONE_EMAIL_MESSAGE_MAX_BYTES":       "300",
	"ALPHONE_EMAIL_MESSAGE_MAX_PARTS":       "50",
	"ALPHONE_EMAIL_MESSAGE_MAX_CONTAINERS":  "10",
	"ALPHONE_EMAIL_MESSAGE_MAX_FIELD_BYTES": "1024",
	"ALPHONE_EMAIL_HEADER_MAX_BYTES":        "65536",
	"ALPHONE_EMAIL_BODY_MAX_BYTES":          "16",
	"ALPHONE_EMAIL_SUBJECT_MAX_BYTES":       "128",
	"ALPHONE_EMAIL_NAME_MAX_BYTES":          "64",
	"ALPHONE_EMAIL_RECIPIENTS_MAX":          "20",
	"ALPHONE_EMAIL_MAILS_IN_MEMORY_MAX":     "2",
	"ALPHONE_EMAIL_SNIPPET_LETTERS":         "80",
	"ALPHONE_EMAIL_ATTACHMENT_MAX_BYTES":    "8",
	workspaceMaxBytesSetting:                "1450",
	"ALPHONE_EMAIL_EVENT_TEXT_MAX_BYTES":    "32",
	"ALPHONE_EMAIL_THREAD_REFERENCES_MAX":   "12",
	"ALPHONE_EMAIL_SWEEP_BATCH":             "3",
	"ALPHONE_EMAIL_BODIES_PER_REQUEST":      "5",
	"ALPHONE_EMAIL_LISTS_PER_REQUEST":       "7",
	"ALPHONE_EMAIL_THREAD_WINDOW":           "48h",
	"ALPHONE_EMAIL_RETRY_WINDOW":            "30m",
	"ALPHONE_EMAIL_CLEANUP_TIMEOUT":         "3s",
	"ALPHONE_EMAIL_SWEEP_INTERVAL":          "2s",
	"ALPHONE_EMAIL_SWEEP_BUDGET":            "90s",
	"ALPHONE_EMAIL_ORPHAN_AGE":              "2h",
	syncWindowSetting:                       "240h",
	"ALPHONE_EMAIL_POLL_INTERVAL":           "45s",
	"ALPHONE_EMAIL_POLL_CLAIM_INTERVAL":     "4s",
	"ALPHONE_EMAIL_POLL_WORKERS":            "9",
	pollBatchSetting:                        "60",
	"ALPHONE_EMAIL_POLL_BUDGET":             "3m",
	"ALPHONE_EMAIL_POLL_LEASE":              "4m",
	"ALPHONE_EMAIL_POLL_BACKOFF_MAX":        "20m",
	"ALPHONE_EMAIL_POLL_PAUSE_MAX":          "12h",
	"ALPHONE_EMAIL_POLL_ATTEMPTS_MAX":       "6",
	"ALPHONE_EMAIL_PROVIDER_TIMEOUT":        "25s",
	"ALPHONE_EMAIL_DOWNLOAD_TIMEOUT":        "1m",
	"ALPHONE_EMAIL_MICROSOFT_GRAPH_URL":     "https://graph.example.com/v1.0",
	"ALPHONE_EMAIL_MICROSOFT_LOGIN_URL":     "http://127.0.0.1:4790",
}

// settingsEnv returns a reader under the program prefix answering only the given variables.
func settingsEnv(held map[string]string) sdk.Env {
	return sdk.Env{Prefix: "ALPHONE_", Getenv: func(name string) string { return held[name] }}
}

// errorText returns the text of err, empty when there is none.
func errorText(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

func TestReadSettingsAnswersEveryDefaultWhenNothingIsSet(t *testing.T) {
	t.Parallel()

	got, err := readSettings(sdk.Deps{})

	if err != nil {
		t.Fatalf("readSettings() error = %v, want nil", err)
	}
	want := settings{
		parse: message.Limits{
			MaxBytes: 36700160, MaxParts: 200, MaxContainers: 16, MaxFieldBytes: 4096,
			MaxHeaderBytes: 262144, MaxBodyBytes: 4194304,
		},
		caps: mailCaps{
			mailsInMemoryMax: 1, subjectMaxBytes: 2048, nameMaxBytes: 512, recipientsMax: 500,
			snippetLetters: 200, threadReferencesMax: 64, eventTextMaxBytes: 16384,
		},
		files: fileCaps{attachmentMaxBytes: 26214400, workspaceMaxBytes: 5368709120},
		times: timeLimits{
			threadWindow: 336 * time.Hour, retryWindow: 6 * time.Hour, cleanupTimeout: 10 * time.Second,
			syncWindow: 720 * time.Hour,
		},
		sweep: sweepSettings{interval: time.Hour, batch: 100, budget: 10 * time.Minute, orphanAge: 24 * time.Hour},
		graph: graphCaps{bodiesPerRequest: 2, listsPerRequest: 50},
		poll: pollSettings{
			interval: time.Minute, claimInterval: 5 * time.Second, workers: 2, batch: 100, budget: 5 * time.Minute,
			lease: 6 * time.Minute,
		},
		retry: retrySettings{backoffMax: 30 * time.Minute, pauseMax: 24 * time.Hour, attemptsMax: 3},
		provider: providerSettings{
			timeout: 30 * time.Second, downloadTimeout: 2 * time.Minute,
			microsoftGraphURL: &url.URL{Scheme: "https", Host: "graph.microsoft.com", Path: "/v1.0"},
			microsoftLoginURL: &url.URL{Scheme: "https", Host: "login.microsoftonline.com", Path: "/"},
		},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("readSettings() = %+v, want the defaults %+v", got, want)
	}
}

func TestReadSettingsHoldsTheValueOfEverySetting(t *testing.T) {
	t.Parallel()

	got, err := readSettings(sdk.Deps{Env: settingsEnv(distinctValues)})

	if err != nil {
		t.Fatalf("readSettings() error = %v, want nil", err)
	}
	want := settings{
		parse: message.Limits{
			MaxBytes: 300, MaxParts: 50, MaxContainers: 10, MaxFieldBytes: 1024, MaxHeaderBytes: 65536, MaxBodyBytes: 16,
		},
		caps: mailCaps{
			mailsInMemoryMax: 2, subjectMaxBytes: 128, nameMaxBytes: 64, recipientsMax: 20,
			snippetLetters: 80, threadReferencesMax: 12, eventTextMaxBytes: 32,
		},
		files: fileCaps{attachmentMaxBytes: 8, workspaceMaxBytes: 1450},
		times: timeLimits{
			threadWindow: 48 * time.Hour, retryWindow: 30 * time.Minute, cleanupTimeout: 3 * time.Second,
			syncWindow: 240 * time.Hour,
		},
		sweep: sweepSettings{interval: 2 * time.Second, batch: 3, budget: 90 * time.Second, orphanAge: 2 * time.Hour},
		graph: graphCaps{bodiesPerRequest: 5, listsPerRequest: 7},
		poll: pollSettings{
			interval: 45 * time.Second, claimInterval: 4 * time.Second, workers: 9, batch: 60, budget: 3 * time.Minute,
			lease: 4 * time.Minute,
		},
		retry: retrySettings{backoffMax: 20 * time.Minute, pauseMax: 12 * time.Hour, attemptsMax: 6},
		provider: providerSettings{
			timeout: 25 * time.Second, downloadTimeout: time.Minute,
			microsoftGraphURL: &url.URL{Scheme: "https", Host: "graph.example.com", Path: "/v1.0"},
			microsoftLoginURL: &url.URL{Scheme: "http", Host: "127.0.0.1:4790", Path: "/"},
		},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("readSettings() = %+v, want %+v read from each setting", got, want)
	}
}

func TestReadSettingsNamesTheKeyOfAValueThatDoesNotRead(t *testing.T) {
	t.Parallel()

	for _, key := range slices.Concat(countKeys, durationKeys, urlKeys) {
		t.Run(key, func(t *testing.T) {
			t.Parallel()

			_, err := readSettings(sdk.Deps{Env: settingsEnv(map[string]string{key: "plenty"})})

			if err == nil || !strings.HasPrefix(err.Error(), key+": must ") {
				t.Errorf("readSettings() over %s=plenty error = %v, want the value refused by its key", key, err)
			}
		})
	}
}

func TestReadSettingsNamesTheFirstGroupWhoseValueDoesNotRead(t *testing.T) {
	t.Parallel()

	groupKeys := []string{
		"ALPHONE_EMAIL_MESSAGE_MAX_BYTES", "ALPHONE_EMAIL_MAILS_IN_MEMORY_MAX", "ALPHONE_EMAIL_ATTACHMENT_MAX_BYTES",
		"ALPHONE_EMAIL_THREAD_WINDOW", "ALPHONE_EMAIL_SWEEP_INTERVAL", "ALPHONE_EMAIL_BODIES_PER_REQUEST",
		"ALPHONE_EMAIL_LISTS_PER_REQUEST", "ALPHONE_EMAIL_POLL_INTERVAL", "ALPHONE_EMAIL_POLL_BACKOFF_MAX",
		"ALPHONE_EMAIL_PROVIDER_TIMEOUT",
	}
	for i, first := range groupKeys {
		unread := map[string]string{}
		for _, key := range groupKeys[i:] {
			unread[key] = "plenty"
		}

		_, err := readSettings(sdk.Deps{Env: settingsEnv(unread)})

		if err == nil || !strings.HasPrefix(err.Error(), first+": must ") {
			t.Errorf("readSettings() over %v error = %v, want %s named first", groupKeys[i:], err, first)
		}
	}
}

func TestReadSettingsTakesZeroAsNoWorkspaceLimit(t *testing.T) {
	t.Parallel()

	got, err := readSettings(sdk.Deps{Env: settingsEnv(map[string]string{workspaceMaxBytesSetting: "0"})})

	if err != nil {
		t.Fatalf("readSettings() over %s=0 error = %v, want nil", workspaceMaxBytesSetting, err)
	}
	if got.files.workspaceMaxBytes != 0 {
		t.Errorf("workspaceMaxBytes = %d, want 0 for no limit", got.files.workspaceMaxBytes)
	}
}

func TestReadSettingsRefusesANegativeWorkspaceLimit(t *testing.T) {
	t.Parallel()

	_, err := readSettings(sdk.Deps{Env: settingsEnv(map[string]string{workspaceMaxBytesSetting: "-1"})})

	if err == nil || !strings.HasPrefix(err.Error(), workspaceMaxBytesSetting+": must not be negative") {
		t.Errorf("readSettings() over %s=-1 error = %v, want the negative limit refused by its key",
			workspaceMaxBytesSetting, err)
	}
}

func TestReadSettingsRefusesZeroForEveryOtherSetting(t *testing.T) {
	t.Parallel()

	zeros := map[string]string{}
	for _, key := range countKeys {
		zeros[key] = "0"
	}
	for _, key := range durationKeys {
		zeros[key] = "0s"
	}
	delete(zeros, workspaceMaxBytesSetting)

	for key, zero := range zeros {
		t.Run(key, func(t *testing.T) {
			t.Parallel()

			_, err := readSettings(sdk.Deps{Env: settingsEnv(map[string]string{key: zero})})

			if err == nil || !strings.HasPrefix(err.Error(), key+": must stand above zero") {
				t.Errorf("readSettings() over %s=%s error = %v, want zero refused by its key", key, zero, err)
			}
		})
	}
}

func TestReadSettingsTakesASyncWindowOfThirtyDaysAndRejectsALongerOne(t *testing.T) {
	t.Parallel()

	got, err := readSettings(sdk.Deps{Env: settingsEnv(map[string]string{syncWindowSetting: "720h"})})
	if err != nil || got.times.syncWindow != 720*time.Hour {
		t.Errorf("readSettings() over %s=720h = %v, %v, want 720h taken", syncWindowSetting, got.times.syncWindow, err)
	}

	_, err = readSettings(sdk.Deps{Env: settingsEnv(map[string]string{syncWindowSetting: "721h"})})

	if err == nil || !strings.HasPrefix(err.Error(), syncWindowSetting+": must stand at or below 720h0m0s") {
		t.Errorf("readSettings() over %s=721h error = %v, want the longer window rejected by its key",
			syncWindowSetting, err)
	}
}

func TestReadSettingsTakesAPageOfAThousandMailsAndRejectsALargerOne(t *testing.T) {
	t.Parallel()

	got, err := readSettings(sdk.Deps{Env: settingsEnv(map[string]string{pollBatchSetting: "1000"})})
	if err != nil || got.poll.batch != 1000 {
		t.Errorf("readSettings() over %s=1000 = %d, %v, want 1000 taken", pollBatchSetting, got.poll.batch, err)
	}

	_, err = readSettings(sdk.Deps{Env: settingsEnv(map[string]string{pollBatchSetting: "1001"})})

	if err == nil || !strings.HasPrefix(err.Error(), pollBatchSetting+": must stand at or below 1000") {
		t.Errorf("readSettings() over %s=1001 error = %v, want the larger page rejected by its key", pollBatchSetting, err)
	}
}

func TestReadSettingsRejectsPollTimesThatDoNotFit(t *testing.T) {
	t.Parallel()

	for name, test := range map[string]struct {
		values map[string]string
		want   string
	}{
		"a budget below two calls and two downloads": {
			map[string]string{"ALPHONE_EMAIL_POLL_BUDGET": "4m59s"},
			"ALPHONE_EMAIL_POLL_BUDGET: must be at least twice ALPHONE_EMAIL_DOWNLOAD_TIMEOUT 2m0s and " +
				"ALPHONE_EMAIL_PROVIDER_TIMEOUT 30s together, got 4m59s",
		},
		"a budget of two calls and two downloads": {map[string]string{"ALPHONE_EMAIL_POLL_BUDGET": "5m"}, ""},
		"a lease that ends with the clean up": {
			map[string]string{"ALPHONE_EMAIL_POLL_LEASE": "5m10s"},
			"ALPHONE_EMAIL_POLL_LEASE: must stand above ALPHONE_EMAIL_POLL_BUDGET 5m0s and " +
				"ALPHONE_EMAIL_CLEANUP_TIMEOUT 10s together, got 5m10s",
		},
		"a lease that outlives the clean up": {map[string]string{"ALPHONE_EMAIL_POLL_LEASE": "5m11s"}, ""},
		"a provider timeout above the download timeout": {
			map[string]string{"ALPHONE_EMAIL_PROVIDER_TIMEOUT": "2m1s"},
			"ALPHONE_EMAIL_PROVIDER_TIMEOUT: must not exceed ALPHONE_EMAIL_DOWNLOAD_TIMEOUT 2m0s, got 2m1s",
		},
		"a provider timeout as long as the download timeout": {
			map[string]string{"ALPHONE_EMAIL_DOWNLOAD_TIMEOUT": "30s"}, "",
		},
		"a longest wait below the interval": {
			map[string]string{"ALPHONE_EMAIL_POLL_BACKOFF_MAX": "59s"},
			"ALPHONE_EMAIL_POLL_BACKOFF_MAX: must be at least ALPHONE_EMAIL_POLL_INTERVAL 1m0s, got 59s",
		},
		"a longest wait of one interval": {map[string]string{"ALPHONE_EMAIL_POLL_BACKOFF_MAX": "1m"}, ""},
		"a longest pause below the longest wait": {
			map[string]string{"ALPHONE_EMAIL_POLL_PAUSE_MAX": "29m"},
			"ALPHONE_EMAIL_POLL_PAUSE_MAX: must be at least ALPHONE_EMAIL_POLL_BACKOFF_MAX 30m0s, got 29m0s",
		},
		"a longest pause of the longest wait": {map[string]string{"ALPHONE_EMAIL_POLL_PAUSE_MAX": "30m"}, ""},
		"times too long to add up": {
			map[string]string{
				"ALPHONE_EMAIL_POLL_BUDGET": "2562047h", "ALPHONE_EMAIL_DOWNLOAD_TIMEOUT": "2562047h",
			},
			"ALPHONE_EMAIL_POLL_BUDGET: must be at least twice ALPHONE_EMAIL_DOWNLOAD_TIMEOUT 2562047h0m0s and " +
				"ALPHONE_EMAIL_PROVIDER_TIMEOUT 30s together, got 2562047h0m0s",
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			_, err := readSettings(sdk.Deps{Env: settingsEnv(test.values)})

			if got := errorText(err); got != test.want {
				t.Errorf("readSettings() over %v error = %q, want %q", test.values, got, test.want)
			}
		})
	}
}

func TestReadSettingsReadsExactlyTheEmailSettings(t *testing.T) {
	t.Parallel()

	var read []string
	env := sdk.Env{Prefix: "ALPHONE_", Getenv: func(name string) string {
		read = append(read, name)
		return ""
	}}

	if _, err := readSettings(sdk.Deps{Env: env}); err != nil {
		t.Fatalf("readSettings() error = %v, want nil", err)
	}

	want := slices.Sorted(maps.Keys(distinctValues))
	if got := slices.Compact(slices.Sorted(slices.Values(read))); !slices.Equal(got, want) {
		t.Errorf("readSettings() read %v, want exactly %v", got, want)
	}
}
