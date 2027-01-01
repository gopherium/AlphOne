// SPDX-License-Identifier: Elastic-2.0

package microsoft

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"golang.org/x/oauth2"

	"github.com/gopherium/alphone/plugins/email/provider"
)

// errorResponse returns an answer of Microsoft Graph with a status, an error code and headers.
func errorResponse(status int, code string, header http.Header) *http.Response {
	body := `{"error":{"code":"` + code + `","message":"The requested user 'info@example.com' is invalid.",` +
		`"innererror":{"message":"See https://graph.example.com/users/info@example.com"}}}`
	return &http.Response{StatusCode: status, Header: header, Body: io.NopCloser(strings.NewReader(body))}
}

// retrieveError returns the error oauth2 gives for an answer to a request for a token.
func retrieveError(status int, code, body string, header http.Header) error {
	return &oauth2.RetrieveError{
		Response:  &http.Response{StatusCode: status, Header: header},
		Body:      []byte(body),
		ErrorCode: code,
	}
}

func TestStatusErrorNamesEachFault(t *testing.T) {
	t.Parallel()

	for name, tc := range map[string]struct {
		status int
		code   string
		want   error
	}{
		"a rejected token":         {http.StatusUnauthorized, "InvalidAuthenticationToken", provider.ErrInvalidCredentials},
		"no right":                 {http.StatusForbidden, "ErrorAccessDenied", provider.ErrAccessDenied},
		"an unknown user":          {http.StatusNotFound, "ErrorInvalidUser", provider.ErrMailboxNotFound},
		"a mailbox that is gone":   {http.StatusNotFound, "MailboxNotEnabledForRESTAPI", provider.ErrMailboxNotFound},
		"a mailbox somewhere else": {http.StatusNotFound, "MailboxNotSupportedForRESTAPI", provider.ErrMailboxNotFound},
		"a 404 with another code":  {http.StatusNotFound, "ErrorFolderNotFound", provider.ErrUnavailable},
		"a pause":                  {http.StatusTooManyRequests, "ApplicationThrottled", provider.ThrottledError{}},
		"a fault inside Microsoft": {http.StatusInternalServerError, "ErrorInternalServerError", provider.ErrUnavailable},
		"a service that is down":   {http.StatusServiceUnavailable, "ServiceUnavailable", provider.ErrUnavailable},
		"a gateway out of time":    {http.StatusGatewayTimeout, "", provider.ErrUnavailable},
		"a redirect":               {http.StatusFound, "", provider.ErrUnavailable},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			header := http.Header{"Request-Id": {"request-1"}}
			err := statusError("read the inbox", errorResponse(tc.status, tc.code, header))

			if !errors.Is(err, tc.want) {
				t.Errorf("statusError() = %v, want it to be %v", err, tc.want)
			}
			if err.Status != tc.status || err.Code != tc.code || err.RequestID != "request-1" {
				t.Errorf("statusError() = %+v, want the status %d, the code %q and the request id", err, tc.status, tc.code)
			}
		})
	}
}

func TestStatusErrorReadsTheRetryAfterInSecondsAndAsADate(t *testing.T) {
	t.Parallel()

	const (
		status     = http.StatusTooManyRequests
		answerDate = "Wed, 30 Dec 2026 00:00:13 GMT"
	)
	for name, tc := range map[string]struct {
		status     int
		retryAfter string
		date       string
		want       time.Duration
	}{
		"seconds":                       {status, "7", answerDate, 7 * time.Second},
		"seconds of a service down":     {http.StatusServiceUnavailable, "120", "", 2 * time.Minute},
		"zero":                          {status, "0", answerDate, 0},
		"less than zero":                {status, "-5", answerDate, 0},
		"more seconds than time counts": {status, "9223372036854775807", answerDate, maxPause},
		"a date":                        {status, "Wed, 30 Dec 2026 00:01:13 GMT", answerDate, time.Minute},
		"a date gone by":                {status, "Tue, 29 Dec 2026 00:00:13 GMT", answerDate, 0},
		"a date far ahead":              {status, "Fri, 30 Dec 2326 00:00:13 GMT", answerDate, math.MaxInt64},
		"a date with no Date beside it": {status, "Wed, 30 Dec 2026 00:01:13 GMT", "", 0},
		"a text":                        {status, "soon", answerDate, 0},
		"nothing":                       {status, "", answerDate, 0},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			header := http.Header{}
			header.Set("Retry-After", tc.retryAfter)
			header.Set("Date", tc.date)

			err := statusError("read the inbox", errorResponse(tc.status, "ApplicationThrottled", header))

			throttled, ok := errors.AsType[provider.ThrottledError](err)
			if !ok || throttled.RetryAfter != tc.want {
				t.Errorf("statusError() = %v, want a pause of %s", err, tc.want)
			}
		})
	}
}

func TestTokenErrorDecidesOnTheErrorFieldAndNotOnTheNumber(t *testing.T) {
	t.Parallel()

	for name, tc := range map[string]struct {
		status int
		code   string
		header http.Header
		want   error
	}{
		"a wrong secret":             {http.StatusUnauthorized, "invalid_client", nil, provider.ErrInvalidCredentials},
		"an app of nobody":           {http.StatusBadRequest, "unauthorized_client", nil, provider.ErrInvalidCredentials},
		"an error nobody wrote down": {http.StatusBadRequest, "something_new", nil, provider.ErrInvalidCredentials},
		"a bad moment":               {http.StatusBadRequest, "temporarily_unavailable", nil, provider.ErrUnavailable},
		"a fault inside Microsoft":   {http.StatusBadRequest, "server_error", nil, provider.ErrUnavailable},
		"a server that is down":      {http.StatusBadGateway, "invalid_client", nil, provider.ErrUnavailable},
		"an answer with no error":    {http.StatusNotFound, "", nil, provider.ErrUnavailable},
		"a pause": {
			http.StatusTooManyRequests, "invalid_client", http.Header{"Retry-After": {"60"}},
			provider.ThrottledError{RetryAfter: time.Minute},
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			body := `{"error":"` + tc.code + `","error_codes":[7000215],"trace_id":"trace-1"}`
			err := tokenError(t.Context(), retrieveError(tc.status, tc.code, body, tc.header))

			if !errors.Is(err, tc.want) {
				t.Errorf("tokenError() = %v, want it to be %v", err, tc.want)
			}
			answer, ok := errors.AsType[Error](err)
			if !ok || answer.Code != tc.code || answer.Number != "AADSTS7000215" || answer.RequestID != "trace-1" {
				t.Errorf("tokenError() = %+v, want the code %q, the number and the trace id", answer, tc.code)
			}
		})
	}
}

func TestTokenErrorNamesNoNumberWhenTheAnswerHoldsNone(t *testing.T) {
	t.Parallel()

	err := tokenError(t.Context(), retrieveError(http.StatusBadGateway, "", "<html>Bad gateway</html>", nil))

	if answer, ok := errors.AsType[Error](err); !ok || answer.Number != "" || answer.RequestID != "" {
		t.Errorf("tokenError() = %+v, want no number and no request id", answer)
	}
}

func TestNoErrorTextHoldsAnAddressOrALink(t *testing.T) {
	t.Parallel()

	endedCtx, cancel := context.WithCancel(t.Context())
	cancel()
	dialError := errors.New(`Get "https://graph.example.com/users/info@example.com": dial tcp: i/o timeout`)
	lookupError := &url.Error{Op: "Post", URL: "https://login.example.com/info@example.com", Err: &net.OpError{
		Op: "dial", Net: "tcp", Err: &net.DNSError{Err: "no such host", Name: "login.example.com", IsNotFound: true},
	}}
	certificateError := &url.Error{Op: "Post", URL: "https://login.example.com/info@example.com",
		Err: &tls.CertificateVerificationError{Err: x509.UnknownAuthorityError{}}}
	body := `{"error":"invalid_client","error_codes":[7000215],"trace_id":"trace-1",` +
		`"error_description":"AADSTS7000215: Invalid client secret for info@example.com, see https://example.com"}`
	header := http.Header{"Request-Id": {"request-1"}}
	for name, tc := range map[string]struct {
		err  error
		want string
	}{
		"an answer": {
			statusError("read the inbox", errorResponse(http.StatusNotFound, "ErrorInvalidUser", header)),
			"microsoft: read the inbox: status 404 ErrorInvalidUser, request request-1",
		},
		"an answer with no code": {
			statusError("read the inbox", errorResponse(http.StatusBadGateway, "", nil)),
			"microsoft: read the inbox: status 502",
		},
		"a rejected secret": {
			tokenError(t.Context(), retrieveError(http.StatusUnauthorized, "invalid_client", body, nil)),
			"microsoft: ask for a token: status 401 invalid_client AADSTS7000215, request trace-1",
		},
		"no answer to a request for a token": {
			tokenError(t.Context(), dialError),
			"microsoft: ask for a token: provider: the provider does not answer",
		},
		"a name nobody knows": {
			tokenError(t.Context(), lookupError),
			"microsoft: ask for a token: provider: the provider does not answer: " +
				"dial tcp: lookup login.example.com: no such host",
		},
		"a certificate nobody trusts": {
			tokenError(t.Context(), certificateError),
			"microsoft: ask for a token: provider: the provider does not answer: " +
				"tls: failed to verify certificate: x509: certificate signed by unknown authority",
		},
		"a caller that left": {tokenError(endedCtx, lookupError), "microsoft: ask for a token: context canceled"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			if got := tc.err.Error(); got != tc.want {
				t.Errorf("Error() = %q, want %q", got, tc.want)
			}
		})
	}
}
