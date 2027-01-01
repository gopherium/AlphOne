// SPDX-License-Identifier: Elastic-2.0

package microsoft

import (
	"cmp"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net"
	"net/http"
	"strconv"
	"time"

	"golang.org/x/oauth2"

	"github.com/gopherium/alphone/plugins/email/provider"
)

// maxPause is the longest pause a time.Duration holds in whole seconds.
const maxPause = math.MaxInt64 / time.Second * time.Second

var (
	// errTimeout reports a call that got no whole answer in time.
	errTimeout = fmt.Errorf("%w: %w", provider.ErrUnavailable, context.DeadlineExceeded)
	// errInvalidPage reports a page that broke off or is no page.
	errInvalidPage = fmt.Errorf("the answer does not read as a page: %w", provider.ErrUnavailable)
	// errTruncated reports a raw mail that broke off.
	errTruncated = errors.New("the answer broke off")
)

// statusFaults are the provider errors by status, for the statuses that stand for one.
var statusFaults = map[int]error{
	http.StatusUnauthorized: provider.ErrInvalidCredentials,
	http.StatusForbidden:    provider.ErrAccessDenied,
}

// codeFaults are the provider errors by the error code of Microsoft Graph, ahead of the ones by status.
var codeFaults = map[string]error{
	"ErrorInvalidUser":              provider.ErrMailboxNotFound,
	"MailboxNotEnabledForRESTAPI":   provider.ErrMailboxNotFound,
	"MailboxNotSupportedForRESTAPI": provider.ErrMailboxNotFound,
}

// tokenFaults are the provider errors by the error field of a rejected request for a token.
var tokenFaults = map[string]error{
	"":                        provider.ErrUnavailable,
	"server_error":            provider.ErrUnavailable,
	"temporarily_unavailable": provider.ErrUnavailable,
}

// Error is an answer of Microsoft that holds no result.
type Error struct {
	// Op is what the call was for.
	Op string
	// Status is the HTTP status of the answer.
	Status int
	// Code is the error code of the answer, such as ErrorAccessDenied or invalid_client, empty for none.
	Code string
	// Number is the number Microsoft documents a failed sign-in under, such as AADSTS7000215, empty for none.
	Number string
	// RequestID is the id Microsoft finds the call by, empty for none.
	RequestID string
	// Err is the provider error the answer stands for, nil for one that says nothing about the next call.
	Err error
}

// Error names the call and the answer, with no address and no link.
func (e Error) Error() string {
	text := fmt.Sprintf("microsoft: %s: status %d", e.Op, e.Status)
	for _, detail := range []string{e.Code, e.Number} {
		if detail != "" {
			text += " " + detail
		}
	}
	if e.RequestID != "" {
		text += ", request " + e.RequestID
	}
	return text
}

// Unwrap returns the provider error the answer stands for.
func (e Error) Unwrap() error {
	return e.Err
}

// callError returns why a call without a whole answer ended, the cause of ctx ahead of defaultErr.
func callError(ctx context.Context, op string, defaultErr error) error {
	return fmt.Errorf("microsoft: %s: %w", op, cmp.Or(context.Cause(ctx), defaultErr))
}

// networkFault returns the provider error of a call err kept from an answer, with what the network said and no link.
func networkFault(err error) error {
	if connectionError, ok := errors.AsType[*net.OpError](err); ok {
		return fmt.Errorf("%w: %v", provider.ErrUnavailable, connectionError)
	}
	if certificateError, ok := errors.AsType[*tls.CertificateVerificationError](err); ok {
		return fmt.Errorf("%w: %v", provider.ErrUnavailable, certificateError)
	}
	return provider.ErrUnavailable
}

// statusError returns the error of an answer of Microsoft Graph whose status is no success.
func statusError(op string, response *http.Response) Error {
	var body struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	_ = json.NewDecoder(response.Body).Decode(&body)
	return Error{
		Op: op, Status: response.StatusCode, Code: body.Error.Code, RequestID: response.Header.Get("Request-Id"),
		Err: graphFault(response.StatusCode, body.Error.Code, response.Header),
	}
}

// graphFault returns the provider error an answer of Microsoft Graph stands for.
func graphFault(status int, code string, header http.Header) error {
	if throttled, ok := throttledError(status, header); ok {
		return throttled
	}
	if fault, ok := codeFaults[code]; ok {
		return fault
	}
	if fault, ok := statusFaults[status]; ok {
		return fault
	}
	return provider.ErrUnavailable
}

// tokenError returns the error of a request for a token that err ended.
func tokenError(ctx context.Context, err error) error {
	const op = "ask for a token"
	rejection, ok := errors.AsType[*oauth2.RetrieveError](err)
	if !ok {
		return callError(ctx, op, networkFault(err))
	}
	var body struct {
		Numbers []int  `json:"error_codes"`
		TraceID string `json:"trace_id"`
	}
	_ = json.Unmarshal(rejection.Body, &body)
	number := ""
	if len(body.Numbers) > 0 {
		number = "AADSTS" + strconv.Itoa(body.Numbers[0])
	}
	status := rejection.Response.StatusCode
	return Error{
		Op: op, Status: status, Code: rejection.ErrorCode, Number: number, RequestID: body.TraceID,
		Err: tokenFault(status, rejection.ErrorCode, rejection.Response.Header),
	}
}

// tokenFault returns the provider error a rejected request for a token stands for.
func tokenFault(status int, code string, header http.Header) error {
	if throttled, ok := throttledError(status, header); ok {
		return throttled
	}
	if status >= http.StatusInternalServerError {
		return provider.ErrUnavailable
	}
	if fault, ok := tokenFaults[code]; ok {
		return fault
	}
	return provider.ErrInvalidCredentials
}

// throttledError returns the pause an answer asks for, false when it asks for none.
func throttledError(status int, header http.Header) (provider.ThrottledError, bool) {
	isPause := status == http.StatusTooManyRequests ||
		status == http.StatusServiceUnavailable && header.Get("Retry-After") != ""
	if !isPause {
		return provider.ThrottledError{}, false
	}
	return provider.ThrottledError{RetryAfter: retryAfter(header)}, true
}

// retryAfter returns the pause a header names in seconds or as a date beside its Date, zero when it names none.
func retryAfter(header http.Header) time.Duration {
	value := header.Get("Retry-After")
	if seconds, err := strconv.ParseInt(value, 10, 64); err == nil {
		return time.Duration(min(max(seconds, 0), int64(maxPause/time.Second))) * time.Second
	}
	retryDate, err := http.ParseTime(value)
	if err != nil {
		return 0
	}
	answerDate, err := http.ParseTime(header.Get("Date"))
	if err != nil {
		return 0
	}
	return max(retryDate.Sub(answerDate), 0)
}
