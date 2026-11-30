// SPDX-License-Identifier: Elastic-2.0

package features_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/cucumber/godog"
	"github.com/gopherium/gouncer"
	"github.com/gopherium/gouncer/authkit"
	"github.com/gopherium/gouncer/authkit/ratelimit"

	"github.com/gopherium/alphone/internal/role"
)

// secondAdminEmail addresses the admin who shares the owner's workspace.
const secondAdminEmail = "second.admin@example.com"

// scenarioLimitWindow is the window every invitation and resend limit of a scenario counts over.
const scenarioLimitWindow = 24 * time.Hour

// invitationLimitMessage is the message a call past an invitation or resend limit answers.
const invitationLimitMessage = "the invitation limit is reached, try again later"

// resendAnswer is the answer a resend carries.
type resendAnswer struct {
	Data struct {
		ResendInvite struct {
			Delivered bool `json:"delivered"`
		} `json:"resendInvite"`
	} `json:"data"`
}

// limitRejection is the answer a call past a limit carries.
type limitRejection struct {
	Errors []struct {
		Message    string `json:"message"`
		Extensions struct {
			Code       string `json:"code"`
			Reason     string `json:"reason"`
			RetryAfter int    `json:"retryAfter"`
			Meta       struct {
				RetryAfter int `json:"retryAfter"`
			} `json:"meta"`
		} `json:"extensions"`
	} `json:"errors"`
}

// setLimiters sets the per account and per workspace limiters of invitations or resends on the world's resolver.
func (w *world) setLimiters(callKind string, perAccount, perWorkspace int) {
	perInviter := ratelimit.NewLimiter(ratelimit.Config{Limit: perAccount, Window: scenarioLimitWindow})
	perTenant := ratelimit.NewLimiter(ratelimit.Config{Limit: perWorkspace, Window: scenarioLimitWindow})
	if callKind == "resends" {
		w.graph.ResendLimiterPerInviter, w.graph.ResendLimiterPerTenant = perInviter, perTenant
		return
	}
	w.graph.InvitationLimiterPerInviter, w.graph.InvitationLimiterPerTenant = perInviter, perTenant
}

// addSecondAdmin stores an admin beside the owner, in the same workspace, and keeps its session.
func (w *world) addSecondAdmin(ctx context.Context) error {
	if _, err := authkit.EnsureAdmin(
		ctx, w.users, secondAdminEmail, ownerName, ownerPassword, role.Admin.String(),
	); err != nil {
		return fmt.Errorf("seeding the second admin: %w", err)
	}
	return w.signInAs(ctx, secondAdminEmail, &w.secondAdminSessionCookie)
}

// inviteAsSecondAdmin asks the second admin's session to invite one address.
func (w *world) inviteAsSecondAdmin(ctx context.Context, email, name string) error {
	if w.secondAdminSessionCookie == "" {
		return errors.New("no second admin stands in the workspace")
	}
	return w.postGraphWithCookie(ctx, w.secondAdminSessionCookie, fmt.Sprintf(
		`{"query":"mutation { invite(email: \"%s\", name: \"%s\") { delivered } }"}`, email, name))
}

// resendAsAdmin asks the admin's session to resend the invitation of one address.
func (w *world) resendAsAdmin(ctx context.Context, email string) error {
	return w.postGraphAsSession(ctx, fmt.Sprintf(
		`{"query":"mutation { resendInvite(email: \"%s\") { delivered } }"}`, email))
}

// checkInvitationLimitRejection checks that the last call was rejected as past an invitation or resend limit.
func (w *world) checkInvitationLimitRejection() error {
	var rejection limitRejection
	if err := json.Unmarshal(w.answered, &rejection); err != nil {
		return fmt.Errorf("decoding the rejection: %w", err)
	}
	if len(rejection.Errors) == 0 {
		return fmt.Errorf("the call was not rejected: %s", w.answered)
	}
	firstError := rejection.Errors[0]
	retryAfterSeconds := int((2 * scenarioLimitWindow).Seconds())
	if firstError.Message != invitationLimitMessage || firstError.Extensions.Code != "RATE_LIMITED" ||
		firstError.Extensions.Reason != "invitation_limit_reached" ||
		firstError.Extensions.RetryAfter != retryAfterSeconds ||
		firstError.Extensions.Meta.RetryAfter != retryAfterSeconds {
		return fmt.Errorf("the rejection is %s, want RATE_LIMITED invitation_limit_reached waiting %ds",
			w.answered, retryAfterSeconds)
	}
	return nil
}

// checkResendDelivered checks that the last resend answered delivered.
func (w *world) checkResendDelivered() error {
	var answer resendAnswer
	if err := json.Unmarshal(w.answered, &answer); err != nil {
		return fmt.Errorf("decoding the resend: %w", err)
	}
	if !answer.Data.ResendInvite.Delivered {
		return fmt.Errorf("the resend was not delivered: %s", w.answered)
	}
	return nil
}

// checkRelayHolds checks that the relay received exactly count mails.
func (w *world) checkRelayHolds(count int) error {
	if _, err := w.relay.WaitForMessages(count, 5*time.Second); err != nil {
		return fmt.Errorf("waiting for %d mails: %w", count, err)
	}
	if mailCount := len(w.relay.Messages()); mailCount != count {
		return fmt.Errorf("the relay holds %d mails, want %d", mailCount, count)
	}
	return nil
}

// checkAddressHasNoAccount checks that no account is stored under the address.
func (w *world) checkAddressHasNoAccount(ctx context.Context, email string) error {
	_, err := w.users.UserByEmail(ctx, email)
	if errors.Is(err, gouncer.ErrUserNotFound) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("reading the account behind %s: %w", email, err)
	}
	return fmt.Errorf("an account answers to %s, want none", email)
}

// registerInvitationLimitSteps binds the invitation limit steps beside the mail ones.
func registerInvitationLimitSteps(sc *godog.ScenarioContext, t *testing.T) {
	registerMailSteps(sc, t)

	sc.Given(`^(invitations|resends) are limited to (\d+) per account and (\d+) per workspace$`,
		func(ctx context.Context, callKind string, perAccount, perWorkspace int) error {
			worldFrom(ctx).setLimiters(callKind, perAccount, perWorkspace)
			return nil
		})

	sc.Given(`^a second admin stands in the same workspace$`, func(ctx context.Context) error {
		return worldFrom(ctx).addSecondAdmin(ctx)
	})

	sc.Step(`^the second admin invite[sd] "([^"]*)" as "([^"]*)"$`,
		func(ctx context.Context, email, name string) error {
			return worldFrom(ctx).inviteAsSecondAdmin(ctx, email, name)
		})

	sc.When(`^the admin resends the invitation to "([^"]*)"$`, func(ctx context.Context, email string) error {
		return worldFrom(ctx).resendAsAdmin(ctx, email)
	})

	sc.Then(`^the call is rejected as past the invitation limit$`, func(ctx context.Context) error {
		return worldFrom(ctx).checkInvitationLimitRejection()
	})

	sc.Then(`^the resend answers delivered$`, func(ctx context.Context) error {
		return worldFrom(ctx).checkResendDelivered()
	})

	sc.Then(`^the relay holds (\d+) mails$`, func(ctx context.Context, count int) error {
		return worldFrom(ctx).checkRelayHolds(count)
	})

	sc.Then(`^no account answers to "([^"]*)"$`, func(ctx context.Context, email string) error {
		return worldFrom(ctx).checkAddressHasNoAccount(ctx, email)
	})
}
