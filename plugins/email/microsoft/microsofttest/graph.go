// SPDX-License-Identifier: Elastic-2.0

package microsofttest

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// pageSizePattern reads the page size a request prefers.
var pageSizePattern = regexp.MustCompile(`odata\.maxpagesize=(\d+)`)

// reply is one answer about a mailbox.
type reply struct {
	// status is the HTTP status.
	status int
	// retryAfter is the pause the answer asks for, zero for none.
	retryAfter time.Duration
	// body is what the answer holds as JSON, nil for a raw mail.
	body any
	// raw is the raw mail the answer holds.
	raw string
	// isEndless reports an answer that starts and never ends.
	isEndless bool
}

// errorBody returns the body of an error of Microsoft Graph.
func errorBody(code, message string) map[string]any {
	return map[string]any{"error": map[string]any{
		"code": code, "message": message, "innererror": map[string]any{"message": message},
	}}
}

// errorReply returns an error of Microsoft Graph.
func errorReply(status int, code, message string) reply {
	return reply{status: status, body: errorBody(code, message)}
}

// answerMailbox returns the handler of one read about a mailbox, replyOf answering it once the call may read.
func (s *Server) answerMailbox(replyOf func(box *mailbox, r *http.Request) reply) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		s.checkHeaders(r)
		s.mu.Lock()
		answer := s.mailboxReply(r, replyOf)
		w.Header().Set("Request-Id", fmt.Sprintf("request-%d", s.calls))
		s.mu.Unlock()
		s.write(w, r, answer)
	}
}

// checkHeaders fails the test on a call without the headers every call must carry.
func (s *Server) checkHeaders(r *http.Request) {
	prefer := strings.Join(r.Header.Values("Prefer"), ", ")
	if !strings.Contains(prefer, `IdType="ImmutableId"`) {
		s.t.Errorf("microsofttest: a call asks for no immutable ids, Prefer = %q", prefer)
	}
	if !pageSizePattern.MatchString(prefer) {
		s.t.Errorf("microsofttest: a call asks for no page size, Prefer = %q", prefer)
	}
	if agent := r.UserAgent(); agent == "" || strings.HasPrefix(agent, "Go-http-client/") {
		s.t.Errorf("microsofttest: a call does not name its program, User-Agent = %q", agent)
	}
}

// mailboxReply returns the answer of replyOf, or the error of a call that may not read the mailbox.
func (s *Server) mailboxReply(r *http.Request, replyOf func(box *mailbox, r *http.Request) reply) reply {
	if !s.tokens[strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")] {
		return errorReply(http.StatusUnauthorized, "InvalidAuthenticationToken", "The token is expired.")
	}
	address := r.PathValue("address")
	box, ok := s.mailboxes[strings.ToLower(address)]
	if !ok {
		return errorReply(http.StatusNotFound, "ErrorInvalidUser", "The requested user '"+address+"' is invalid.")
	}
	if box.rejection != nil {
		return *box.rejection
	}
	return replyOf(box, r)
}

// downloadReply returns the raw mail r asks for.
func (s *Server) downloadReply(box *mailbox, r *http.Request) reply {
	s.downloads++
	mail, ok := s.mails[r.PathValue("id")]
	if !ok || box.folders[mail.folder.name] != mail.folder {
		return errorReply(http.StatusNotFound, "ErrorItemNotFound", "The specified object was not found in the store.")
	}
	if mail.failuresLeft > 0 {
		mail.failuresLeft--
		return errorReply(http.StatusInternalServerError, "ErrorInternalServerError", "The download failed.")
	}
	return reply{status: http.StatusOK, raw: mail.raw(), isEndless: mail.isEndless}
}

// write writes answer, an endless one up to its middle.
func (s *Server) write(w http.ResponseWriter, r *http.Request, answer reply) {
	if answer.retryAfter > 0 {
		w.Header().Set("Retry-After", strconv.Itoa(int(answer.retryAfter.Seconds())))
	}
	if answer.body != nil {
		writeJSON(w, answer.status, answer.body)
		return
	}
	if !answer.isEndless {
		_, _ = io.WriteString(w, answer.raw)
		return
	}
	_, _ = io.WriteString(w, answer.raw[:len(answer.raw)/2])
	w.(http.Flusher).Flush()
	select {
	case <-r.Context().Done():
	case <-s.done:
	}
	panic(http.ErrAbortHandler)
}

// writeJSON writes body as JSON behind a status.
func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}
