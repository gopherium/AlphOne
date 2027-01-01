// SPDX-License-Identifier: Elastic-2.0

package microsoft_test

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gopherium/alphone/plugins/email/microsoft"
	"github.com/gopherium/alphone/plugins/email/microsoft/microsofttest"
	"github.com/gopherium/alphone/plugins/email/provider"
)

// mailboxAddress is the address of the mailbox every test reads.
const mailboxAddress = "info@example.com"

// parseBaseURL returns the address text names.
func parseBaseURL(t *testing.T, text string) *url.URL {
	t.Helper()
	baseURL, err := microsoft.ParseBaseURL(text)
	if err != nil {
		t.Fatalf("ParseBaseURL() = %v", err)
	}
	return baseURL
}

// testConfig returns the configuration of a client that calls the given addresses.
func testConfig(t *testing.T, graphURL, loginURL string) microsoft.Config {
	t.Helper()
	return microsoft.Config{
		GraphURL: parseBaseURL(t, graphURL), LoginURL: parseBaseURL(t, loginURL),
		RequestTimeout: 10 * time.Second, DownloadTimeout: time.Minute,
		PageSize: 2, TokenCacheSize: 8,
	}
}

// newClient returns a client of cfg.
func newClient(t *testing.T, cfg microsoft.Config) *microsoft.Client {
	t.Helper()
	client, err := microsoft.NewClient(cfg)
	if err != nil {
		t.Fatalf("NewClient() = %v", err)
	}
	return client
}

// credentialsOf returns the credentials server takes now.
func credentialsOf(server *microsofttest.Server) microsoft.Credentials {
	return microsoft.Credentials{
		TenantID: microsofttest.TenantID, ClientID: microsofttest.ClientID, ClientSecret: server.ClientSecret(),
	}
}

// newServer returns a fake Microsoft 365 with one empty mailbox and a reader of it, two mails a page.
func newServer(t *testing.T) (*microsofttest.Server, *microsoft.Mailbox) {
	t.Helper()
	server := microsofttest.NewServer(t)
	server.AddMailbox(mailboxAddress)
	client := newClient(t, testConfig(t, server.GraphURL, server.LoginURL))
	return server, client.Mailbox(mailboxAddress, credentialsOf(server))
}

// stubMailbox returns the reader of a mailbox whose token is always granted and whose every other call graph answers.
func stubMailbox(t *testing.T, graph http.HandlerFunc) *microsoft.Mailbox {
	t.Helper()
	mux := http.NewServeMux()
	mux.HandleFunc("POST /{tenant}/oauth2/v2.0/token", grantToken)
	mux.HandleFunc("/", graph)
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	client := newClient(t, testConfig(t, server.URL+"/v1.0", server.URL))
	return client.Mailbox(mailboxAddress, microsoft.Credentials{TenantID: "tenant", ClientID: "app"})
}

// grantToken answers a request for a token with one that lives an hour.
func grantToken(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	_, _ = io.WriteString(w, `{"token_type":"Bearer","expires_in":3600,"access_token":"a-token"}`)
}

// answerPage answers a page with no entry and the given link.
func answerPage(w http.ResponseWriter, linkName, link string) {
	_, _ = fmt.Fprintf(w, `{"value":[],"@odata.%s":"%s"}`, linkName, link)
}

// readBody returns the whole of a raw mail and closes it.
func readBody(t *testing.T, raw io.ReadCloser) (string, error) {
	t.Helper()
	defer func() { _ = raw.Close() }()
	content, err := io.ReadAll(raw)
	return string(content), err
}

// callsOf returns each kind of call a reader makes.
func callsOf(mailbox *microsoft.Mailbox) map[string]func(ctx context.Context) error {
	return map[string]func(ctx context.Context) error{
		"a check": mailbox.CheckAccess,
		"a list": func(ctx context.Context) error {
			_, err := mailbox.List(ctx, "", time.Now().AddDate(0, 0, -30))
			return err
		},
		"a download": func(ctx context.Context) error {
			raw, err := mailbox.Fetch(ctx, "some-id")
			if err != nil {
				return err
			}
			return raw.Close()
		},
	}
}

func TestEveryGraphCallAsksForImmutableIDsThePageSizeAndNamesAlphOne(t *testing.T) {
	t.Parallel()

	var mu sync.Mutex
	var headers []http.Header
	mailbox := stubMailbox(t, func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		headers = append(headers, r.Header)
		answerPage(w, "nextLink", "http://"+r.Host+"/v1.0/next")
	})
	page, err := mailbox.List(t.Context(), "", time.Now())
	if err != nil {
		t.Fatalf("List() = %v", err)
	}
	if _, err := mailbox.List(t.Context(), page.Cursor, time.Now()); err != nil {
		t.Fatalf("List() of the next page = %v", err)
	}
	for name, call := range callsOf(mailbox) {
		if err := call(t.Context()); err != nil {
			t.Fatalf("%s = %v", name, err)
		}
	}

	want := slices.Repeat([]http.Header{{
		"Accept-Encoding": {"gzip"},
		"Authorization":   {"Bearer a-token"},
		"Prefer":          {`IdType="ImmutableId", odata.maxpagesize=2`},
		"User-Agent":      {"AlphOne-Email/1"},
	}}, 6)
	if !reflect.DeepEqual(headers, want) {
		t.Errorf("headers = %q, want those of two pages, two folders checked, a list and a download, %q", headers, want)
	}
}

func TestTheClientFollowsNoRedirect(t *testing.T) {
	t.Parallel()

	paths := make(chan string, 10)
	otherHost := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		paths <- r.URL.Path
	}))
	t.Cleanup(otherHost.Close)
	redirect := func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, otherHost.URL+r.URL.Path, http.StatusFound)
	}
	for name, call := range callsOf(stubMailbox(t, redirect)) {
		if err := call(t.Context()); err == nil {
			t.Errorf("%s went well behind a redirect, want an error", name)
		}
	}

	login := httptest.NewServer(http.HandlerFunc(redirect))
	t.Cleanup(login.Close)
	mailbox := newClient(t, testConfig(t, login.URL, login.URL)).Mailbox(mailboxAddress, microsoft.Credentials{})
	if err := mailbox.CheckAccess(t.Context()); !errors.Is(err, provider.ErrUnavailable) {
		t.Errorf("CheckAccess() with a redirected token = %v, want %v", err, provider.ErrUnavailable)
	}

	select {
	case path := <-paths:
		t.Errorf("the client went on to %s, want it to follow no redirect", path)
	default:
	}
}

// unreachableURL is the address of a port no server listens on.
const unreachableURL = "http://127.0.0.1:1"

func TestACallThatGetsNoAnswerNamesTheCauseAndNoMailbox(t *testing.T) {
	t.Parallel()

	login := httptest.NewServer(http.HandlerFunc(grantToken))
	t.Cleanup(login.Close)
	for name, loginURL := range map[string]string{"no Graph": login.URL, "no login": unreachableURL} {
		client := newClient(t, testConfig(t, unreachableURL, loginURL))
		for kind, call := range callsOf(client.Mailbox(mailboxAddress, microsoft.Credentials{TenantID: "tenant"})) {
			err := call(t.Context())

			if !errors.Is(err, provider.ErrUnavailable) {
				t.Fatalf("%s with %s = %v, want %v", kind, name, err, provider.ErrUnavailable)
			}
			if !strings.Contains(err.Error(), "connection refused") {
				t.Errorf("%s with %s = %q, want what the network answered", kind, name, err)
			}
			for _, hiddenText := range []string{"example.com", "http", "tenant"} {
				if strings.Contains(err.Error(), hiddenText) {
					t.Errorf("%s with %s = %q, want a text without %q", kind, name, err, hiddenText)
				}
			}
		}
	}
}

func TestParseBaseURLRejectsAnAddressMicrosoftCannotAnswerAt(t *testing.T) {
	t.Parallel()

	for text, want := range map[string]string{
		"graph.example.com/v1.0":            "must be an https address, or an http address on localhost",
		"ftp://graph.example.com":           "must be an https address, or an http address on localhost",
		"ftp://localhost":                   "must be an https address, or an http address on localhost",
		"https:///v1.0":                     "must be an https address, or an http address on localhost",
		"https://:443/v1.0":                 "must be an https address, or an http address on localhost",
		"https://graph.example.com:port":    "must be an https address, or an http address on localhost",
		"https://graph.example.com/%zz":     "must be an https address, or an http address on localhost",
		"http://graph.example.com/v1.0":     "must be an https address, or an http address on localhost",
		"http://localhost.example.com":      "must be an https address, or an http address on localhost",
		"http://192.0.2.7:4790":             "must be an https address, or an http address on localhost",
		"https://graph.example.com/v1.0?a=": "must carry no query or fragment",
		"https://graph.example.com/v1.0?":   "must carry no query or fragment",
		"https://graph.example.com/v1.0#a":  "must carry no query or fragment",
	} {
		_, err := microsoft.ParseBaseURL(text)

		if want = fmt.Sprintf("%s, got %q", want, text); err == nil || err.Error() != want {
			t.Errorf("ParseBaseURL(%q) error = %v, want %q", text, err, want)
		}
	}
}

func TestParseBaseURLTakesHTTPSAndPlainHTTPOnLocalhost(t *testing.T) {
	t.Parallel()

	for text, want := range map[string]string{
		"https://graph.example.com/v1.0": "https://graph.example.com/v1.0",
		"https://Graph.Example.com/V1.0": "https://graph.example.com/V1.0",
		"http://localhost:4790/v1.0":     "http://localhost:4790/v1.0",
		"http://Localhost:4790/v1.0":     "http://localhost:4790/v1.0",
		"http://127.0.0.1:4790/v1.0":     "http://127.0.0.1:4790/v1.0",
		"http://[::1]:4790/v1.0":         "http://[::1]:4790/v1.0",
	} {
		if baseURL, err := microsoft.ParseBaseURL(text); err != nil || baseURL.String() != want {
			t.Errorf("ParseBaseURL(%q) = %v, %v, want %s", text, baseURL, err, want)
		}
	}
}

func TestAnAddressMayEndWithASlash(t *testing.T) {
	t.Parallel()

	server, _ := newServer(t)
	client := newClient(t, testConfig(t, server.GraphURL+"/", server.LoginURL+"/"))

	if err := client.Mailbox(mailboxAddress, credentialsOf(server)).CheckAccess(t.Context()); err != nil {
		t.Errorf("CheckAccess() over addresses that end with a slash = %v, want nil", err)
	}
}

func TestNewClientRejectsACacheOfNoSize(t *testing.T) {
	t.Parallel()

	if _, err := microsoft.NewClient(microsoft.Config{}); err == nil {
		t.Error("NewClient() with no room for a token = nil, want an error")
	}
}
