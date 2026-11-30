// SPDX-License-Identifier: Elastic-2.0

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"testing"

	"github.com/gopherium/framework/gonsole/testkit"
)

// invitationBody is the graph body that invites one address.
const invitationBody = `{"query":"mutation { invite(email: \"%s\", name: \"Maria Perez\") { delivered } }"}`

// resendBody is the graph body that resends the invitation of one address.
const resendBody = `{"query":"mutation { resendInvite(email: \"%s\") { delivered } }"}`

// startRunWithARelay serves run over a fresh database, a mock relay and env, answering its address and its database.
func startRunWithARelay(t *testing.T, env map[string]string) (string, string) {
	t.Helper()
	relay := mailRelay(t)
	databaseURL := testDatabaseURL(t)
	addr := testkit.FreeAddr(t)
	env["ALPHONE_DATABASE_URL"] = databaseURL
	env["ALPHONE_ADDR"] = addr
	env["ALPHONE_SMTP_HOST"] = "127.0.0.1"
	env["ALPHONE_SMTP_PORT"] = strconv.Itoa(relay.PortNumber())
	env["ALPHONE_SMTP_FROM"] = "crm@example.com"
	env["ALPHONE_SMTP_TLS"] = "none"
	env["ALPHONE_PUBLIC_URL"] = "https://crm.example.com"
	ctx, cancel := context.WithCancel(t.Context())
	runErr := make(chan error, 1)
	go func() {
		runErr <- run(ctx, testkit.Getenv(env), io.Discard, registerPlugins)
	}()
	t.Cleanup(func() { stopRun(t, cancel, runErr) })
	baseURL := "http://" + addr
	waitForServer(t, baseURL)
	return baseURL, databaseURL
}

// adminSessionAs stores an admin under the address and answers the session it logs in with.
func adminSessionAs(t *testing.T, baseURL, databaseURL, address string) *http.Cookie {
	t.Helper()
	seedAdminAs(t, databaseURL, address)
	return loginSessionAs(t, baseURL, address)
}

// graphAnswerAs posts a graph body with the session cookie and returns the answer, errors included.
func graphAnswerAs(t *testing.T, session *http.Cookie, baseURL, body string) string {
	t.Helper()
	response := doAuthed(t, t.Context(), session, http.MethodPost, baseURL+"/api/graphql", body)
	answer, err := io.ReadAll(response.Body)
	_ = response.Body.Close()
	if err != nil {
		t.Fatalf("reading the graph answer: %v", err)
	}
	return string(answer)
}

// wantNoGraphErrors fails the test when the answer carries any error.
func wantNoGraphErrors(t *testing.T, answer string) {
	t.Helper()
	if strings.Contains(answer, `"errors"`) {
		t.Fatalf("answer = %s, want the call allowed under the limit", answer)
	}
}

// wantInvitationLimitAnswer fails the test unless the answer is rejected past a limit that counts over one hour.
func wantInvitationLimitAnswer(t *testing.T, answer string) {
	t.Helper()
	if !strings.Contains(answer, `"reason":"invitation_limit_reached"`) || !strings.Contains(answer, `"retryAfter":7200`) {
		t.Fatalf("answer = %s, want invitation_limit_reached waiting twice the one hour window", answer)
	}
}

// usersWriteTokenSecret mints an API token holding the users write scope through the session and returns its secret.
func usersWriteTokenSecret(t *testing.T, session *http.Cookie, baseURL string) string {
	t.Helper()
	answer := graphAnswerAs(t, session, baseURL,
		`{"query":"mutation { apiTokenCreate(name: \"automation\", scopes: [\"users:write\"]) { secret } }"}`)
	var minted struct {
		Data struct {
			APITokenCreate struct {
				Secret string `json:"secret"`
			} `json:"apiTokenCreate"`
		} `json:"data"`
	}
	if err := json.Unmarshal([]byte(answer), &minted); err != nil || minted.Data.APITokenCreate.Secret == "" {
		t.Fatalf("minting the token answered %s (%v), want a secret", answer, err)
	}
	return minted.Data.APITokenCreate.Secret
}

// graphAnswerByToken posts a graph query with the token secret and returns the answer, errors included.
func graphAnswerByToken(t *testing.T, secret, baseURL, query string) string {
	t.Helper()
	response := postGraphQuery(t, strings.TrimPrefix(baseURL, "http://"), query, bearerOf(secret))
	answer, err := io.ReadAll(response.Body)
	_ = response.Body.Close()
	if err != nil {
		t.Fatalf("reading the graph answer: %v", err)
	}
	return string(answer)
}

func TestAnInvitationByAnAPITokenCountsForTheTokensOwner(t *testing.T) {
	t.Parallel()

	baseURL, databaseURL := startRunWithARelay(t, map[string]string{
		"ALPHONE_INVITES_PER_INVITER": "1",
		"ALPHONE_INVITE_LIMIT_WINDOW": "1h",
	})
	session := adminSessionAs(t, baseURL, databaseURL, "first.admin@example.com")
	secret := usersWriteTokenSecret(t, session, baseURL)
	wantNoGraphErrors(t, graphAnswerAs(t, session, baseURL, fmt.Sprintf(invitationBody, "first@example.com")))

	wantInvitationLimitAnswer(t, graphAnswerByToken(t, secret, baseURL,
		`mutation { invite(email: "second@example.com", name: "Maria Perez") { delivered } }`))
}

func TestEachInvitationLimitSettingReachesItsLimiter(t *testing.T) {
	t.Parallel()

	tests := map[string]struct {
		setting     string
		body        string
		isPerTenant bool
	}{
		"invitations per inviter": {setting: "ALPHONE_INVITES_PER_INVITER", body: invitationBody},
		"invitations per tenant":  {setting: "ALPHONE_INVITES_PER_TENANT", body: invitationBody, isPerTenant: true},
		"resends per inviter":     {setting: "ALPHONE_INVITE_RESENDS_PER_INVITER", body: resendBody},
		"resends per tenant":      {setting: "ALPHONE_INVITE_RESENDS_PER_TENANT", body: resendBody, isPerTenant: true},
	}
	for testName, tc := range tests {
		t.Run(testName, func(t *testing.T) {
			t.Parallel()

			baseURL, databaseURL := startRunWithARelay(t, map[string]string{
				tc.setting:                    "1",
				"ALPHONE_INVITE_LIMIT_WINDOW": "1h",
			})
			firstSession := adminSessionAs(t, baseURL, databaseURL, "first.admin@example.com")
			secondSession := adminSessionAs(t, baseURL, databaseURL, "second.admin@example.com")
			wantNoGraphErrors(t, graphAnswerAs(t, firstSession, baseURL, fmt.Sprintf(tc.body, "first@example.com")))

			if tc.isPerTenant {
				wantInvitationLimitAnswer(t,
					graphAnswerAs(t, secondSession, baseURL, fmt.Sprintf(tc.body, "second@example.com")))
				return
			}
			wantInvitationLimitAnswer(t,
				graphAnswerAs(t, firstSession, baseURL, fmt.Sprintf(tc.body, "second@example.com")))
			wantNoGraphErrors(t, graphAnswerAs(t, secondSession, baseURL, fmt.Sprintf(tc.body, "third@example.com")))
		})
	}
}
