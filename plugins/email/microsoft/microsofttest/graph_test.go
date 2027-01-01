// SPDX-License-Identifier: Elastic-2.0

package microsofttest_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/mail"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gopherium/alphone/plugins/email/microsoft/microsofttest"
)

// Fatalf keeps one failure and ends the goroutine, as a test does.
func (r *failureRecorder) Fatalf(format string, args ...any) {
	r.Errorf(format, args...)
	runtime.Goexit()
}

// downloadURL returns the address of the raw mail id names.
func downloadURL(server *microsofttest.Server, id string) string {
	return server.GraphURL + "/users/info@example.com/messages/" + id + "/$value"
}

func TestTheServerAnswersARawMail(t *testing.T) {
	t.Parallel()

	server := microsofttest.NewServer(t)
	server.AddMailbox(mailboxAddress)
	sample := microsofttest.Mail{
		From: "maria.perez@example.com", ReplyTo: []string{"answers@example.com"},
		To: []string{mailboxAddress, "sales@example.com"}, Cc: []string{"copy@example.com"},
		Bcc: []string{"hidden@example.com"}, Subject: "Lamp in the café",
		Text: "Hello,\nis it in stock?", ReceivedAt: time.Date(2026, time.November, 2, 9, 0, 0, 0, time.UTC),
	}
	token := signIn(t, server)
	for name, tc := range map[string]struct {
		id  string
		bcc string
	}{
		"in the inbox":     {server.Deliver(mailboxAddress, sample), ""},
		"in the sent mail": {server.Send(mailboxAddress, sample), "hidden@example.com"},
	} {
		t.Run(name, func(t *testing.T) {
			got := send(t, graphRequest(t, http.MethodGet, token, downloadURL(server, tc.id)))

			message, err := mail.ReadMessage(strings.NewReader(got.body))
			if err != nil {
				t.Fatalf("reading %q: %v", got.body, err)
			}
			for header, want := range map[string]string{
				"From": "maria.perez@example.com", "Reply-To": "answers@example.com",
				"To": "info@example.com, sales@example.com", "Cc": "copy@example.com", "Bcc": tc.bcc,
				"Subject": "=?utf-8?q?Lamp_in_the_caf=C3=A9?=", "Date": "Mon, 02 Nov 2026 09:00:00 +0000",
			} {
				if value := message.Header.Get(header); value != want {
					t.Errorf("%s = %q, want %q", header, value, want)
				}
			}
			body, _ := io.ReadAll(message.Body)
			if string(body) != "Hello,\r\nis it in stock?\r\n" || message.Header.Get("Message-ID") == "" {
				t.Errorf("body = %q with the Message-ID %q, want the text and an id",
					body, message.Header.Get("Message-ID"))
			}
		})
	}
}

func TestTheServerFailsAsManyDownloadsAsItIsTold(t *testing.T) {
	t.Parallel()

	server := microsofttest.NewServer(t)
	server.AddMailbox(mailboxAddress)
	id := server.Deliver(mailboxAddress, microsofttest.Mail{Subject: "Opening hours"})
	server.FailDownloads(id, 2)
	token := signIn(t, server)

	for _, want := range []int{http.StatusInternalServerError, http.StatusInternalServerError, http.StatusOK} {
		if got := send(t, graphRequest(t, http.MethodGet, token, downloadURL(server, id))); got.status != want {
			t.Errorf("status = %d, want %d", got.status, want)
		}
	}
}

func TestTheServerHoldsADownloadOpen(t *testing.T) {
	t.Parallel()

	server := microsofttest.NewServer(t)
	server.AddMailbox(mailboxAddress)
	id := server.Deliver(mailboxAddress, microsofttest.Mail{Subject: "Opening hours"})
	server.HangDownloads(id)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()

	response, err := httpClient.Do(
		graphRequest(t, http.MethodGet, signIn(t, server), downloadURL(server, id)).WithContext(ctx))
	if err != nil {
		t.Fatalf("opening the download: %v", err)
	}
	defer func() { _ = response.Body.Close() }()
	firstBytes := make([]byte, 4)
	if _, err := io.ReadFull(response.Body, firstBytes); err != nil || response.StatusCode != http.StatusOK {
		t.Fatalf("start of the download = %d %q, %v, want its first bytes", response.StatusCode, firstBytes, err)
	}
	readErrs := make(chan error, 1)
	go func() {
		_, err := io.ReadAll(response.Body)
		readErrs <- err
	}()
	signIn(t, server)
	if len(readErrs) != 0 {
		t.Fatalf("the download ended with %v, want it open while the server answers other calls", <-readErrs)
	}
	cancel()
	if err := <-readErrs; !errors.Is(err, context.Canceled) {
		t.Errorf("the download ended with %v, want it open until the caller left", err)
	}
}

func TestAClosedServerCutsTheDownloadsItHoldsOpen(t *testing.T) {
	t.Parallel()

	var response *http.Response
	t.Run("a server with an open download", func(t *testing.T) {
		server := microsofttest.NewServer(t)
		server.AddMailbox(mailboxAddress)
		id := server.Deliver(mailboxAddress, microsofttest.Mail{Subject: "Opening hours"})
		server.HangDownloads(id)
		request := graphRequest(t, http.MethodGet, signIn(t, server), downloadURL(server, id))
		var err error
		if response, err = httpClient.Do(request.WithContext(context.WithoutCancel(t.Context()))); err != nil {
			t.Fatalf("opening the download: %v", err)
		}
	})
	defer func() { _ = response.Body.Close() }()

	if _, err := io.ReadAll(response.Body); err == nil {
		t.Error("the download ended whole, want it cut")
	}
}

func TestTheServerAnswersWhatATestSetsForAMailbox(t *testing.T) {
	t.Parallel()

	for name, tc := range map[string]struct {
		configure  func(server *microsofttest.Server)
		status     int
		code       string
		retryAfter string
	}{
		"a denied mailbox": {
			func(server *microsofttest.Server) { server.Deny(mailboxAddress) },
			http.StatusForbidden, "ErrorAccessDenied", "",
		},
		"a pause": {
			func(server *microsofttest.Server) { server.Throttle(mailboxAddress, time.Hour) },
			http.StatusTooManyRequests, "ApplicationThrottled", "3600",
		},
		"an error of its own": {
			func(server *microsofttest.Server) {
				server.Reject(mailboxAddress, http.StatusServiceUnavailable, "ServiceUnavailable")
			},
			http.StatusServiceUnavailable, "ServiceUnavailable", "",
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			server := microsofttest.NewServer(t)
			server.AddMailbox("Info@Example.com")
			token := signIn(t, server)
			target := server.GraphURL + "/users/info@example.com/mailFolders/inbox/messages?$top=1&$select=id"

			tc.configure(server)
			got := send(t, graphRequest(t, http.MethodGet, token, target))
			server.Allow(mailboxAddress)
			afterAllow := send(t, graphRequest(t, http.MethodGet, token, target))

			if got.status != tc.status || !strings.Contains(got.body, `"code":"`+tc.code+`"`) ||
				got.header.Get("Retry-After") != tc.retryAfter {
				t.Errorf("answer = %d %s, Retry-After %q, want %d %s %q",
					got.status, got.body, got.header.Get("Retry-After"), tc.status, tc.code, tc.retryAfter)
			}
			if afterAllow.status != http.StatusOK {
				t.Errorf("status after Allow = %d, want 200", afterAllow.status)
			}
		})
	}
}

func TestTheServerRejectsWhatItDoesNotKnow(t *testing.T) {
	t.Parallel()

	server := microsofttest.NewServer(t)
	server.AddMailbox(mailboxAddress)
	server.AddMailbox("hello@example.com")
	otherID := server.Deliver("hello@example.com", microsofttest.Mail{Subject: "Opening hours"})
	endedToken := signIn(t, server)
	server.EndTokens()
	token := signIn(t, server)
	for name, tc := range map[string]struct {
		token  string
		target string
		status int
		code   string
	}{
		"a token that ended": {
			endedToken, downloadURL(server, otherID), http.StatusUnauthorized, "InvalidAuthenticationToken",
		},
		"a mailbox nobody added": {
			token, server.GraphURL + "/users/nobody@example.com/mailFolders/inbox/messages",
			http.StatusNotFound, "ErrorInvalidUser",
		},
		"a mail nobody delivered": {
			token, downloadURL(server, "other"), http.StatusNotFound, "ErrorItemNotFound",
		},
		"a mail of another mailbox": {
			token, downloadURL(server, otherID), http.StatusNotFound, "ErrorItemNotFound",
		},
	} {
		t.Run(name, func(t *testing.T) {
			got := send(t, graphRequest(t, http.MethodGet, tc.token, tc.target))

			if got.status != tc.status || !strings.Contains(got.body, `"code":"`+tc.code+`"`) {
				t.Errorf("answer = %d %s, want %d %s", got.status, got.body, tc.status, tc.code)
			}
		})
	}
}

func TestTheServerSaysHowLongATokenLives(t *testing.T) {
	t.Parallel()

	server := microsofttest.NewServer(t)
	server.SetTokenLifetime(90 * time.Second)

	got := send(t, tokenRequest(t, server, microsofttest.TenantID, nil))

	var token struct {
		ExpiresIn int `json:"expires_in"`
	}
	if err := json.Unmarshal([]byte(got.body), &token); err != nil || token.ExpiresIn != 90 {
		t.Errorf("answer = %s, %v, want a life of 90 seconds", got.body, err)
	}
}

func TestTheServerEndsATestThatNamesNothingItHolds(t *testing.T) {
	t.Parallel()

	for name, configure := range map[string]func(server *microsofttest.Server){
		"a mailbox": func(server *microsofttest.Server) { server.Deny("nobody@example.com") },
		"a mail":    func(server *microsofttest.Server) { server.HangDownloads("other") },
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			recorder := &failureRecorder{TB: t}
			server := microsofttest.NewServer(recorder)

			var wg sync.WaitGroup
			wg.Go(func() { configure(server) })
			wg.Wait()

			if failures := recorder.failures(); len(failures) != 1 {
				t.Errorf("failures = %q, want one", failures)
			}
		})
	}
}
