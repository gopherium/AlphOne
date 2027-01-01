// SPDX-License-Identifier: Elastic-2.0

package microsoft

import (
	"context"
	"crypto/x509"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/gopherium/alphone/plugins/email/provider"
)

// roundTripper answers a request in place of a network.
type roundTripper func(*http.Request) (*http.Response, error)

// RoundTrip answers the request.
func (f roundTripper) RoundTrip(request *http.Request) (*http.Response, error) {
	return f(request)
}

// slowBody is a body whose one read takes a time, or lasts until the call ends for no time.
type slowBody struct {
	ctx     context.Context
	delay   time.Duration
	content *strings.Reader
}

// Read waits, then reads the content.
func (b *slowBody) Read(p []byte) (int, error) {
	var timer <-chan time.Time
	if b.delay > 0 {
		timer = time.After(b.delay)
	}
	select {
	case <-timer:
		return b.content.Read(p)
	case <-b.ctx.Done():
		return 0, b.ctx.Err()
	}
}

// Close does nothing.
func (b *slowBody) Close() error {
	return nil
}

// okResponse returns an answer with a body.
func okResponse(body io.ReadCloser) *http.Response {
	return &http.Response{StatusCode: http.StatusOK, Header: http.Header{}, Body: body}
}

// newTestClient returns a client of the server at baseURL, 30 seconds for an answer and 2 minutes for a download.
func newTestClient(t *testing.T, baseURL string) *Client {
	t.Helper()
	serverURL, err := ParseBaseURL(baseURL)
	if err != nil {
		t.Fatalf("ParseBaseURL() = %v", err)
	}
	client, err := NewClient(Config{
		GraphURL: serverURL.JoinPath("v1.0"), LoginURL: serverURL,
		RequestTimeout: 30 * time.Second, DownloadTimeout: 2 * time.Minute, PageSize: 2, TokenCacheSize: 1,
	})
	if err != nil {
		t.Fatalf("NewClient() = %v", err)
	}
	return client
}

// mailboxWithTransport returns the reader of a mailbox whose every request goes to transport.
func mailboxWithTransport(t *testing.T, transport roundTripper) *Mailbox {
	t.Helper()
	client := newTestClient(t, "https://graph.example.com")
	client.http.Transport = transport
	return client.Mailbox("info@example.com", Credentials{TenantID: "tenant", ClientID: "app", ClientSecret: "secret"})
}

// withToken answers a request for a token at once and every other request with graph.
func withToken(graph roundTripper) roundTripper {
	return func(request *http.Request) (*http.Response, error) {
		if request.Method == http.MethodPost {
			return okResponse(io.NopCloser(strings.NewReader(`{"access_token":"a-token","expires_in":3600}`))), nil
		}
		return graph(request)
	}
}

// answerNothing waits until the call ends.
func answerNothing(request *http.Request) (*http.Response, error) {
	<-request.Context().Done()
	return nil, request.Context().Err()
}

// answerSlowly answers at once with a body that takes delay, or never ends for no delay.
func answerSlowly(delay time.Duration) roundTripper {
	return func(request *http.Request) (*http.Response, error) {
		return okResponse(&slowBody{ctx: request.Context(), delay: delay, content: strings.NewReader("raw mail")}), nil
	}
}

// listFirstPage reads the first page.
func listFirstPage(ctx context.Context, mailbox *Mailbox) error {
	_, err := mailbox.List(ctx, "", time.Now())
	return err
}

// fetchMail reads one raw mail to its end.
func fetchMail(ctx context.Context, mailbox *Mailbox) error {
	raw, err := mailbox.Fetch(ctx, "some-id")
	if err != nil {
		return err
	}
	defer func() { _ = raw.Close() }()
	_, err = io.ReadAll(raw)
	return err
}

func TestAListEndsAtTheProviderTimeoutAndADownloadAtItsOwn(t *testing.T) {
	t.Parallel()

	for name, tc := range map[string]struct {
		transport     roundTripper
		call          func(context.Context, *Mailbox) error
		want          time.Duration
		isTimeout     bool
		isUnavailable bool
	}{
		"a list with no answer":      {withToken(answerNothing), listFirstPage, 30 * time.Second, true, true},
		"a list that never ends":     {withToken(answerSlowly(0)), listFirstPage, 30 * time.Second, true, true},
		"a token with no answer":     {answerNothing, fetchMail, 30 * time.Second, true, true},
		"a download with no answer":  {withToken(answerNothing), fetchMail, 30 * time.Second, true, false},
		"a download that never ends": {withToken(answerSlowly(0)), fetchMail, 2 * time.Minute, true, false},
		"a download slower than a list": {
			withToken(answerSlowly(50 * time.Second)), fetchMail, 100 * time.Second, false, false,
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			synctest.Test(t, func(t *testing.T) {
				start := time.Now()

				err := tc.call(t.Context(), mailboxWithTransport(t, tc.transport))

				if got := time.Since(start); got != tc.want {
					t.Errorf("the call took %s, want %s", got, tc.want)
				}
				if got := errors.Is(err, context.DeadlineExceeded); got != tc.isTimeout {
					t.Errorf("error = %v, a timeout %v, want %v", err, got, tc.isTimeout)
				}
				if got := errors.Is(err, provider.ErrUnavailable); got != tc.isUnavailable {
					t.Errorf("error = %v, unavailable %v, want %v", err, got, tc.isUnavailable)
				}
			})
		})
	}
}

// tlsMailbox returns the reader of a mailbox on a server that offers HTTP/2 and answers with graph past the token.
func tlsMailbox(t *testing.T, graph http.HandlerFunc) *Mailbox {
	t.Helper()
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"access_token":"a-token","expires_in":3600}`)
			return
		}
		graph(w, r)
	}))
	server.EnableHTTP2 = true
	server.StartTLS()
	t.Cleanup(server.Close)
	client := newTestClient(t, server.URL)
	rootCAs := x509.NewCertPool()
	rootCAs.AddCert(server.Certificate())
	client.http.Transport.(*http.Transport).TLSClientConfig.RootCAs = rootCAs
	return client.Mailbox("info@example.com", Credentials{TenantID: "tenant", ClientID: "app"})
}

func TestACallAfterOneThatHungGoesOverAnotherConnection(t *testing.T) {
	t.Parallel()

	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	var hungAddress atomic.Pointer[string]
	mailbox := tlsMailbox(t, func(w http.ResponseWriter, r *http.Request) {
		if hungAddress.CompareAndSwap(nil, &r.RemoteAddr) {
			cancel()
		}
		if *hungAddress.Load() == r.RemoteAddr {
			<-r.Context().Done()
			return
		}
		_, _ = io.WriteString(w, `{"value":[],"@odata.nextLink":"https://`+r.Host+`/v1.0/next"}`)
	})
	if err := listFirstPage(ctx, mailbox); !errors.Is(err, context.Canceled) {
		t.Fatalf("List() over the connection that hangs = %v, want %v", err, context.Canceled)
	}

	if err := listFirstPage(t.Context(), mailbox); err != nil {
		t.Errorf("the next List() = %v, want an answer over another connection", err)
	}
}

func TestACallAfterAServiceThatIsDownGoesOverAnotherConnection(t *testing.T) {
	t.Parallel()

	clientAddresses := make(chan string, 2)
	mailbox := tlsMailbox(t, func(w http.ResponseWriter, r *http.Request) {
		clientAddresses <- r.RemoteAddr
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = io.WriteString(w, `{"error":{"code":"ServiceUnavailable"}}`)
	})
	for range 2 {
		if err := listFirstPage(t.Context(), mailbox); !errors.Is(err, provider.ErrUnavailable) {
			t.Fatalf("List() = %v, want %v", err, provider.ErrUnavailable)
		}
	}

	if firstAddress := <-clientAddresses; <-clientAddresses == firstAddress {
		t.Errorf("both calls came from %s, want another connection after the 503", firstAddress)
	}
}

func TestACallItsCallerEndsReportsTheCauseOfTheCaller(t *testing.T) {
	t.Parallel()

	errStop := errors.New("the server stops")
	for name, tc := range map[string]struct {
		transport roundTripper
		call      func(context.Context, *Mailbox) error
	}{
		"a token":                {answerNothing, listFirstPage},
		"a list":                 {withToken(answerNothing), listFirstPage},
		"the body of a list":     {withToken(answerSlowly(0)), listFirstPage},
		"a download":             {withToken(answerNothing), fetchMail},
		"the body of a download": {withToken(answerSlowly(0)), fetchMail},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			synctest.Test(t, func(t *testing.T) {
				ctx, cancel := context.WithCancelCause(t.Context())
				time.AfterFunc(time.Second, func() { cancel(errStop) })

				err := tc.call(ctx, mailboxWithTransport(t, tc.transport))

				if !errors.Is(err, errStop) || errors.Is(err, provider.ErrUnavailable) {
					t.Errorf("error = %v, want %v and no fault of the provider", err, errStop)
				}
			})
		})
	}
}
