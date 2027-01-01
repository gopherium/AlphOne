// SPDX-License-Identifier: Elastic-2.0

package microsoft_test

import (
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
	"time"

	"github.com/gopherium/alphone/plugins/email/microsoft"
	"github.com/gopherium/alphone/plugins/email/microsoft/microsofttest"
	"github.com/gopherium/alphone/plugins/email/provider"
)

// tokenWithoutRoles is a token with the claims {"aud":"https://graph.example.com","idtyp":"app"} alone.
const tokenWithoutRoles = "eyJhbGciOiJub25lIn0" +
	".eyJhdWQiOiJodHRwczovL2dyYXBoLmV4YW1wbGUuY29tIiwiaWR0eXAiOiJhcHAifQ.c2lnbmF0dXJl"

// checkTimes checks the access to mailbox count times.
func checkTimes(t *testing.T, mailbox *microsoft.Mailbox, count int) {
	t.Helper()
	for range count {
		if err := mailbox.CheckAccess(t.Context()); err != nil {
			t.Fatalf("CheckAccess() = %v", err)
		}
	}
}

func TestOneTokenServesEveryCallUntilItNearsItsEnd(t *testing.T) {
	t.Parallel()

	server, mailbox := newServer(t)
	id := server.Deliver(mailboxAddress, microsofttest.Mail{Subject: "Opening hours"})

	checkTimes(t, mailbox, 2)
	raw, err := mailbox.Fetch(t.Context(), id)
	if err != nil {
		t.Fatalf("Fetch() = %v", err)
	}
	_ = raw.Close()

	if got := server.TokenRequests(); got != 1 {
		t.Errorf("tokens asked for = %d, want 1", got)
	}
}

func TestATokenThatWouldNotOutliveOneDownloadIsRenewedFirst(t *testing.T) {
	t.Parallel()

	for name, tc := range map[string]struct {
		lifetime time.Duration
		want     int
	}{
		"a token that ends within a download": {59 * time.Second, 4},
		"a token that lives longer":           {2 * time.Minute, 1},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			server, mailbox := newServer(t)
			server.SetTokenLifetime(tc.lifetime)

			checkTimes(t, mailbox, 2)

			if got := server.TokenRequests(); got != tc.want {
				t.Errorf("tokens asked for by 4 calls = %d, want %d", got, tc.want)
			}
		})
	}
}

func TestAnUnauthorizedAnswerRenewsTheTokenOnceThenReportsTheCredentials(t *testing.T) {
	t.Parallel()

	server, mailbox := newServer(t)
	checkTimes(t, mailbox, 1)

	server.EndTokens()
	checkTimes(t, mailbox, 1)
	if got := server.TokenRequests(); got != 2 {
		t.Errorf("tokens asked for = %d, want one more for the one that ended", got)
	}

	server.Reject(mailboxAddress, http.StatusUnauthorized, "InvalidAuthenticationToken")
	calls := server.Calls()
	err := mailbox.CheckAccess(t.Context())

	if !errors.Is(err, provider.ErrInvalidCredentials) {
		t.Errorf("CheckAccess() = %v, want %v", err, provider.ErrInvalidCredentials)
	}
	if got := server.Calls() - calls; got != 3 {
		t.Errorf("calls = %d, want the call, a new token and the call again", got)
	}
}

func TestAWrongSecretIsAskedOnce(t *testing.T) {
	t.Parallel()

	server, _ := newServer(t)
	credentials := credentialsOf(server)
	credentials.ClientSecret = "not-the-secret"
	mailbox := newClient(t, testConfig(t, server.GraphURL, server.LoginURL)).Mailbox(mailboxAddress, credentials)

	err := mailbox.CheckAccess(t.Context())

	answer, ok := errors.AsType[microsoft.Error](err)
	if !ok || !errors.Is(err, provider.ErrInvalidCredentials) || answer.Number != "AADSTS7000215" {
		t.Errorf("CheckAccess() = %v, want %v with the number of Microsoft", err, provider.ErrInvalidCredentials)
	}
	if got := server.Calls(); got != 1 {
		t.Errorf("calls = %d, want 1", got)
	}
}

func TestANewSecretNeverUsesTheTokenOfTheOldOne(t *testing.T) {
	t.Parallel()

	server, _ := newServer(t)
	client := newClient(t, testConfig(t, server.GraphURL, server.LoginURL))
	credentials := credentialsOf(server)
	checkTimes(t, client.Mailbox(mailboxAddress, credentials), 1)

	credentials.ClientSecret = "not-the-secret"
	err := client.Mailbox(mailboxAddress, credentials).CheckAccess(t.Context())

	if !errors.Is(err, provider.ErrInvalidCredentials) {
		t.Errorf("CheckAccess() with another secret = %v, want %v", err, provider.ErrInvalidCredentials)
	}
}

func TestTheTokenCacheHoldsNoMoreThanItsSize(t *testing.T) {
	t.Parallel()

	tenantIDs := make(chan string, 10)
	mux := http.NewServeMux()
	mux.HandleFunc("POST /{tenant}/oauth2/v2.0/token", func(w http.ResponseWriter, r *http.Request) {
		tenantIDs <- r.PathValue("tenant")
		grantToken(w, r)
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, _ *http.Request) { answerPage(w, "nextLink", "") })
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	cfg := testConfig(t, server.URL, server.URL)
	cfg.TokenCacheSize = 1
	client := newClient(t, cfg)

	for _, tenantID := range []string{"first", "first", "second", "first"} {
		checkTimes(t, client.Mailbox(mailboxAddress, microsoft.Credentials{TenantID: tenantID}), 1)
	}

	close(tenantIDs)
	var got []string
	for tenantID := range tenantIDs {
		got = append(got, tenantID)
	}
	if want := []string{"first", "second", "first"}; !slices.Equal(got, want) {
		t.Errorf("tokens asked for = %q, want %q", got, want)
	}
}

func TestATokenWithoutRolesIsTaken(t *testing.T) {
	t.Parallel()

	authorizations := make(chan string, 2)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"token_type":"Bearer","expires_in":3600,"access_token":"`+tokenWithoutRoles+`"}`)
			return
		}
		authorizations <- r.Header.Get("Authorization")
		answerPage(w, "nextLink", "")
	}))
	t.Cleanup(server.Close)

	client := newClient(t, testConfig(t, server.URL, server.URL))
	checkTimes(t, client.Mailbox(mailboxAddress, microsoft.Credentials{}), 1)

	if got := <-authorizations; got != "Bearer "+tokenWithoutRoles {
		t.Errorf("Authorization = %q, want the token as it came", got)
	}
}

func TestTheScopeNamesTheHostOfTheGraphURL(t *testing.T) {
	t.Parallel()

	for graphURL, want := range map[string]string{
		"https://graph.example.com/v1.0":       "https://graph.example.com/.default",
		"https://graph.example.org:8443/v1.0/": "https://graph.example.org:8443/.default",
	} {
		scopes := make(chan string, 1)
		login := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			scopes <- r.PostFormValue("scope")
			w.WriteHeader(http.StatusBadRequest)
		}))
		t.Cleanup(login.Close)

		_ = newClient(t, testConfig(t, graphURL, login.URL)).Mailbox(mailboxAddress, microsoft.Credentials{}).
			CheckAccess(t.Context())

		if got := <-scopes; got != want {
			t.Errorf("scope for %s = %q, want %q", graphURL, got, want)
		}
	}
}
