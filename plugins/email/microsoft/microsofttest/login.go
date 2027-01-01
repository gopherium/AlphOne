// SPDX-License-Identifier: Elastic-2.0

package microsofttest

import (
	"fmt"
	"net/http"
	"slices"
	"strings"
)

// signInError is one way Microsoft rejects a request for a token.
type signInError struct {
	status int
	code   string
	number int
	text   string
}

// The answers to a request for a token whose values are wrong.
var (
	unknownTenant = &signInError{http.StatusBadRequest, "invalid_request", 90002, "Tenant not found."}
	unknownApp    = &signInError{http.StatusBadRequest, "unauthorized_client", 700016, "Application was not found."}
	wrongScope    = &signInError{http.StatusBadRequest, "invalid_scope", 70011, "The scope is not valid."}
	wrongSecret   = &signInError{http.StatusUnauthorized, "invalid_client", 7000215, "Invalid client secret provided."}
	expiredSecret = &signInError{http.StatusUnauthorized, "invalid_client", 7000222, "The client secret keys are expired."}
)

// addSecret makes a new client secret, with letters a form must escape.
func (s *Server) addSecret() {
	s.secrets = append(s.secrets, fmt.Sprintf("client~secret+%d&=", len(s.secrets)+1))
}

// answerToken answers a request for a token.
func (s *Server) answerToken(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.tokenRequests++
	if fault := s.checkSignIn(r); fault != nil {
		writeJSON(w, fault.status, map[string]any{
			"error":             fault.code,
			"error_description": fmt.Sprintf("AADSTS%d: %s App '%s'.", fault.number, fault.text, ClientID),
			"error_codes":       []int{fault.number},
			"trace_id":          fmt.Sprintf("trace-%d", s.calls),
		})
		return
	}
	token := fmt.Sprintf("token-%d", s.tokenRequests)
	s.tokens[token] = true
	writeJSON(w, http.StatusOK, map[string]any{
		"token_type": "Bearer", "expires_in": int(s.tokenLifetime.Seconds()), "access_token": token,
	})
}

// checkSignIn returns why the server gives no token for r, nil when it gives one.
func (s *Server) checkSignIn(r *http.Request) *signInError {
	secret := r.PostFormValue("client_secret")
	switch {
	case r.PathValue("tenant") != TenantID:
		return unknownTenant
	case r.PostFormValue("client_id") != ClientID:
		return unknownApp
	case r.PostFormValue("scope") != strings.TrimSuffix(s.GraphURL, "/v1.0")+"/.default":
		return wrongScope
	case secret == s.secrets[len(s.secrets)-1]:
		return nil
	case slices.Contains(s.secrets, secret):
		return expiredSecret
	}
	return wrongSecret
}
