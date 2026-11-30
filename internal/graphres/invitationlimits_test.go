// SPDX-License-Identifier: Elastic-2.0

package graphres_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	gqlclient "github.com/99designs/gqlgen/client"
	"github.com/google/uuid"

	"github.com/gopherium/gouncer"
	"github.com/gopherium/gouncer/authkit"
	"github.com/gopherium/gouncer/authkit/ratelimit"
	"github.com/gopherium/gouncer/authkit/testkit"

	"github.com/gopherium/alphone/internal/graphres"
	"github.com/gopherium/alphone/internal/role"
	"github.com/gopherium/alphone/internal/tenant"
)

// invitationLimitWindow is the window every limiter of these tests counts over.
const invitationLimitWindow = time.Hour

// hourlyLimiter returns a limiter allowing limit calls per key in one hour.
func hourlyLimiter(limit int) *ratelimit.Limiter {
	return ratelimit.NewLimiter(ratelimit.Config{Limit: limit, Window: invitationLimitWindow})
}

// inviteMutationFor returns the invite mutation for one address, asking for the answer and the link.
func inviteMutationFor(address string) string {
	return fmt.Sprintf(`mutation { invite(email: %q, name: "Maria Perez") { delivered activationLink } }`, address)
}

// resendMutationFor returns the resend mutation for one address, asking for the answer and the link.
func resendMutationFor(address string) string {
	return fmt.Sprintf(`mutation { resendInvite(email: %q) { delivered activationLink } }`, address)
}

// errorsOf posts one operation through the client and returns the errors it answers, empty when it answers none.
func errorsOf(t *testing.T, client *gqlclient.Client, query string) json.RawMessage {
	t.Helper()
	response, err := client.RawPost(query)
	if err != nil {
		t.Fatalf("RawPost() error = %v, want nil", err)
	}
	return response.Errors
}

// wantNoErrors fails the test when one operation answers any error.
func wantNoErrors(t *testing.T, client *gqlclient.Client, query string) {
	t.Helper()
	if answerErrors := errorsOf(t, client, query); len(answerErrors) != 0 {
		t.Fatalf("%s answered %s, want no error", query, answerErrors)
	}
}

// invitationLimitAnswer is the first error a call past an invitation or resend limit answers.
type invitationLimitAnswer struct {
	Message    string `json:"message"`
	Extensions struct {
		Code       string `json:"code"`
		Reason     string `json:"reason"`
		RetryAfter int    `json:"retryAfter"`
		Meta       struct {
			RetryAfter int `json:"retryAfter"`
		} `json:"meta"`
	} `json:"extensions"`
}

// wantInvitationLimit checks the first error answers the invitation limit, waiting twice the window.
func wantInvitationLimit(t *testing.T, raw json.RawMessage) {
	t.Helper()
	var answers []invitationLimitAnswer
	if err := json.Unmarshal(raw, &answers); err != nil || len(answers) == 0 {
		t.Fatalf("errors = %s, want the call rejected past the invitation limit", raw)
	}
	firstError := answers[0]
	retryAfterSeconds := int((2 * invitationLimitWindow).Seconds())
	if firstError.Message != "the invitation limit is reached, try again later" {
		t.Errorf("message = %q, want the invitation limit named", firstError.Message)
	}
	if firstError.Extensions.Code != "RATE_LIMITED" || firstError.Extensions.Reason != "invitation_limit_reached" {
		t.Errorf("code and reason = %q and %q, want RATE_LIMITED and invitation_limit_reached",
			firstError.Extensions.Code, firstError.Extensions.Reason)
	}
	if firstError.Extensions.RetryAfter != retryAfterSeconds ||
		firstError.Extensions.Meta.RetryAfter != retryAfterSeconds {
		t.Errorf("retryAfter = %d and meta %d, want %d", firstError.Extensions.RetryAfter,
			firstError.Extensions.Meta.RetryAfter, retryAfterSeconds)
	}
}

// wantNoAccount fails the test when the store holds an account under the address.
func wantNoAccount(t *testing.T, store *testkit.Store, address string) {
	t.Helper()
	if _, err := store.UserByEmail(t.Context(), address); !errors.Is(err, gouncer.ErrUserNotFound) {
		t.Errorf("UserByEmail(%s) error = %v, want no account written past the limit", address, err)
	}
}

func TestAnInvitationPastTheInviterLimitIsRejectedBeforeAnyWrite(t *testing.T) {
	t.Parallel()

	store := testkit.NewStore()
	mailer := &recordingMailer{}
	resolver := newInviteResolver(store, mailer)
	resolver.InvitationLimiterPerInviter = hourlyLimiter(1)
	client := newGraphClient(t, resolver, uuid.Must(uuid.NewV7()))
	wantNoErrors(t, client, inviteMutationFor("first@example.com"))

	wantInvitationLimit(t, errorsOf(t, client, inviteMutationFor("past-the-limit@example.com")))

	wantNoAccount(t, store, "past-the-limit@example.com")
	if len(mailer.invites) != 1 {
		t.Errorf("sent %d invitation mails, want only the one under the limit", len(mailer.invites))
	}
}

func TestAResendPastItsLimitAnswersEveryAddressTheSameWay(t *testing.T) {
	t.Parallel()

	store := testkit.NewStore()
	mailer := &recordingMailer{}
	resolver := newInviteResolver(store, mailer)
	actor := pendingElsewhere(t, resolver, store)
	if _, err := resolver.Onboarding.InviteInto(
		t.Context(), tenant.DefaultID, "pending@example.com", "Maria Perez", role.Member.String(),
	); err != nil {
		t.Fatalf("inviting the pending account: %v", err)
	}
	resolver.ResendLimiterPerInviter = hourlyLimiter(1)
	client := newGraphClient(t, resolver, actor)
	wantNoErrors(t, client, resendMutationFor("pending@example.com"))
	sentUnderTheLimit := len(mailer.invites)

	answers := map[string]json.RawMessage{}
	for _, address := range []string{"pending@example.com", "unknown@example.com", "maria@example.com"} {
		answers[address] = errorsOf(t, client, resendMutationFor(address))
		wantInvitationLimit(t, answers[address])
	}

	if string(answers["unknown@example.com"]) != string(answers["pending@example.com"]) ||
		string(answers["maria@example.com"]) != string(answers["pending@example.com"]) {
		t.Errorf("answers = %v, want one same answer for a pending, an unknown and an out of reach address", answers)
	}
	if len(mailer.invites) != sentUnderTheLimit {
		t.Errorf("sent %d invitation mails, want none past the limit", len(mailer.invites)-sentUnderTheLimit)
	}
}

func TestResendsKeepTheirOwnCountWhileInvitationsAreAtTheirLimit(t *testing.T) {
	t.Parallel()

	mailer := &recordingMailer{}
	resolver := newInviteResolver(testkit.NewStore(), mailer)
	resolver.InvitationLimiterPerInviter = hourlyLimiter(1)
	resolver.ResendLimiterPerInviter = hourlyLimiter(1)
	client := newGraphClient(t, resolver, uuid.Must(uuid.NewV7()))
	wantNoErrors(t, client, inviteMutationFor("maria@example.com"))
	wantInvitationLimit(t, errorsOf(t, client, inviteMutationFor("past-the-limit@example.com")))

	wantNoErrors(t, client, resendMutationFor("maria@example.com"))
	wantInvitationLimit(t, errorsOf(t, client, resendMutationFor("maria@example.com")))

	if len(mailer.invites) != 2 {
		t.Errorf("sent %d invitation mails, want the invitation and the one resend under its own limit",
			len(mailer.invites))
	}
}

func TestAnInvitationOfATakenAddressCountsOnceAgainstInvitations(t *testing.T) {
	t.Parallel()

	mailer := &recordingMailer{}
	resolver := newInviteResolver(testkit.NewStore(), mailer)
	resolver.InvitationLimiterPerInviter = hourlyLimiter(3)
	resolver.ResendLimiterPerInviter = hourlyLimiter(1)
	client := newGraphClient(t, resolver, uuid.Must(uuid.NewV7()))
	wantNoErrors(t, client, inviteMutationFor("maria@example.com"))
	wantNoErrors(t, client, inviteMutationFor("maria@example.com"))

	wantNoErrors(t, client, inviteMutationFor("third@example.com"))
	wantNoErrors(t, client, resendMutationFor("maria@example.com"))
	wantInvitationLimit(t, errorsOf(t, client, inviteMutationFor("past-the-limit@example.com")))

	if len(mailer.invites) != 4 {
		t.Errorf("sent %d invitation mails, want three invitations and one resend", len(mailer.invites))
	}
}

func TestARoleTheActorMayNotGiveCountsNothing(t *testing.T) {
	t.Parallel()

	resolver := newInviteResolver(testkit.NewStore(), &recordingMailer{})
	resolver.InvitationLimiterPerInviter = hourlyLimiter(1)
	client := newActingClient(t, resolver, authkit.Identity{ID: uuid.Must(uuid.NewV7()), Role: role.Admin.String()})

	wantNotGrantable(t, errorsOf(t, client,
		`mutation { invite(email: "maria@example.com", name: "Maria Perez", role: "steward") { delivered } }`))

	wantNoErrors(t, client, inviteMutationFor("maria@example.com"))
}

func TestWithoutAMailerNothingCountsAndTheLinkComesBack(t *testing.T) {
	t.Parallel()

	resolver := newInviteResolver(testkit.NewStore(), nil)
	resolver.InvitationLimiterPerInviter = hourlyLimiter(1)
	resolver.ResendLimiterPerInviter = hourlyLimiter(1)
	client := newGraphClient(t, resolver, uuid.Must(uuid.NewV7()))

	for _, query := range []string{
		inviteMutationFor("first@example.com"),
		inviteMutationFor("second@example.com"),
		resendMutationFor("first@example.com"),
		resendMutationFor("first@example.com"),
	} {
		var answer struct {
			Invite       *invitePayload `json:"invite"`
			ResendInvite *invitePayload `json:"resendInvite"`
		}
		client.MustPost(query, &answer)
		if link := activationLinkOf(answer.Invite, answer.ResendInvite); link == nil {
			t.Errorf("%s answered no activation link, want the link handed back past any count", query)
		}
	}

	resolver.Mailer = &recordingMailer{}
	wantNoErrors(t, client, inviteMutationFor("third@example.com"))
	wantNoErrors(t, client, resendMutationFor("first@example.com"))
}

// activationLinkOf returns the activation link of whichever answer is present.
func activationLinkOf(answers ...*invitePayload) *string {
	for _, answer := range answers {
		if answer != nil {
			return answer.ActivationLink
		}
	}
	return nil
}

func TestNilLimitersSetNoLimit(t *testing.T) {
	t.Parallel()

	mailer := &recordingMailer{}
	client := newGraphClient(t, newInviteResolver(testkit.NewStore(), mailer), uuid.Must(uuid.NewV7()))

	for i := range 12 {
		wantNoErrors(t, client, inviteMutationFor(fmt.Sprintf("invited%d@example.com", i)))
		wantNoErrors(t, client, resendMutationFor(fmt.Sprintf("invited%d@example.com", i)))
	}

	if len(mailer.invites) != 24 {
		t.Errorf("sent %d invitation mails, want every one with no limiter set", len(mailer.invites))
	}
}

// invitationMailCounter counts the invitation mail it accepts from any goroutine.
type invitationMailCounter struct {
	recordingMailer
	deliveries atomic.Int64
}

// SendInvite counts one delivered invitation mail.
func (c *invitationMailCounter) SendInvite(context.Context, string, string, string) error {
	c.deliveries.Add(1)
	return nil
}

func TestTwoCallsAtTheLastFreeCountLetExactlyOneThrough(t *testing.T) {
	t.Parallel()

	mailer := &invitationMailCounter{}
	resolver := newInviteResolver(testkit.NewStore(), mailer)
	gate := &gatedLimiter{limit: 1, release: make(chan struct{})}
	resolver.InvitationLimiterPerInviter = gate
	client := newGraphClient(t, resolver, uuid.Must(uuid.NewV7()))

	var wg sync.WaitGroup
	var rejectionCount atomic.Int64
	for _, address := range []string{"first@example.com", "second@example.com"} {
		wg.Go(func() {
			response, err := client.RawPost(inviteMutationFor(address))
			if err == nil && strings.Contains(string(response.Errors), "invitation_limit_reached") {
				rejectionCount.Add(1)
			}
		})
	}
	time.Sleep(100 * time.Millisecond)
	close(gate.release)
	wg.Wait()

	if got := mailer.deliveries.Load(); got != 1 {
		t.Errorf("two simultaneous invitations mailed %d times, want the limit to let exactly one through", got)
	}
	if got := rejectionCount.Load(); got != 1 {
		t.Errorf("%d of the two simultaneous invitations were rejected, want exactly one", got)
	}
}

// limitLogEntry is the entry a call past an invitation or resend limit writes to the log.
type limitLogEntry struct {
	Level   string `json:"level"`
	Message string `json:"msg"`
	Inviter string `json:"inviter"`
	Limit   string `json:"limit"`
}

// logEntriesOf returns every JSON entry a log buffer holds.
func logEntriesOf(t *testing.T, logBuffer *bytes.Buffer) []limitLogEntry {
	t.Helper()
	var entries []limitLogEntry
	for line := range strings.Lines(logBuffer.String()) {
		var entry limitLogEntry
		if err := json.Unmarshal([]byte(line), &entry); err != nil {
			t.Fatalf("decode the log line %q: %v", line, err)
		}
		entries = append(entries, entry)
	}
	return entries
}

func TestEachRejectionLogsTheInviterAndTheLimitButNoAddress(t *testing.T) {
	t.Parallel()

	tests := map[string]struct {
		arrange func(*graphres.Resolver)
		query   string
		limit   string
	}{
		"invitations per account": {
			arrange: func(r *graphres.Resolver) { r.InvitationLimiterPerInviter = hourlyLimiter(1) },
			query:   inviteMutationFor("maria@example.com"),
			limit:   "invitations per account",
		},
		"invitations per workspace": {
			arrange: func(r *graphres.Resolver) { r.InvitationLimiterPerTenant = hourlyLimiter(1) },
			query:   inviteMutationFor("maria@example.com"),
			limit:   "invitations per workspace",
		},
		"resends per account": {
			arrange: func(r *graphres.Resolver) { r.ResendLimiterPerInviter = hourlyLimiter(1) },
			query:   resendMutationFor("maria@example.com"),
			limit:   "resends per account",
		},
		"resends per workspace": {
			arrange: func(r *graphres.Resolver) { r.ResendLimiterPerTenant = hourlyLimiter(1) },
			query:   resendMutationFor("maria@example.com"),
			limit:   "resends per workspace",
		},
	}
	for testName, tc := range tests {
		t.Run(testName, func(t *testing.T) {
			t.Parallel()

			resolver := newInviteResolver(testkit.NewStore(), &recordingMailer{})
			tc.arrange(resolver)
			logBuffer := &bytes.Buffer{}
			resolver.Logger = slog.New(slog.NewJSONHandler(logBuffer, nil))
			inviter := uuid.Must(uuid.NewV7())
			client := newGraphClient(t, resolver, inviter)
			wantNoErrors(t, client, tc.query)

			wantInvitationLimit(t, errorsOf(t, client, tc.query))

			want := []limitLogEntry{
				{Level: "WARN", Message: "invitation limit reached", Inviter: inviter.String(), Limit: tc.limit},
			}
			if got := logEntriesOf(t, logBuffer); len(got) != 1 || got[0] != want[0] {
				t.Errorf("logged %+v, want %+v", got, want)
			}
			if strings.Contains(logBuffer.String(), "maria@example.com") {
				t.Errorf("the log holds %q, want no address", logBuffer.String())
			}
		})
	}
}

func TestALimiterFailureSurfacesAndMailsNothing(t *testing.T) {
	t.Parallel()

	tests := map[string]graphres.AttemptLimiter{
		"the check fails":    stubLimiter{checkErr: errors.New("the limiter is unreachable")},
		"the counting fails": stubLimiter{recordErr: errors.New("the limiter is unreachable")},
	}
	for testName, limiter := range tests {
		t.Run(testName, func(t *testing.T) {
			t.Parallel()

			mailer := &recordingMailer{}
			resolver := newInviteResolver(testkit.NewStore(), mailer)
			resolver.InvitationLimiterPerTenant = limiter
			client := newGraphClient(t, resolver, uuid.Must(uuid.NewV7()))

			if got := firstErrorCode(t, errorsOf(t, client, inviteMutationFor("maria@example.com"))); got != "INTERNAL" {
				t.Errorf("code = %q, want the limiter failure surfaced as INTERNAL", got)
			}
			if len(mailer.invites) != 0 {
				t.Errorf("sent %d invitation mails, want none when the limit cannot be read", len(mailer.invites))
			}
		})
	}
}
