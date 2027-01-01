// SPDX-License-Identifier: Elastic-2.0

package microsofttest_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/gopherium/alphone/plugins/email/microsoft/microsofttest"
)

// mailboxAddress is the address of the mailbox most tests read.
const mailboxAddress = "info@example.com"

// failureRecorder is a test that keeps the failures a server reports in place of failing.
type failureRecorder struct {
	testing.TB
	mu       sync.Mutex
	messages []string
}

// Errorf keeps one failure.
func (r *failureRecorder) Errorf(format string, args ...any) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.messages = append(r.messages, fmt.Sprintf(format, args...))
}

// failures returns the text of each failure so far.
func (r *failureRecorder) failures() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.Clone(r.messages)
}

// httpClient calls the servers over connections of its own, which no server of another test closes.
var httpClient = &http.Client{Transport: &http.Transport{}}

// answer is one answer of the server read whole.
type answer struct {
	status int
	header http.Header
	body   string
}

// send sends one request and returns its answer.
func send(t *testing.T, request *http.Request) answer {
	t.Helper()
	response, err := httpClient.Do(request)
	if err != nil {
		t.Fatalf("calling the server: %v", err)
	}
	defer func() { _ = response.Body.Close() }()
	body, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatalf("reading the answer: %v", err)
	}
	return answer{status: response.StatusCode, header: response.Header, body: string(body)}
}

// tokenRequest returns the request of a token, with changes laid over the values the server takes.
func tokenRequest(t *testing.T, server *microsofttest.Server, tenantID string, changes url.Values) *http.Request {
	t.Helper()
	form := url.Values{
		"client_id":     {microsofttest.ClientID},
		"client_secret": {server.ClientSecret()},
		"grant_type":    {"client_credentials"},
		"scope":         {strings.TrimSuffix(server.GraphURL, "/v1.0") + "/.default"},
	}
	for name, values := range changes {
		form[name] = values
	}
	target := server.LoginURL + "/" + tenantID + "/oauth2/v2.0/token"
	request, err := http.NewRequestWithContext(t.Context(), http.MethodPost, target, strings.NewReader(form.Encode()))
	if err != nil {
		t.Fatalf("building the token request: %v", err)
	}
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	return request
}

// signIn returns a token of the server.
func signIn(t *testing.T, server *microsofttest.Server) string {
	t.Helper()
	got := send(t, tokenRequest(t, server, microsofttest.TenantID, nil))
	var token struct {
		AccessToken string `json:"access_token"`
	}
	if err := json.Unmarshal([]byte(got.body), &token); err != nil || got.status != http.StatusOK {
		t.Fatalf("token answer = %d %s, want a token", got.status, got.body)
	}
	return token.AccessToken
}

// graphRequest returns a request of Microsoft Graph with every header the server asks for, two entries a page.
func graphRequest(t *testing.T, method, token, target string) *http.Request {
	t.Helper()
	request, err := http.NewRequestWithContext(t.Context(), method, target, nil)
	if err != nil {
		t.Fatalf("building the request: %v", err)
	}
	request.Header.Set("Authorization", "Bearer "+token)
	request.Header.Set("User-Agent", "Test/1")
	request.Header.Add("Prefer", `IdType="ImmutableId"`)
	request.Header.Add("Prefer", "odata.maxpagesize=2")
	return request
}

func TestTheServerRejectsAWrongSecret(t *testing.T) {
	t.Parallel()

	server := microsofttest.NewServer(t)
	endedSecret := server.ClientSecret()
	server.EndSecret()
	for name, tc := range map[string]struct {
		tenantID string
		changes  url.Values
		status   int
		error    string
		number   int
	}{
		"a secret nobody made": {
			microsofttest.TenantID, url.Values{"client_secret": {"wrong"}}, http.StatusUnauthorized, "invalid_client", 7000215,
		},
		"a secret that ended": {
			microsofttest.TenantID, url.Values{"client_secret": {endedSecret}},
			http.StatusUnauthorized, "invalid_client", 7000222,
		},
		"an unknown app": {
			microsofttest.TenantID, url.Values{"client_id": {"other"}}, http.StatusBadRequest, "unauthorized_client", 700016,
		},
		"an unknown organisation": {"other", nil, http.StatusBadRequest, "invalid_request", 90002},
		"another scope": {
			microsofttest.TenantID, url.Values{"scope": {"https://graph.example.com/.default"}},
			http.StatusBadRequest, "invalid_scope", 70011,
		},
	} {
		t.Run(name, func(t *testing.T) {
			got := send(t, tokenRequest(t, server, tc.tenantID, tc.changes))

			var body struct {
				Error      string `json:"error"`
				ErrorCodes []int  `json:"error_codes"`
			}
			if err := json.Unmarshal([]byte(got.body), &body); err != nil {
				t.Fatalf("reading %s: %v", got.body, err)
			}
			if got.status != tc.status || body.Error != tc.error || !slices.Equal(body.ErrorCodes, []int{tc.number}) {
				t.Errorf("answer = %d %s, want %d %s %d", got.status, got.body, tc.status, tc.error, tc.number)
			}
		})
	}
}

func TestTheServerFailsTheTestOnEveryCallThatIsNotARead(t *testing.T) {
	t.Parallel()

	for name, tc := range map[string]struct {
		method string
		path   string
		want   string
	}{
		"a write to a mail":    {http.MethodPatch, "/users/info@example.com/messages/some-id/$value", "PATCH"},
		"a new mail":           {http.MethodPost, "/users/info@example.com/mailFolders/inbox/messages", "POST"},
		"a deleted mail":       {http.MethodDelete, "/users/info@example.com/messages/some-id", "DELETE"},
		"a path nobody serves": {http.MethodGet, "/users/info@example.com/calendar", "GET"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			recorder := &failureRecorder{TB: t}
			server := microsofttest.NewServer(recorder)
			server.AddMailbox(mailboxAddress)

			got := send(t, graphRequest(t, tc.method, signIn(t, server), server.GraphURL+tc.path))

			if got.status != http.StatusMethodNotAllowed {
				t.Errorf("status = %d, want %d", got.status, http.StatusMethodNotAllowed)
			}
			if failures := recorder.failures(); len(failures) != 1 || !strings.Contains(failures[0], tc.want) {
				t.Errorf("failures = %q, want one that names %s", failures, tc.want)
			}
		})
	}
}

func TestTheServerFailsTheTestOnACallWithoutItsHeaders(t *testing.T) {
	t.Parallel()

	for name, changeHeader := range map[string]func(http.Header){
		"no immutable ids":   func(header http.Header) { header.Set("Prefer", "odata.maxpagesize=2") },
		"no page size":       func(header http.Header) { header.Set("Prefer", `IdType="ImmutableId"`) },
		"no user agent":      func(header http.Header) { header.Set("User-Agent", "") },
		"Go's own user name": func(header http.Header) { header.Del("User-Agent") },
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			recorder := &failureRecorder{TB: t}
			server := microsofttest.NewServer(recorder)
			server.AddMailbox(mailboxAddress)
			request := graphRequest(t, http.MethodGet, signIn(t, server),
				server.GraphURL+"/users/info@example.com/mailFolders/inbox/messages/delta?$select=id")
			changeHeader(request.Header)

			send(t, request)

			if failures := recorder.failures(); len(failures) != 1 {
				t.Errorf("failures = %q, want one", failures)
			}
		})
	}
}

func TestTheServerCountsItsCalls(t *testing.T) {
	t.Parallel()

	server := microsofttest.NewServer(t)
	server.AddMailbox(mailboxAddress)
	id := server.Deliver(mailboxAddress, microsofttest.Mail{Subject: "Opening hours"})
	if calls := server.Calls(); calls != 0 {
		t.Errorf("Calls() = %d before any call, want 0", calls)
	}
	token := signIn(t, server)

	send(t, graphRequest(t, http.MethodGet, token, server.GraphURL+"/users/info@example.com/messages/"+id+"/$value"))
	send(t, graphRequest(t, http.MethodGet, token, server.GraphURL+"/users/info@example.com/messages/"+id+"/$value"))

	if calls, tokens, downloads := server.Calls(), server.TokenRequests(), server.Downloads(); calls != 3 ||
		tokens != 1 || downloads != 2 {
		t.Errorf("counts = %d calls, %d tokens, %d downloads, want 3, 1 and 2", calls, tokens, downloads)
	}
}
