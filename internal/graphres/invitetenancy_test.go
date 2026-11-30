// SPDX-License-Identifier: Elastic-2.0

package graphres_test

import (
	"context"
	"slices"
	"testing"

	gqlclient "github.com/99designs/gqlgen/client"
	"github.com/google/uuid"
	"github.com/gopherium/gouncer/authkit"
	"github.com/gopherium/gouncer/authkit/testkit"

	"github.com/gopherium/alphone/internal/graphres"
	"github.com/gopherium/alphone/internal/tenant"
	"github.com/gopherium/alphone/sdk"
)

// pendingElsewhere invites an address and stands it in a tenant of its own.
func pendingElsewhere(t *testing.T, resolver *graphres.Resolver, store *testkit.Store) uuid.UUID {
	t.Helper()
	inviteThrough(t, resolver)
	invited, err := store.UserByEmail(t.Context(), "maria@example.com")
	if err != nil {
		t.Fatalf("reading the invited account: %v", err)
	}
	actor := uuid.Must(uuid.NewV7())
	resolver.Tenants = standingTenants{standing: map[uuid.UUID]uuid.UUID{
		actor:      tenant.DefaultID,
		invited.ID: uuid.Must(uuid.NewV7()),
	}}
	return actor
}

func TestResendKeepsAnotherTenantsInvitationOutOfReach(t *testing.T) {
	t.Parallel()

	store := testkit.NewStore()
	resolver := newInviteResolver(store, nil)
	actor := pendingElsewhere(t, resolver, store)
	client := newGraphClient(t, resolver, actor)

	var response struct {
		ResendInvite invitePayload `json:"resendInvite"`
	}
	client.MustPost(
		`mutation { resendInvite(email: "maria@example.com") { delivered activationLink } }`,
		&response,
	)

	if !response.ResendInvite.Delivered || response.ResendInvite.ActivationLink != nil {
		t.Errorf("resendInvite = %+v, want the neutral answer with no token", response.ResendInvite)
	}
}

func TestResendLeavesAnotherTenantsTokenStanding(t *testing.T) {
	t.Parallel()

	store := testkit.NewStore()
	mailer := &recordingMailer{}
	resolver := newInviteResolver(store, mailer)
	actor := pendingElsewhere(t, resolver, store)
	standing := storedTokens(store)
	client := newGraphClient(t, resolver, actor)

	var response struct {
		ResendInvite invitePayload `json:"resendInvite"`
	}
	client.MustPost(`mutation { resendInvite(email: "maria@example.com") { delivered } }`, &response)

	if held := storedTokens(store); !slices.Equal(held, standing) {
		t.Errorf("the stored tokens became %v, want another tenant's %v left standing", held, standing)
	}
	if len(mailer.invites) != 1 {
		t.Errorf("sent %d mails, want no second mail to another tenant's address", len(mailer.invites))
	}
}

// storedTokens answers the hashes the store holds, in a stable order.
func storedTokens(store *testkit.Store) []string {
	held := make([]string, 0, len(store.Tokens))
	for hash := range store.Tokens {
		held = append(held, hash)
	}
	slices.Sort(held)
	return held
}

func TestInviteKeepsAnotherTenantsAddressOutOfReach(t *testing.T) {
	t.Parallel()

	store := testkit.NewStore()
	resolver := newInviteResolver(store, nil)
	actor := pendingElsewhere(t, resolver, store)
	client := newGraphClient(t, resolver, actor)

	var response struct {
		Invite invitePayload `json:"invite"`
	}
	client.MustPost(
		`mutation { invite(email: "maria@example.com", name: "Maria Perez") { delivered activationLink } }`,
		&response,
	)

	if !response.Invite.Delivered || response.Invite.ActivationLink != nil {
		t.Errorf("invite = %+v, want the neutral answer with no token", response.Invite)
	}
}

// clientOfActorInTenant returns a graph client acting as the account standing in the tenant.
func clientOfActorInTenant(
	t *testing.T, resolver *graphres.Resolver, actorID, tenantID uuid.UUID,
) *gqlclient.Client {
	t.Helper()
	actor := authkit.Identity{ID: actorID}
	return newDecoratedGraphClient(t, resolver, func(ctx context.Context) context.Context {
		return sdk.WithTenant(authkit.WithIdentity(ctx, actor), tenantID)
	})
}

// clientInTenant returns a graph client acting as a new account standing in the tenant.
func clientInTenant(t *testing.T, resolver *graphres.Resolver, tenantID uuid.UUID) *gqlclient.Client {
	t.Helper()
	return clientOfActorInTenant(t, resolver, uuid.Must(uuid.NewV7()), tenantID)
}

// limitPairCase sets both limiters of one kind of call and builds that call for one address.
type limitPairCase struct {
	setLimiters func(r *graphres.Resolver, perInviter, perTenant graphres.AttemptLimiter)
	mutation    func(address string) string
}

// limitPairCases returns the invitation pair and the resend pair, each under its kind.
func limitPairCases() map[string]limitPairCase {
	return map[string]limitPairCase{
		"invitations": {
			setLimiters: func(r *graphres.Resolver, perInviter, perTenant graphres.AttemptLimiter) {
				r.InvitationLimiterPerInviter, r.InvitationLimiterPerTenant = perInviter, perTenant
			},
			mutation: inviteMutationFor,
		},
		"resends": {
			setLimiters: func(r *graphres.Resolver, perInviter, perTenant graphres.AttemptLimiter) {
				r.ResendLimiterPerInviter, r.ResendLimiterPerTenant = perInviter, perTenant
			},
			mutation: resendMutationFor,
		},
	}
}

func TestACallTheTenantLimitRejectsSpendsNothingOfTheInviterLimit(t *testing.T) {
	t.Parallel()

	for testName, tc := range limitPairCases() {
		t.Run(testName, func(t *testing.T) {
			t.Parallel()

			resolver := newInviteResolver(testkit.NewStore(), &recordingMailer{})
			tc.setLimiters(resolver, hourlyLimiter(2), hourlyLimiter(1))
			actorID := uuid.Must(uuid.NewV7())
			firstTenantClient := clientOfActorInTenant(t, resolver, actorID, uuid.Must(uuid.NewV7()))
			secondTenantClient := clientOfActorInTenant(t, resolver, actorID, uuid.Must(uuid.NewV7()))
			thirdTenantClient := clientOfActorInTenant(t, resolver, actorID, uuid.Must(uuid.NewV7()))
			wantNoErrors(t, firstTenantClient, tc.mutation("first@example.com"))
			wantInvitationLimit(t, errorsOf(t, firstTenantClient, tc.mutation("rejected@example.com")))

			wantNoErrors(t, secondTenantClient, tc.mutation("other-tenant@example.com"))
			wantInvitationLimit(t, errorsOf(t, thirdTenantClient, tc.mutation("past-the-limit@example.com")))
		})
	}
}

func TestACallTheInviterLimitRejectsSpendsNothingOfTheTenantLimit(t *testing.T) {
	t.Parallel()

	for testName, tc := range limitPairCases() {
		t.Run(testName, func(t *testing.T) {
			t.Parallel()

			resolver := newInviteResolver(testkit.NewStore(), &recordingMailer{})
			tc.setLimiters(resolver, hourlyLimiter(1), hourlyLimiter(2))
			tenantID := uuid.Must(uuid.NewV7())
			firstActorClient := clientInTenant(t, resolver, tenantID)
			wantNoErrors(t, firstActorClient, tc.mutation("first@example.com"))
			wantInvitationLimit(t, errorsOf(t, firstActorClient, tc.mutation("rejected@example.com")))

			wantNoErrors(t, clientInTenant(t, resolver, tenantID), tc.mutation("second-actor@example.com"))
			wantInvitationLimit(t, errorsOf(t, clientInTenant(t, resolver, tenantID),
				tc.mutation("past-the-limit@example.com")))
		})
	}
}

func TestTwoActorsOfOneTenantShareItsLimitAndAnotherTenantKeepsItsOwn(t *testing.T) {
	t.Parallel()

	tests := map[string]struct {
		arrange  func(*graphres.Resolver)
		mutation func(address string) string
	}{
		"invitations": {
			arrange:  func(r *graphres.Resolver) { r.InvitationLimiterPerTenant = hourlyLimiter(2) },
			mutation: inviteMutationFor,
		},
		"resends": {
			arrange:  func(r *graphres.Resolver) { r.ResendLimiterPerTenant = hourlyLimiter(2) },
			mutation: resendMutationFor,
		},
	}
	for testName, tc := range tests {
		t.Run(testName, func(t *testing.T) {
			t.Parallel()

			resolver := newInviteResolver(testkit.NewStore(), &recordingMailer{})
			tc.arrange(resolver)
			firstTenant, secondTenant := uuid.Must(uuid.NewV7()), uuid.Must(uuid.NewV7())
			firstActorClient := clientInTenant(t, resolver, firstTenant)
			secondActorClient := clientInTenant(t, resolver, firstTenant)
			wantNoErrors(t, firstActorClient, tc.mutation("first@example.com"))
			wantNoErrors(t, secondActorClient, tc.mutation("second@example.com"))

			wantInvitationLimit(t, errorsOf(t, secondActorClient, tc.mutation("past-the-limit@example.com")))

			wantNoErrors(t, clientInTenant(t, resolver, secondTenant), tc.mutation("other-tenant@example.com"))
		})
	}
}
