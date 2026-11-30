// SPDX-License-Identifier: Elastic-2.0

package main

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/gopherium/framework/gonsole/testkit"
	"github.com/gopherium/gouncer/authkit"
)

func TestMailIsOffWhenNoHostIsNamed(t *testing.T) {
	t.Parallel()

	held, err := loadRunConfig(testkit.Getenv(map[string]string{
		"ALPHONE_DATABASE_URL": "postgres://localhost/x",
	}))

	if err != nil {
		t.Fatalf("loadRunConfig() error = %v, want nil", err)
	}
	if held.mail.host != "" {
		t.Errorf("mail.host = %q, want empty", held.mail.host)
	}
}

func TestTheMailSettingsAreReadFromTheEnvironment(t *testing.T) {
	t.Parallel()

	held, err := loadRunConfig(testkit.Getenv(map[string]string{
		"ALPHONE_DATABASE_URL":      "postgres://localhost/x",
		"ALPHONE_SMTP_HOST":         "mail.example.com",
		"ALPHONE_SMTP_PORT":         "2525",
		"ALPHONE_SMTP_USERNAME":     "crm",
		"ALPHONE_SMTP_PASSWORD":     "correct horse battery",
		"ALPHONE_SMTP_FROM":         "crm@example.com",
		"ALPHONE_SMTP_TLS":          "none",
		"ALPHONE_PUBLIC_URL":        "https://crm.example.com",
		"ALPHONE_MAIL_TEMPLATE_DIR": "/srv/mail",
	}))

	if err != nil {
		t.Fatalf("loadRunConfig() error = %v, want nil", err)
	}
	want := mailSettings{
		host:        "mail.example.com",
		port:        2525,
		username:    "crm",
		password:    "correct horse battery",
		from:        "crm@example.com",
		tls:         "none",
		templateDir: "/srv/mail",
	}
	if held.mail != want {
		t.Errorf("mail = %+v, want %+v", held.mail, want)
	}
	if held.publicURL != "https://crm.example.com" {
		t.Errorf("publicURL = %q, want the configured address", held.publicURL)
	}
}

func TestTheMailDefaultsApply(t *testing.T) {
	t.Parallel()

	held, err := loadRunConfig(testkit.Getenv(map[string]string{
		"ALPHONE_DATABASE_URL": "postgres://localhost/x",
		"ALPHONE_SMTP_HOST":    "mail.example.com",
		"ALPHONE_SMTP_FROM":    "crm@example.com",
		"ALPHONE_PUBLIC_URL":   "https://crm.example.com",
	}))

	if err != nil {
		t.Fatalf("loadRunConfig() error = %v, want nil", err)
	}
	if held.mail.port != 587 {
		t.Errorf("mail.port = %d, want the submission default 587", held.mail.port)
	}
	if held.mail.tls != "mandatory" {
		t.Errorf("mail.tls = %q, want mandatory", held.mail.tls)
	}
}

func TestTheTokenLifetimesDefaultWithoutAMailer(t *testing.T) {
	t.Parallel()

	settings, err := loadRunConfig(testkit.Getenv(map[string]string{
		"ALPHONE_DATABASE_URL": "postgres://localhost/x",
	}))

	if err != nil {
		t.Fatalf("loadRunConfig() error = %v, want nil", err)
	}
	if settings.invitation.ttl != authkit.DefaultInviteTTL {
		t.Errorf("invitation.ttl = %v, want the authkit default %v", settings.invitation.ttl, authkit.DefaultInviteTTL)
	}
	if settings.reset.ttl != authkit.DefaultResetTTL {
		t.Errorf("resetTTL = %v, want the authkit default %v", settings.reset.ttl, authkit.DefaultResetTTL)
	}
}

func TestTheTokenLifetimesAreReadWithoutAMailer(t *testing.T) {
	t.Parallel()

	settings, err := loadRunConfig(testkit.Getenv(map[string]string{
		"ALPHONE_DATABASE_URL": "postgres://localhost/x",
		"ALPHONE_INVITE_TTL":   "24h",
		"ALPHONE_RESET_TTL":    "30m",
	}))

	if err != nil {
		t.Fatalf("loadRunConfig() error = %v, want nil", err)
	}
	if settings.invitation.ttl != 24*time.Hour {
		t.Errorf("invitation.ttl = %v, want 24h", settings.invitation.ttl)
	}
	if settings.reset.ttl != 30*time.Minute {
		t.Errorf("resetTTL = %v, want 30m", settings.reset.ttl)
	}
}

func TestTheTokenLifetimesRefuseAnUnreadableValue(t *testing.T) {
	t.Parallel()

	tests := map[string]map[string]string{
		"an unreadable invite lifetime": {"ALPHONE_INVITE_TTL": "a week"},
		"a zero invite lifetime":        {"ALPHONE_INVITE_TTL": "0"},
		"a negative invite lifetime":    {"ALPHONE_INVITE_TTL": "-1h"},
		"an unreadable reset lifetime":  {"ALPHONE_RESET_TTL": "soon"},
		"a zero reset lifetime":         {"ALPHONE_RESET_TTL": "0s"},
		"a negative reset lifetime":     {"ALPHONE_RESET_TTL": "-5m"},
	}
	for testName, vars := range tests {
		t.Run(testName, func(t *testing.T) {
			t.Parallel()

			vars["ALPHONE_DATABASE_URL"] = "postgres://localhost/x"

			_, err := loadRunConfig(testkit.Getenv(vars))

			if err == nil {
				t.Error("loadRunConfig() error = nil, want the lifetime refused")
			}
		})
	}
}

func TestAMailerNamesItsRequiredCompanions(t *testing.T) {
	t.Parallel()

	tests := map[string]struct {
		unset string
	}{
		"the sender address": {unset: "ALPHONE_SMTP_FROM"},
		"the public url":     {unset: "ALPHONE_PUBLIC_URL"},
	}
	want := func(unset string) string { return unset + " is required when ALPHONE_SMTP_HOST is set" }
	for testName, tt := range tests {
		t.Run(testName, func(t *testing.T) {
			t.Parallel()

			vars := map[string]string{
				"ALPHONE_DATABASE_URL": "postgres://localhost/x",
				"ALPHONE_SMTP_HOST":    "mail.example.com",
				"ALPHONE_SMTP_FROM":    "crm@example.com",
				"ALPHONE_PUBLIC_URL":   "https://crm.example.com",
			}
			delete(vars, tt.unset)

			_, err := loadRunConfig(testkit.Getenv(vars))

			if err == nil {
				t.Fatalf("loadRunConfig() without %s error = nil, want it required", tt.unset)
			}
			if err.Error() != want(tt.unset) {
				t.Errorf("error %q, want %q", err, want(tt.unset))
			}
		})
	}
}

func TestMailSettingsWithoutAHostAreRefused(t *testing.T) {
	t.Parallel()

	tests := map[string]map[string]string{
		"a stray port":     {"ALPHONE_SMTP_PORT": "2525"},
		"a stray username": {"ALPHONE_SMTP_USERNAME": "crm"},
		"a stray password": {"ALPHONE_SMTP_PASSWORD": "correct horse battery"},
		"a stray sender":   {"ALPHONE_SMTP_FROM": "crm@example.com"},
		"a stray policy":   {"ALPHONE_SMTP_TLS": "none"},
	}
	for testName, vars := range tests {
		t.Run(testName, func(t *testing.T) {
			t.Parallel()

			vars["ALPHONE_DATABASE_URL"] = "postgres://localhost/x"

			_, err := loadRunConfig(testkit.Getenv(vars))

			if err == nil {
				t.Error("loadRunConfig() error = nil, want the hostless setting refused")
			}
			if err != nil && !strings.Contains(err.Error(), "ALPHONE_SMTP_HOST") {
				t.Errorf("error %q does not point at ALPHONE_SMTP_HOST", err)
			}
		})
	}
}

func TestAMailSettingIsNamedBeforeThePublicURL(t *testing.T) {
	t.Parallel()

	tests := map[string]struct {
		vars map[string]string
		want string
	}{
		"a relay on an unreadable port": {
			vars: map[string]string{
				"ALPHONE_SMTP_HOST": "mail.example.com",
				"ALPHONE_SMTP_PORT": "abc",
				"ALPHONE_SMTP_FROM": "crm@example.com",
			},
			want: `ALPHONE_SMTP_PORT: must be a whole number, got "abc"`,
		},
		"a stray port without a relay": {
			vars: map[string]string{"ALPHONE_SMTP_PORT": "2525"},
			want: "ALPHONE_SMTP_PORT is set but ALPHONE_SMTP_HOST is not",
		},
	}
	for testName, tt := range tests {
		t.Run(testName, func(t *testing.T) {
			t.Parallel()

			tt.vars["ALPHONE_DATABASE_URL"] = "postgres://localhost/x"
			tt.vars["ALPHONE_PUBLIC_URL"] = refusedPublicURL

			_, err := loadRunConfig(testkit.Getenv(tt.vars))

			if fmt.Sprint(err) != tt.want {
				t.Errorf("loadRunConfig() error = %v, want %q", err, tt.want)
			}
		})
	}
}

func TestTheMailPortRefusesAnUnreadableValue(t *testing.T) {
	t.Parallel()

	tests := map[string]string{
		"not a number":     "the submission port",
		"zero":             "0",
		"negative":         "-25",
		"beyond the range": "70000",
	}
	for testName, raw := range tests {
		t.Run(testName, func(t *testing.T) {
			t.Parallel()

			_, err := loadRunConfig(testkit.Getenv(map[string]string{
				"ALPHONE_DATABASE_URL": "postgres://localhost/x",
				"ALPHONE_SMTP_HOST":    "mail.example.com",
				"ALPHONE_SMTP_FROM":    "crm@example.com",
				"ALPHONE_PUBLIC_URL":   "https://crm.example.com",
				"ALPHONE_SMTP_PORT":    raw,
			}))

			if err == nil {
				t.Errorf("loadRunConfig() with port %q error = nil, want it refused", raw)
			}
		})
	}
}

func TestTheTransportSecurityAcceptsEveryNamedPolicy(t *testing.T) {
	t.Parallel()

	for _, policy := range []string{"mandatory", "opportunistic", "none"} {
		t.Run(policy, func(t *testing.T) {
			t.Parallel()

			held, err := loadRunConfig(testkit.Getenv(map[string]string{
				"ALPHONE_DATABASE_URL": "postgres://localhost/x",
				"ALPHONE_SMTP_HOST":    "mail.example.com",
				"ALPHONE_SMTP_FROM":    "crm@example.com",
				"ALPHONE_PUBLIC_URL":   "https://crm.example.com",
				"ALPHONE_SMTP_TLS":     policy,
			}))

			if err != nil {
				t.Fatalf("loadRunConfig() error = %v, want nil", err)
			}
			if held.mail.tls != policy {
				t.Errorf("mail.tls = %q, want %q", held.mail.tls, policy)
			}
		})
	}
}

func TestTheTransportSecurityRefusesAnUnknownPolicy(t *testing.T) {
	t.Parallel()

	_, err := loadRunConfig(testkit.Getenv(map[string]string{
		"ALPHONE_DATABASE_URL": "postgres://localhost/x",
		"ALPHONE_SMTP_HOST":    "mail.example.com",
		"ALPHONE_SMTP_FROM":    "crm@example.com",
		"ALPHONE_PUBLIC_URL":   "https://crm.example.com",
		"ALPHONE_SMTP_TLS":     "tls13",
	}))

	if err == nil {
		t.Error("loadRunConfig() error = nil, want the policy refused")
	}
}

func TestThePublicURLRefusesAMalformedValue(t *testing.T) {
	t.Parallel()

	tests := map[string]string{
		"no scheme":         "crm.example.com",
		"a bare path":       "/crm",
		"an unknown scheme": "ftp://crm.example.com",
		"a path":            "https://crm.example.com/app",
		"an encoded slash":  "https://crm.example.com/%2F",
		"a double slash":    "https://crm.example.com//",
		"a deep path":       "https://crm.example.com/app/crm",
		"a query":           "https://crm.example.com/app?tenant=acme",
		"a bare question":   "https://crm.example.com/app?",
		"a fragment":        "https://crm.example.com/app#section",
		"a bare hash":       "https://crm.example.com/app#",
	}
	for testName, raw := range tests {
		t.Run(testName, func(t *testing.T) {
			t.Parallel()

			_, err := loadRunConfig(testkit.Getenv(map[string]string{
				"ALPHONE_DATABASE_URL": "postgres://localhost/x",
				"ALPHONE_SMTP_HOST":    "mail.example.com",
				"ALPHONE_SMTP_FROM":    "crm@example.com",
				"ALPHONE_PUBLIC_URL":   raw,
			}))

			if err == nil {
				t.Errorf("loadRunConfig() with public url %q error = nil, want it refused", raw)
			}
		})
	}
}

func TestThePublicURLDropsItsTrailingSlash(t *testing.T) {
	t.Parallel()

	held, err := loadRunConfig(testkit.Getenv(map[string]string{
		"ALPHONE_DATABASE_URL": "postgres://localhost/x",
		"ALPHONE_SMTP_HOST":    "mail.example.com",
		"ALPHONE_SMTP_FROM":    "crm@example.com",
		"ALPHONE_PUBLIC_URL":   "https://crm.example.com/",
	}))

	if err != nil {
		t.Fatalf("loadRunConfig() error = %v, want nil", err)
	}
	if held.publicURL != "https://crm.example.com" {
		t.Errorf("publicURL = %q, want the slash dropped", held.publicURL)
	}
}

func TestTheResetBudgetDefaults(t *testing.T) {
	t.Parallel()

	held, err := loadRunConfig(testkit.Getenv(map[string]string{
		"ALPHONE_DATABASE_URL": "postgres://localhost/x",
	}))

	if err != nil {
		t.Fatalf("loadRunConfig() error = %v, want nil", err)
	}
	if held.reset.attempts != 3 {
		t.Errorf("resetAttempts = %d, want the tight default 3", held.reset.attempts)
	}
}

func TestTheResetBudgetIsReadFromTheEnvironment(t *testing.T) {
	t.Parallel()

	held, err := loadRunConfig(testkit.Getenv(map[string]string{
		"ALPHONE_DATABASE_URL":   "postgres://localhost/x",
		"ALPHONE_RESET_ATTEMPTS": "5",
	}))

	if err != nil {
		t.Fatalf("loadRunConfig() error = %v, want nil", err)
	}
	if held.reset.attempts != 5 {
		t.Errorf("resetAttempts = %d, want 5", held.reset.attempts)
	}
}

func TestTheResetBudgetRefusesAnUnreadableValue(t *testing.T) {
	t.Parallel()

	for testName, raw := range map[string]string{
		"not a number": "a few",
		"zero":         "0",
		"negative":     "-1",
	} {
		t.Run(testName, func(t *testing.T) {
			t.Parallel()

			_, err := loadRunConfig(testkit.Getenv(map[string]string{
				"ALPHONE_DATABASE_URL":   "postgres://localhost/x",
				"ALPHONE_RESET_ATTEMPTS": raw,
			}))

			if err == nil {
				t.Errorf("loadRunConfig() with %q error = nil, want it refused", raw)
			}
		})
	}
}

func TestTheResetBudgetRidesTheTokenLifetime(t *testing.T) {
	t.Parallel()

	held := resetBudget(runConfig{reset: resetSettings{attempts: 5, ttl: 30 * time.Minute}})

	if held.Limit != 5 || held.Window != 30*time.Minute {
		t.Errorf("resetBudget() = %+v, want limit 5 over 30m", held)
	}
}

func TestTheResetStackDefaults(t *testing.T) {
	t.Parallel()

	held, err := loadRunConfig(testkit.Getenv(map[string]string{
		"ALPHONE_DATABASE_URL": "postgres://localhost/x",
	}))

	if err != nil {
		t.Fatalf("loadRunConfig() error = %v, want nil", err)
	}
	if held.reset.links != 3 {
		t.Errorf("resetLinks = %d, want the default 3", held.reset.links)
	}
	if held.reset.cooldown != time.Minute {
		t.Errorf("resetCooldown = %v, want the default one minute", held.reset.cooldown)
	}
}

func TestTheResetStackIsReadFromTheEnvironment(t *testing.T) {
	t.Parallel()

	held, err := loadRunConfig(testkit.Getenv(map[string]string{
		"ALPHONE_DATABASE_URL":   "postgres://localhost/x",
		"ALPHONE_RESET_LINKS":    "5",
		"ALPHONE_RESET_COOLDOWN": "30s",
	}))

	if err != nil {
		t.Fatalf("loadRunConfig() error = %v, want nil", err)
	}
	if held.reset.links != 5 {
		t.Errorf("resetLinks = %d, want 5", held.reset.links)
	}
	if held.reset.cooldown != 30*time.Second {
		t.Errorf("resetCooldown = %v, want 30s", held.reset.cooldown)
	}
}

func TestTheResetStackRefusesAnUnreadableValue(t *testing.T) {
	t.Parallel()

	tests := map[string]map[string]string{
		"links not a number":  {"ALPHONE_RESET_LINKS": "a few"},
		"links zero":          {"ALPHONE_RESET_LINKS": "0"},
		"links negative":      {"ALPHONE_RESET_LINKS": "-1"},
		"cooldown unreadable": {"ALPHONE_RESET_COOLDOWN": "soon"},
		"cooldown negative":   {"ALPHONE_RESET_COOLDOWN": "-1m"},
	}
	for testName, vars := range tests {
		t.Run(testName, func(t *testing.T) {
			t.Parallel()

			vars["ALPHONE_DATABASE_URL"] = "postgres://localhost/x"

			if _, err := loadRunConfig(testkit.Getenv(vars)); err == nil {
				t.Error("loadRunConfig() error = nil, want the setting refused")
			}
		})
	}
}

func TestTheResetCooldownRidesItsOwnWindow(t *testing.T) {
	t.Parallel()

	held := resetCooldownBudget(runConfig{reset: resetSettings{cooldown: 30 * time.Second}})

	if held.Limit != 1 || held.Window != 30*time.Second {
		t.Errorf("resetCooldownBudget() = %+v, want one mail per 30s", held)
	}
}

func TestTheInvitationLimitsDefault(t *testing.T) {
	t.Parallel()

	settings, err := loadRunConfig(testkit.Getenv(map[string]string{
		"ALPHONE_DATABASE_URL": "postgres://localhost/x",
	}))

	if err != nil {
		t.Fatalf("loadRunConfig() error = %v, want nil", err)
	}
	want := invitationSettings{
		ttl:               authkit.DefaultInviteTTL,
		invitesPerInviter: 10,
		invitesPerTenant:  20,
		resendsPerInviter: 5,
		resendsPerTenant:  10,
		window:            24 * time.Hour,
	}
	if settings.invitation != want {
		t.Errorf("invitation = %+v, want the defaults %+v", settings.invitation, want)
	}
}

func TestTheInvitationLimitsAreReadFromTheEnvironment(t *testing.T) {
	t.Parallel()

	settings, err := loadRunConfig(testkit.Getenv(map[string]string{
		"ALPHONE_DATABASE_URL":               "postgres://localhost/x",
		"ALPHONE_INVITE_TTL":                 "48h",
		"ALPHONE_INVITES_PER_INVITER":        "3",
		"ALPHONE_INVITES_PER_TENANT":         "7",
		"ALPHONE_INVITE_RESENDS_PER_INVITER": "2",
		"ALPHONE_INVITE_RESENDS_PER_TENANT":  "4",
		"ALPHONE_INVITE_LIMIT_WINDOW":        "6h",
	}))

	if err != nil {
		t.Fatalf("loadRunConfig() error = %v, want nil", err)
	}
	want := invitationSettings{
		ttl:               48 * time.Hour,
		invitesPerInviter: 3,
		invitesPerTenant:  7,
		resendsPerInviter: 2,
		resendsPerTenant:  4,
		window:            6 * time.Hour,
	}
	if settings.invitation != want {
		t.Errorf("invitation = %+v, want %+v", settings.invitation, want)
	}
}

func TestAMalformedInvitationLimitIsRejectedWithItsName(t *testing.T) {
	t.Parallel()

	tests := map[string]struct {
		key string
		raw string
	}{
		"invitations per inviter in words": {"ALPHONE_INVITES_PER_INVITER", "a few"},
		"no invitations per inviter":       {"ALPHONE_INVITES_PER_INVITER", "0"},
		"negative invitations per tenant":  {"ALPHONE_INVITES_PER_TENANT", "-1"},
		"resends per inviter in words":     {"ALPHONE_INVITE_RESENDS_PER_INVITER", "many"},
		"no resends per tenant":            {"ALPHONE_INVITE_RESENDS_PER_TENANT", "0"},
		"a window in words":                {"ALPHONE_INVITE_LIMIT_WINDOW", "a day"},
		"no window":                        {"ALPHONE_INVITE_LIMIT_WINDOW", "0s"},
		"a negative window":                {"ALPHONE_INVITE_LIMIT_WINDOW", "-1h"},
	}
	for testName, tc := range tests {
		t.Run(testName, func(t *testing.T) {
			t.Parallel()

			_, err := loadRunConfig(testkit.Getenv(map[string]string{
				"ALPHONE_DATABASE_URL": "postgres://localhost/x",
				tc.key:                 tc.raw,
			}))

			if err == nil || !strings.HasPrefix(err.Error(), tc.key+": ") {
				t.Errorf("loadRunConfig() with %s=%q error = %v, want it rejected naming %s", tc.key, tc.raw, err, tc.key)
			}
		})
	}
}

func TestEachInvitationLimitCountsOverTheWindow(t *testing.T) {
	t.Parallel()

	invitation := invitationSettings{window: 6 * time.Hour}

	if got := invitation.budget(7); got.Limit != 7 || got.Window != 6*time.Hour {
		t.Errorf("budget(7) = %+v, want limit 7 over 6h", got)
	}
}
