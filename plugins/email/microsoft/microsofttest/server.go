// SPDX-License-Identifier: Elastic-2.0

// Package microsofttest serves a fake Microsoft 365 for the tests of whatever reads its mailboxes.
package microsofttest

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

const (
	// TenantID is the id of the one organisation the server knows.
	TenantID = "11111111-2222-4333-8444-555555555555"
	// ClientID is the id of the one app the server knows.
	ClientID = "66666666-7777-4888-9999-000000000000"
)

// Server is a fake Microsoft 365 with one organisation, one app and the mailboxes a test adds, safe for concurrent use.
type Server struct {
	// GraphURL is the address the server answers Microsoft Graph at.
	GraphURL string
	// LoginURL is the address the server gives tokens at.
	LoginURL string

	// t is the test the server fails on a call it does not take.
	t testing.TB

	// mu guards every field below.
	mu sync.Mutex
	// secrets are the client secrets made so far, only the last one good.
	secrets []string
	// tokens are the tokens the server takes.
	tokens map[string]bool
	// tokenLifetime is how long the server says a new token lives.
	tokenLifetime time.Duration
	// mailboxes are the mailboxes by address.
	mailboxes map[string]*mailbox
	// mails are the mails of every mailbox by id.
	mails map[string]*storedMail
	// lastSerial is the number of the last mail a test added.
	lastSerial int
	// syncStates are the sync states of every listing by the token their link carries.
	syncStates map[string]syncState
	// generation counts the times the server dropped every sync state.
	generation int
	// calls counts the requests of every kind.
	calls int
	// tokenRequests counts the requests of a token.
	tokenRequests int
	// downloads counts the requests of a raw mail.
	downloads int
}

// NewServer returns a running server that closes when t ends and fails t on a call that is no read.
func NewServer(t testing.TB) *Server {
	s := &Server{
		t:             t,
		tokens:        map[string]bool{},
		tokenLifetime: 3900 * time.Second,
		mailboxes:     map[string]*mailbox{},
		mails:         map[string]*storedMail{},
		syncStates:    map[string]syncState{},
	}
	s.addSecret()
	server := httptest.NewUnstartedServer(s.routes())
	s.LoginURL = "http://" + server.Listener.Addr().String()
	s.GraphURL = s.LoginURL + "/v1.0"
	server.Config.BaseContext = func(net.Listener) context.Context { return t.Context() }
	server.Start()
	t.Cleanup(server.Close)
	return s
}

// routes returns the handler of every call the server takes, each one counted.
func (s *Server) routes() http.Handler {
	changes := s.answerMailbox(s.readFolder(s.changesReply))
	list := s.answerMailbox(s.readFolder(s.listReply))
	mux := http.NewServeMux()
	mux.HandleFunc("POST /{tenant}/oauth2/v2.0/token", s.answerToken)
	mux.HandleFunc("GET /v1.0/users/{address}/mailFolders/{folder}/messages/delta", changes)
	mux.HandleFunc("GET /v1.0/users/{address}/{folder}/messages/delta", changes)
	mux.HandleFunc("GET /v1.0/users/{address}/mailFolders/{folder}/messages", list)
	mux.HandleFunc("GET /v1.0/users/{address}/{folder}/messages", list)
	mux.HandleFunc("GET /v1.0/users/{address}/messages/{id}/$value", s.answerMailbox(s.downloadReply))
	mux.HandleFunc("/", s.rejectCall)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		s.calls++
		s.mu.Unlock()
		mux.ServeHTTP(w, r)
	})
}

// rejectCall fails the test on a call no reader makes.
func (s *Server) rejectCall(w http.ResponseWriter, r *http.Request) {
	s.t.Errorf("microsofttest: %s %s is no call a reader makes", r.Method, r.URL.Path)
	w.WriteHeader(http.StatusMethodNotAllowed)
}

// ClientSecret returns the client secret the server takes now.
func (s *Server) ClientSecret() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.secrets[len(s.secrets)-1]
}

// EndSecret ends the client secret and every token, ClientSecret returning a new secret from then on.
func (s *Server) EndSecret() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.addSecret()
	clear(s.tokens)
}

// EndTokens ends every token the server gave.
func (s *Server) EndTokens() {
	s.mu.Lock()
	defer s.mu.Unlock()
	clear(s.tokens)
}

// SetTokenLifetime sets how long the server says each token it gives from now on lives.
func (s *Server) SetTokenLifetime(lifetime time.Duration) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.tokenLifetime = lifetime
}

// AddMailbox adds an empty mailbox at address.
func (s *Server) AddMailbox(address string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.mailboxes[strings.ToLower(address)] = newMailbox(address)
}

// Deliver puts a mail into the inbox of the mailbox at address and returns its id.
func (s *Server) Deliver(address string, mail Mail) string {
	return s.store(address, inbox, storedMail{Mail: mail})
}

// Send puts a mail into the sent mail of the mailbox at address and returns its id.
func (s *Server) Send(address string, mail Mail) string {
	return s.store(address, sentItems, storedMail{Mail: mail, isSentCopy: true})
}

// AddDraft puts a draft into the sent mail of the mailbox at address and returns its id.
func (s *Server) AddDraft(address string, mail Mail) string {
	return s.store(address, sentItems, storedMail{Mail: mail, isSentCopy: true, isDraft: true})
}

// MoveOutAndBack moves the mail id names out of its folder and back into it.
func (s *Server) MoveOutAndBack(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	mail := s.mailOf(id)
	mail.folder.changes = append(mail.folder.changes, change{mail: mail, isRemoval: true}, change{mail: mail})
}

// Delete deletes the mail id names from its mailbox.
func (s *Server) Delete(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	mail := s.mailOf(id)
	delete(s.mails, id)
	folder := mail.folder
	folder.mails = slices.DeleteFunc(folder.mails, func(m *storedMail) bool { return m == mail })
	folder.changes = append(folder.changes, change{mail: mail, isRemoval: true})
}

// Deny answers every call about the mailbox at address as one the app has no right to, until Allow.
func (s *Server) Deny(address string) {
	s.Reject(address, http.StatusForbidden, "ErrorAccessDenied")
}

// Throttle answers every call about the mailbox at address with a request for a pause, until Allow.
func (s *Server) Throttle(address string, pause time.Duration) {
	s.setRejection(address, &reply{
		status:     http.StatusTooManyRequests,
		retryAfter: pause,
		body:       errorBody("ApplicationThrottled", "Application is over its MailboxConcurrency limit."),
	})
}

// Reject answers every call about the mailbox at address with an error of a status and a code, until Allow.
func (s *Server) Reject(address string, status int, code string) {
	s.setRejection(address, &reply{status: status, body: errorBody(code, "The call about "+address+" failed.")})
}

// Allow answers the calls about the mailbox at address again, after Deny, Throttle or Reject.
func (s *Server) Allow(address string) {
	s.setRejection(address, nil)
}

// setRejection sets what every call about the mailbox at address answers, nil for its mail.
func (s *Server) setRejection(address string, rejection *reply) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.mailboxAt(address).rejection = rejection
}

// ExpireLinks drops every sync state of every listing, as Exchange does after a time.
func (s *Server) ExpireLinks() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.generation++
}

// FailDownloads fails the next count downloads of the mail id names.
func (s *Server) FailDownloads(id string, count int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.mailOf(id).failuresLeft = count
}

// HangDownloads starts every download of the mail id names and never ends it.
func (s *Server) HangDownloads(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.mailOf(id).isEndless = true
}

// Calls returns how many requests of any kind the server got.
func (s *Server) Calls() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.calls
}

// TokenRequests returns how many requests of a token the server got.
func (s *Server) TokenRequests() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.tokenRequests
}

// Downloads returns how many requests of a raw mail the server got.
func (s *Server) Downloads() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.downloads
}

// mailboxAt returns the mailbox at address, ending the test when there is none.
func (s *Server) mailboxAt(address string) *mailbox {
	box, ok := s.mailboxes[strings.ToLower(address)]
	if !ok {
		s.t.Fatalf("microsofttest: no mailbox at %s, add it first", address)
	}
	return box
}

// mailOf returns the mail id names, ending the test when there is none.
func (s *Server) mailOf(id string) *storedMail {
	mail, ok := s.mails[id]
	if !ok {
		s.t.Fatalf("microsofttest: no mail has the id %s", id)
	}
	return mail
}
