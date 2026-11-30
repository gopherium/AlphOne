// SPDX-License-Identifier: Elastic-2.0

package graphres

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/gopherium/gouncer"
	"github.com/gopherium/gouncer/authkit"

	"github.com/gopherium/alphone/graph/model"
	"github.com/gopherium/alphone/internal/mail"
	"github.com/gopherium/alphone/internal/role"
	"github.com/gopherium/alphone/sdk"
)

// errTokenInvalid refuses a spent, expired or unknown single use link.
var errTokenInvalid = errors.New("this link is no longer valid")

// deliveredPayload is the neutral answer every invite outcome shares.
func deliveredPayload() *model.InvitePayload {
	return &model.InvitePayload{Delivered: true}
}

// errInvitationLimitReached rejects an invitation or a resend past one of its limits.
var errInvitationLimitReached = errors.New("the invitation limit is reached, try again later")

// invitationLimitError returns the rejection a call past an invitation or resend limit answers, with its wait.
func invitationLimitError(retryAfter time.Duration) error {
	seconds := int(math.Ceil(retryAfter.Seconds()))
	return sdk.GraphError{
		Code:       "RATE_LIMITED",
		Reason:     "invitation_limit_reached",
		Meta:       map[string]any{"retryAfter": seconds},
		Extensions: map[string]any{"retryAfter": seconds},
		Err:        errInvitationLimitReached,
	}
}

// invitationLimitPair holds the per inviter and per tenant limiters one kind of call counts against.
type invitationLimitPair struct {
	callKind   string
	perInviter AttemptLimiter
	perTenant  AttemptLimiter
}

// invitationLimits returns the pair an invitation counts against.
func (r *Resolver) invitationLimits() invitationLimitPair {
	return invitationLimitPair{
		callKind: "invitations", perInviter: r.InvitationLimiterPerInviter, perTenant: r.InvitationLimiterPerTenant,
	}
}

// resendLimits returns the pair a resend counts against.
func (r *Resolver) resendLimits() invitationLimitPair {
	return invitationLimitPair{
		callKind: "resends", perInviter: r.ResendLimiterPerInviter, perTenant: r.ResendLimiterPerTenant,
	}
}

// invitationLimit is one limiter beside the key a call counts under and the name the log gives the limit.
type invitationLimit struct {
	limiter AttemptLimiter
	key     string
	name    string
}

// limitsOf returns the limits of the pair whose limiter is set, each beside the key the caller of ctx counts under.
func (p invitationLimitPair) limitsOf(ctx context.Context) []invitationLimit {
	var limits []invitationLimit
	if p.perInviter != nil {
		limits = append(limits, invitationLimit{
			limiter: p.perInviter, key: authkit.IdentityFromContext(ctx).ID.String(), name: p.callKind + " per account",
		})
	}
	if p.perTenant != nil {
		limits = append(limits, invitationLimit{
			limiter: p.perTenant, key: sdk.TenantOrDefault(ctx).String(), name: p.callKind + " per workspace",
		})
	}
	return limits
}

// checkInvitationLimits rejects a call past a limit of the pair or else counts it on both, only while a mailer is set.
func (m MutationResolvers) checkInvitationLimits(ctx context.Context, pair invitationLimitPair) error {
	if m.root.Mailer == nil {
		return nil
	}
	limits := pair.limitsOf(ctx)
	m.root.invitationLimitsMu.Lock()
	defer m.root.invitationLimitsMu.Unlock()
	for _, limit := range limits {
		if err := m.checkInvitationLimit(ctx, limit); err != nil {
			return err
		}
	}
	return countCallOnEveryLimit(limits)
}

// countCallOnEveryLimit counts one call against each of the limits.
func countCallOnEveryLimit(limits []invitationLimit) error {
	for _, limit := range limits {
		if err := limit.limiter.RecordFailure(limit.key); err != nil {
			return fmt.Errorf("counting the call against the %s limit: %w", limit.name, err)
		}
	}
	return nil
}

// checkInvitationLimit rejects a call past one limit, logging which limit rejected it.
func (m MutationResolvers) checkInvitationLimit(ctx context.Context, limit invitationLimit) error {
	isAllowed, retryAfter, err := limit.limiter.Check(limit.key)
	if err != nil {
		return fmt.Errorf("checking the %s limit: %w", limit.name, err)
	}
	if isAllowed {
		return nil
	}
	m.logInvitationLimit(ctx, limit.name)
	return invitationLimitError(retryAfter)
}

// logInvitationLimit records the inviter of ctx and the limit that rejected its call, never the address.
func (m MutationResolvers) logInvitationLimit(ctx context.Context, limitName string) {
	if m.root.Logger == nil {
		return
	}
	m.root.Logger.WarnContext(ctx, "invitation limit reached",
		"inviter", authkit.IdentityFromContext(ctx).ID.String(), "limit", limitName)
}

// Invite creates an invited account under the role it names and delivers the activation link.
func (m MutationResolvers) Invite(
	ctx context.Context, email, name string, requestedRole *string,
) (*model.InvitePayload, error) {
	roleName := role.Member.String()
	if requestedRole != nil {
		roleName = *requestedRole
	}
	if err := m.root.refuseGrant(authkit.IdentityFromContext(ctx).Role, roleName); err != nil {
		return nil, err
	}
	if err := m.checkInvitationLimits(ctx, m.root.invitationLimits()); err != nil {
		return nil, err
	}
	token, err := m.root.Onboarding.InviteInto(ctx, sdk.TenantOrDefault(ctx), email, name, roleName)
	if errors.Is(err, gouncer.ErrEmailTaken) {
		return m.resend(ctx, email)
	}
	if err != nil {
		return nil, err
	}
	return m.deliverInvite(ctx, email, name, token)
}

// ResendInvite replaces a pending account's activation link, answering every address the same way.
func (m MutationResolvers) ResendInvite(ctx context.Context, email string) (*model.InvitePayload, error) {
	if err := m.checkInvitationLimits(ctx, m.root.resendLimits()); err != nil {
		return nil, err
	}
	return m.resend(ctx, email)
}

// resend replaces the pending token behind email, neutral for every other address and any account beyond reach.
func (m MutationResolvers) resend(ctx context.Context, email string) (*model.InvitePayload, error) {
	held, open, err := m.resendable(ctx, email)
	if err != nil {
		return nil, err
	}
	if !open {
		return deliveredPayload(), nil
	}
	token, err := m.root.Invites.ResendInvite(ctx, email)
	if errors.Is(err, gouncer.ErrUserNotFound) || errors.Is(err, authkit.ErrAlreadyActivated) {
		return deliveredPayload(), nil
	}
	if err != nil {
		return nil, err
	}
	return m.deliverInvite(ctx, held.Email, held.Name, token)
}

// resendable returns the account behind email and whether the caller shares its tenant and reaches its role.
func (m MutationResolvers) resendable(ctx context.Context, email string) (gouncer.User, bool, error) {
	held, err := m.root.Accounts.UserByEmail(ctx, normalizedEmail(email))
	if errors.Is(err, gouncer.ErrUserNotFound) {
		return gouncer.User{}, false, nil
	}
	if err != nil {
		return gouncer.User{}, false, err
	}
	actor := authkit.IdentityFromContext(ctx)
	sharing, err := m.root.sharesTenant(ctx, actor.ID, held.ID)
	if err != nil {
		return gouncer.User{}, false, err
	}
	return held, sharing && m.root.reaches(actor.Role, held.Role), nil
}

// normalizedEmail returns the address the store keys an account under.
func normalizedEmail(email string) string {
	return strings.ToLower(strings.TrimSpace(email))
}

// deliverInvite mails the activation link, or answers it for hand delivery without a mailer.
func (m MutationResolvers) deliverInvite(
	ctx context.Context, to, name string, token gouncer.Token,
) (*model.InvitePayload, error) {
	link := mail.ActivationLink(m.root.PublicURL, token.Token)
	if m.root.Mailer == nil {
		return &model.InvitePayload{Delivered: false, ActivationLink: &link}, nil
	}
	if err := m.root.Mailer.SendInvite(ctx, to, name, link); err != nil {
		m.logFailure(ctx, "invitation mail not delivered", err, "to", to)
		return nil, fmt.Errorf("sending the invitation: %w", err)
	}
	return deliveredPayload(), nil
}

// AcceptInvite spends the activation link, setting the password and starting the session.
func (m MutationResolvers) AcceptInvite(
	ctx context.Context, token, password string,
) (*model.LoginPayload, error) {
	key, err := m.checkTokenBudget(ctx)
	if err != nil {
		return nil, err
	}
	id, err := m.root.Invites.RedeemInvite(ctx, token, password)
	if refused, mappedErr := m.refuseDeadToken(key, err); refused {
		return nil, mappedErr
	}
	if err := m.refuseDeactivatedTenant(ctx, id); err != nil {
		return nil, err
	}
	cookie, err := m.root.Auth.StartSession(ctx, id)
	if err != nil {
		return nil, err
	}
	if err := setResponseCookie(ctx, cookie); err != nil {
		return nil, err
	}
	identity, err := m.root.Auth.SessionIdentity(ctx, cookie.Value)
	if err != nil {
		return nil, err
	}
	return &model.LoginPayload{Me: toAuthIdentity(identity, m.root.Roles)}, nil
}

// RequestPasswordReset asks for a reset link, answering nothing about the address.
func (m MutationResolvers) RequestPasswordReset(ctx context.Context, email string) (bool, error) {
	key := clientIPFrom(ctx)
	allowed, retryAfter, err := m.root.ResetLimiter.Check(key)
	if err != nil {
		return false, err
	}
	if !allowed {
		return false, rateLimitedError{retryAfter: retryAfter}
	}
	if err := m.root.ResetLimiter.RecordFailure(key); err != nil {
		return false, fmt.Errorf("recording the reset request: %w", err)
	}
	if m.root.Mailer == nil {
		return true, nil
	}
	held, err := m.root.Accounts.UserByEmail(ctx, normalizedEmail(email))
	if err != nil {
		m.logFailure(ctx, "reading the account behind a reset request", err)
		return true, nil
	}
	cooled, err := m.spendResetCooldown(held.Email)
	if err != nil {
		m.logFailure(ctx, "budgeting the reset mail for an address", err)
		return true, nil
	}
	if !cooled {
		return true, nil
	}
	token, err := m.root.Invites.RequestReset(ctx, email)
	if err != nil {
		m.logFailure(ctx, "issuing a reset token", err)
		return true, nil
	}
	link := mail.ResetLink(m.root.PublicURL, token.Token)
	if err := m.root.Mailer.SendReset(ctx, held.Email, held.Name, link); err != nil {
		m.logFailure(ctx, "sending the reset link", err)
	}
	return true, nil
}

// spendResetCooldown reports whether the address may be mailed now, spending its budget.
func (m MutationResolvers) spendResetCooldown(address string) (bool, error) {
	if m.root.ResetCooldown == nil {
		return true, nil
	}
	m.root.resetCooldownMu.Lock()
	defer m.root.resetCooldownMu.Unlock()
	allowed, _, err := m.root.ResetCooldown.Check(address)
	if err != nil || !allowed {
		return false, err
	}
	return true, m.root.ResetCooldown.RecordFailure(address)
}

// logFailure records what the neutral reset answer hides and an invitation mail the relay did not take.
func (m MutationResolvers) logFailure(ctx context.Context, what string, err error, attrs ...any) {
	if m.root.Logger == nil {
		return
	}
	m.root.Logger.ErrorContext(ctx, what, append([]any{"error", err}, attrs...)...)
}

// ResetPassword spends the reset link, replacing the password and ending every session.
func (m MutationResolvers) ResetPassword(ctx context.Context, token, password string) (bool, error) {
	key, err := m.checkTokenBudget(ctx)
	if err != nil {
		return false, err
	}
	_, err = m.root.Invites.RedeemReset(ctx, token, password)
	if refused, mappedErr := m.refuseDeadToken(key, err); refused {
		return false, mappedErr
	}
	return true, nil
}

// checkTokenBudget reserves a token operation for the caller's IP key.
func (m MutationResolvers) checkTokenBudget(ctx context.Context) (string, error) {
	key := clientIPFrom(ctx)
	allowed, retryAfter, err := m.root.TokenLimiter.Check(key)
	if err != nil {
		return "", err
	}
	if !allowed {
		return "", rateLimitedError{retryAfter: retryAfter}
	}
	return key, nil
}

// refuseDeadToken maps a dead link to its refusal, counting it against key.
func (m MutationResolvers) refuseDeadToken(key string, err error) (bool, error) {
	if err == nil {
		return false, nil
	}
	if errors.Is(err, gouncer.ErrTokenNotFound) || errors.Is(err, gouncer.ErrUserNotFound) {
		if recordErr := m.root.TokenLimiter.RecordFailure(key); recordErr != nil {
			return true, fmt.Errorf("recording the refused token: %w", recordErr)
		}
		return true, errTokenInvalid
	}
	return true, err
}
