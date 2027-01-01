// SPDX-License-Identifier: Elastic-2.0

// Package microsoft reads the mailboxes of Microsoft 365 through Microsoft Graph and changes nothing in them.
package microsoft

import (
	"cmp"
	"context"
	"crypto/tls"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	lru "github.com/hashicorp/golang-lru/v2"
	"golang.org/x/oauth2"
)

// userAgent names the reader to Microsoft.
const userAgent = "AlphOne-Email/1"

// Config holds the addresses a Client calls and the bounds it keeps.
type Config struct {
	// GraphURL is the address of Microsoft Graph with its version, such as https://graph.microsoft.com/v1.0.
	GraphURL *url.URL
	// LoginURL is the address that gives tokens, such as https://login.microsoftonline.com.
	LoginURL *url.URL
	// RequestTimeout bounds one list, one request for a token and the wait for the first byte of a download.
	RequestTimeout time.Duration
	// DownloadTimeout bounds one whole download.
	DownloadTimeout time.Duration
	// PageSize is the most mails to ask for on one page, unless one second brought more.
	PageSize int
	// TokenCacheSize is the most tokens in memory, one for each organisation, app and secret.
	TokenCacheSize int
}

// Client calls Microsoft Graph for any number of mailboxes, safe for concurrent use.
type Client struct {
	// cfg holds the addresses and the bounds of each call.
	cfg Config
	// http sends every request.
	http *http.Client
	// tokens are the tokens in use.
	tokens *lru.Cache[tokenKey, *oauth2.Token]
}

// call is one read of Microsoft Graph.
type call struct {
	// op is what the call is for, in the text of its errors.
	op string
	// url is where the call goes.
	url *url.URL
	// timeoutErr is the error of a call that ran out of time.
	timeoutErr error
	// faultOf returns the provider error an answer that is no success stands for.
	faultOf func(answer Error) error
}

// NewClient returns a client of cfg, an error for a cache of no size.
func NewClient(cfg Config) (*Client, error) {
	tokens, err := lru.New[tokenKey, *oauth2.Token](cfg.TokenCacheSize)
	if err != nil {
		return nil, fmt.Errorf("microsoft: make the token cache: %w", err)
	}
	client := &http.Client{Transport: newTransport(), CheckRedirect: rejectRedirect}
	return &Client{cfg: cfg, http: client, tokens: tokens}, nil
}

// newTransport returns a pool of connections that each carry one call at a time and end with a call that is cut.
func newTransport() *http.Transport {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Protocols = new(http.Protocols)
	transport.Protocols.SetHTTP1(true)
	transport.TLSClientConfig = &tls.Config{NextProtos: []string{"http/1.1"}}
	return transport
}

// rejectRedirect keeps a client from following a redirect, whose answer it returns as it came.
func rejectRedirect(*http.Request, []*http.Request) error {
	return http.ErrUseLastResponse
}

// ParseBaseURL returns the address of a server that text names, an error for one no secret may go to.
func ParseBaseURL(text string) (*url.URL, error) {
	baseURL, err := url.Parse(text)
	if err != nil || !isSecureAddress(baseURL) {
		return nil, fmt.Errorf("must be an https address, or an http address on localhost, got %q", text)
	}
	if strings.ContainsAny(text, "?#") {
		return nil, fmt.Errorf("must carry no query or fragment, got %q", text)
	}
	baseURL.Host, baseURL.Path = strings.ToLower(baseURL.Host), cmp.Or(baseURL.Path, "/")
	return baseURL, nil
}

// isSecureAddress reports whether u is an https address with a host, or an http address on this computer.
func isSecureAddress(u *url.URL) bool {
	return u.Scheme == "https" && u.Hostname() != "" || u.Scheme == "http" && isLoopbackHost(u.Hostname())
}

// isLoopbackHost reports whether host names this computer.
func isLoopbackHost(host string) bool {
	return strings.EqualFold(host, "localhost") || net.ParseIP(host).IsLoopback()
}

// isSameOrigin reports whether a and b share their scheme and their host.
func isSameOrigin(a, b *url.URL) bool {
	return a.Scheme == b.Scheme && strings.EqualFold(a.Host, b.Host)
}

// Mailbox returns the reader of the mailbox at address, signed in with credentials.
func (c *Client) Mailbox(address string, credentials Credentials) *Mailbox {
	return &Mailbox{client: c, address: address, credentials: credentials}
}

// parseLink returns the address link names, false for one that leaves Microsoft Graph.
func (c *Client) parseLink(link string) (*url.URL, bool) {
	linkURL, err := url.Parse(link)
	if err != nil || !isSameOrigin(linkURL, c.cfg.GraphURL) {
		return nil, false
	}
	return linkURL, true
}

// leavesGraph reports whether link, empty for none, leads away from Microsoft Graph.
func (c *Client) leavesGraph(link string) bool {
	_, ok := c.parseLink(link)
	return link != "" && !ok
}

// open returns the answer of a call, sent again with a new token after a 401, and drops idle connections after a 503.
func (c *Client) open(ctx context.Context, credentials Credentials, call call) (*http.Response, error) {
	response, err := c.send(ctx, credentials, call)
	if err == nil && response.StatusCode == http.StatusUnauthorized {
		_ = response.Body.Close()
		c.tokens.Remove(credentials.tokenKey())
		response, err = c.send(ctx, credentials, call)
	}
	if err != nil {
		return nil, err
	}
	if response.StatusCode != http.StatusOK {
		answer := statusError(call.op, response)
		_ = response.Body.Close()
		if answer.Status == http.StatusServiceUnavailable {
			c.http.CloseIdleConnections()
		}
		answer.Err = call.faultOf(answer)
		return nil, answer
	}
	return response, nil
}

// send sends a call once and returns its answer, whatever its status.
func (c *Client) send(ctx context.Context, credentials Credentials, call call) (*http.Response, error) {
	token, err := c.token(ctx, credentials)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancelCause(ctx)
	firstByteTimer := time.AfterFunc(c.cfg.RequestTimeout, func() { cancel(call.timeoutErr) })
	defer firstByteTimer.Stop()
	request := (&http.Request{Method: http.MethodGet, URL: call.url, Header: http.Header{
		"Prefer":     {fmt.Sprintf(`IdType="ImmutableId", odata.maxpagesize=%d`, c.cfg.PageSize)},
		"User-Agent": {userAgent},
	}}).WithContext(ctx)
	token.SetAuthHeader(request)
	response, err := c.http.Do(request)
	if err != nil {
		return nil, callError(ctx, call.op, networkFault(err))
	}
	return response, nil
}
