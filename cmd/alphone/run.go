// SPDX-License-Identifier: Elastic-2.0

package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/gopherium/framework/goncierge"
	"github.com/gopherium/framework/gonsole"
	"github.com/gopherium/framework/pluginkit"
	"github.com/gopherium/gouncer/authkit"
	"github.com/gopherium/gouncer/authkit/ratelimit"

	"github.com/gopherium/alphone/graph"
	"github.com/gopherium/alphone/internal/contact"
	"github.com/gopherium/alphone/internal/encryption"
	"github.com/gopherium/alphone/internal/graphres"
	"github.com/gopherium/alphone/internal/graphroot"
	"github.com/gopherium/alphone/internal/postgres"
	"github.com/gopherium/alphone/internal/role"
	"github.com/gopherium/alphone/internal/server"
	"github.com/gopherium/alphone/internal/storage"
	"github.com/gopherium/alphone/internal/tenant"
	"github.com/gopherium/alphone/internal/version"
	"github.com/gopherium/alphone/internal/webhook"
	"github.com/gopherium/alphone/sdk"
)

// registerPlugins registers every compiled plugin, answering the ones that registered and an error naming each failure.
func registerPlugins(deps sdk.Deps) ([]sdk.Plugin, error) {
	return graphroot.Register(pluginRegistrations, func(id string) sdk.Deps {
		pluginDeps := deps
		if pub, ok := deps.Events.(pluginPublisher); ok {
			pub.plugin = id
			pluginDeps.Events = pub
		}
		return pluginDeps
	})
}

// run starts the server and serves until ctx is cancelled or serving fails.
func run(
	ctx context.Context,
	getenv func(string) string,
	stderr io.Writer,
	plugins func(sdk.Deps) ([]sdk.Plugin, error),
) error {
	logger := slog.New(slog.NewTextHandler(stderr, nil))

	settings, err := loadRunConfig(getenv)
	if err != nil {
		return err
	}

	built, err := compose(ctx, composeConfig{
		composeSettings: settings.composeSettings,
		databaseURL:     settings.databaseURL,
		getenv:          getenv,
		roles:           role.NewRegistry(),
		logger:          logger,
	}, plugins)
	if built.failed != nil {
		err = errors.Join(fmt.Errorf("register plugins: %w", built.failed), err)
	}
	if err != nil {
		return errors.Join(err, abandon(ctx, built, settings.serving.StopGrace))
	}
	defer built.close()
	host := pluginkit.NewHost(built.registered...)
	if err := migrate(ctx, settings.databaseURL); err != nil {
		return errors.Join(err, gonsole.StopHost(ctx, host, settings.serving.StopGrace))
	}
	if err := built.files.Check(ctx); err != nil {
		return errors.Join(err, gonsole.StopHost(ctx, host, settings.serving.StopGrace))
	}

	built.worker.Start()
	defer built.worker.Stop()
	built.sweeper.Start()
	defer built.sweeper.Stop()
	reaper := authkit.NewReaper(built.users, authkit.ReaperConfig{Logger: logger})
	reaper.Start()
	defer reaper.Stop()

	if err := host.Start(ctx, settings.serving.StopGrace); err != nil {
		return fmt.Errorf("start plugins: %w", err)
	}

	auth := authkit.New(authConfig(built))
	graphRoot, err := graphroot.FromPlugins(graphResolver(settings, built, auth, logger), built.registered)
	if err != nil {
		return errors.Join(
			fmt.Errorf("compose graph root: %w", err), gonsole.StopHost(ctx, host, settings.serving.StopGrace))
	}

	serverConfig := serverConfigOf(settings, built, host, auth, graphRoot, logger)
	httpServer := httpServerFrom(settings, server.NewServer(serverConfig))
	return gonsole.Serve(ctx, httpServer, settings.serving, host.Stop, logger)
}

// inviteConfigOf returns the invitation and reset lifetimes the settings name over the store and roles compose built.
func inviteConfigOf(settings runConfig, composeResult composed) authkit.InvitesConfig {
	return authkit.InvitesConfig{
		Store:           composeResult.users,
		InviteTTL:       settings.invitation.ttl,
		ResetTTL:        settings.reset.ttl,
		ResetTokensLive: settings.reset.links,
		Roles:           composeResult.roles,
	}
}

// graphResolver returns the core graph resolver over what compose built, the login handlers and the settings.
func graphResolver(
	settings runConfig, composeResult composed, auth *authkit.Handlers, logger *slog.Logger,
) *graphres.Resolver {
	inviteConfig := inviteConfigOf(settings, composeResult)
	invitation := settings.invitation
	return &graphres.Resolver{
		Version:                     version.Version(),
		Contacts:                    composeResult.contacts,
		Tasks:                       composeResult.tasks,
		Webhooks:                    composeResult.webhooks,
		WebhookGuard:                composeResult.webhookGuard,
		Tenants:                     composeResult.tenants,
		Tokens:                      composeResult.tokens,
		Events:                      composeResult.events,
		Live:                        composeResult.hub,
		Auth:                        auth,
		Admin:                       authkit.NewAdmin(adminConfig(composeResult)),
		Invites:                     authkit.NewInvites(inviteConfig),
		Onboarding:                  postgres.NewOnboarding(composeResult.pool, inviteConfig),
		Accounts:                    composeResult.users,
		Mailer:                      composeResult.mailer,
		PublicURL:                   settings.publicURL,
		Settings:                    postgres.NewUserSettingStore(composeResult.pool),
		LoginLimiter:                ratelimit.NewLimiter(ratelimit.Config{}),
		TokenLimiter:                ratelimit.NewLimiter(ratelimit.Config{}),
		ResetLimiter:                ratelimit.NewLimiter(resetBudget(settings)),
		ResetCooldown:               ratelimit.NewLimiter(resetCooldownBudget(settings)),
		InvitationLimiterPerInviter: ratelimit.NewLimiter(invitation.budget(invitation.invitesPerInviter)),
		InvitationLimiterPerTenant:  ratelimit.NewLimiter(invitation.budget(invitation.invitesPerTenant)),
		ResendLimiterPerInviter:     ratelimit.NewLimiter(invitation.budget(invitation.resendsPerInviter)),
		ResendLimiterPerTenant:      ratelimit.NewLimiter(invitation.budget(invitation.resendsPerTenant)),
		Logger:                      logger,
		Paging:                      settings.paging,
		Screens:                     settings.screens,
		Legal:                       settings.legal,
		Roles:                       composeResult.roles,
		HiddenScreens:               screensHidden(composeResult.registered, settings.hooks, logger),
	}
}

// screensHidden returns the read of the plugins that hide their screens through one hook, panicking on bad settings.
func screensHidden(registered []sdk.Plugin, hooks hookSettings, logger *slog.Logger) func(context.Context) []string {
	hook, err := pluginkit.NewHook[graphres.ScreenGated](graphres.ScreensHook, registered, pluginkit.HookSettings{
		Budget: hooks.screensBudget, TimedFirings: hooks.timedFirings, Report: graphres.LogHookFailure(logger),
	})
	if err != nil {
		panic(err.Error())
	}
	return func(ctx context.Context) []string {
		return pluginkit.Filter(ctx, hook, []string{}, graphres.HideScreens)
	}
}

// serverConfigOf returns the server settings over what compose built, the host, the logins, the graph root and logger.
func serverConfigOf(
	settings runConfig, built composed, host *pluginkit.Host, auth *authkit.Handlers, graphRoot graph.ResolverRoot,
	logger *slog.Logger,
) server.Config {
	cfg := settings.serverConfig()
	cfg.Version = version.Version()
	cfg.Users = built.users
	cfg.Tenants = built.tenants
	cfg.Auth = auth
	cfg.GraphRoot = graphRoot
	cfg.Tokens = built.tokens
	cfg.Plugins = host.Routes()
	cfg.PluginPublicPaths = host.PublicPaths()
	cfg.PluginAreas = pluginAreas(built.registered)
	cfg.FieldSources = fieldSources(built.registered)
	cfg.Roles = built.roles
	cfg.Logger = logger
	if settings.webDir != "" {
		cfg.Web = os.DirFS(settings.webDir)
	}
	return cfg
}

// pluginAreas returns the scope area every registered plugin holds its routes to.
func pluginAreas(registered []sdk.Plugin) map[string]string {
	areas := map[string]string{}
	for _, plugin := range registered {
		if named, ok := plugin.(sdk.AreaProvider); ok {
			areas[plugin.ID()] = named.Area()
		}
	}
	return areas
}

// authConfig returns the login configuration the server serves sessions under, over the store and roles compose built.
func authConfig(built composed) authkit.Config {
	return authkit.Config{
		Store:        built.users,
		CookieName:   server.SessionCookieName,
		Privileged:   built.roles.HoldersOf(role.ManageUsers),
		Capabilities: built.roles,
	}
}

// adminConfig returns the administration configuration guarding the privileged cover over the roles compose built.
func adminConfig(built composed) authkit.AdminConfig {
	return authkit.AdminConfig{
		Store:      built.users,
		Privileged: built.roles.HoldersOf(role.ManageUsers),
		Roles:      built.roles,
	}
}

// fieldSources returns every registered plugin serving runtime defined fields.
func fieldSources(registered []sdk.Plugin) []sdk.FieldSource {
	var sources []sdk.FieldSource
	for _, plugin := range registered {
		if source, ok := plugin.(sdk.FieldSource); ok {
			sources = append(sources, source)
		}
	}
	return sources
}

// wireFieldProviders hands every registered field provider to every consumer.
func wireFieldProviders(registered []sdk.Plugin) {
	var providers []sdk.FieldProvider
	for _, plugin := range registered {
		if provider, ok := plugin.(sdk.FieldProvider); ok {
			providers = append(providers, provider)
		}
	}
	for _, plugin := range registered {
		if consumer, ok := plugin.(sdk.FieldConsumer); ok {
			consumer.UseFieldProviders(providers)
		}
	}
}

// wireTenantGate hands the host's tenant gate to every plugin taking one.
func wireTenantGate(registered []sdk.Plugin, gate sdk.TenantGate) {
	for _, plugin := range registered {
		if consumer, ok := plugin.(sdk.TenantGateConsumer); ok {
			consumer.UseTenantGate(gate)
		}
	}
}

// wireRoleChecker hands the host's role checker to every plugin taking one.
func wireRoleChecker(registered []sdk.Plugin, checker sdk.RoleChecker) {
	for _, plugin := range registered {
		if consumer, ok := plugin.(sdk.RoleCheckerConsumer); ok {
			consumer.UseRoleChecker(checker)
		}
	}
}

// roleCheckerBridge answers the plugins' role checks from the host's registry, offering none of its writes.
type roleCheckerBridge struct {
	registry *goncierge.Registry
}

// Known reports whether any source declared the role.
func (b roleCheckerBridge) Known(name string) bool {
	return b.registry.Known(name)
}

// Outranks reports whether the caller carries every capability the target carries.
func (b roleCheckerBridge) Outranks(caller, target string) bool {
	return b.registry.Outranks(caller, target)
}

// wireCredentialProviders hands every registered credential provider to every consumer.
func wireCredentialProviders(registered []sdk.Plugin) {
	var providers []sdk.CredentialProvider
	for _, plugin := range registered {
		if provider, ok := plugin.(sdk.CredentialProvider); ok {
			providers = append(providers, provider)
		}
	}
	for _, plugin := range registered {
		if consumer, ok := plugin.(sdk.CredentialConsumer); ok {
			consumer.UseCredentialProviders(providers)
		}
	}
}

// runConfig carries the environment-derived settings of the server.
type runConfig struct {
	composeSettings
	databaseURL    string
	addr           string
	webDir         string
	trustedProxies []string
	graphiql       bool
	invitation     invitationSettings
	reset          resetSettings
	screens        graphres.Screens
	legal          graphres.LegalLinks
	graph          graphSettings
	hooks          hookSettings
	serving        gonsole.Timeouts
}

// composeSettings carries the settings compose hands the plugins and the stores it builds.
type composeSettings struct {
	machineGrace      time.Duration
	tenants           tenantSettings
	contactMatchMax   int
	publicURL         string
	mail              mailSettings
	webhookHosts      webhook.AllowList
	webhookPayloadAge time.Duration
	paging            graphres.Paging
	storage           storage.Settings
	encryption        *encryption.Keys
}

// servingDefaults are the HTTP timeouts and shutdown graces the server runs under when the environment names none.
var servingDefaults = gonsole.Timeouts{
	ReadHeader: 10 * time.Second, Read: 30 * time.Second, Idle: 2 * time.Minute,
	Grace: 10 * time.Second, CancelGrace: 5 * time.Second, StopGrace: 5 * time.Second,
}

// settingsEnv returns the reader of the settings under the program prefix.
func settingsEnv(getenv func(string) string) gonsole.Env {
	return gonsole.Env{Prefix: "ALPHONE_", Getenv: getenv}
}

// httpServerFrom returns the HTTP server for the handler at the address and under the timeouts the settings name.
func httpServerFrom(settings runConfig, handler http.Handler) *http.Server {
	return gonsole.NewServer(settings.addr, handler, settings.serving)
}

// tenantSettings bounds the per-tenant state plugins and the graph keep in memory.
type tenantSettings struct {
	held    int
	refresh time.Duration
}

// serverConfig returns the server settings the run config carries, for run to complete.
func (c runConfig) serverConfig() server.Config {
	return server.Config{
		TrustedProxies:    c.trustedProxies,
		GraphiQL:          c.graphiql,
		TenantsHeld:       c.tenants.held,
		Graph:             c.graph.bounds,
		MaxStreamLifetime: c.graph.streamLifetime,
		MaxStreamsPerUser: c.graph.streamsPerUser,
	}
}

// loadTenantSettings reads how many tenants' state to keep in memory and how long to keep one.
func loadTenantSettings(env gonsole.Env) (tenantSettings, error) {
	held, err := env.Count("TENANTS_HELD", sdk.DefaultTenantsHeld)
	if err != nil {
		return tenantSettings{}, err
	}
	refresh, err := env.Duration("TENANTS_REFRESH", sdk.DefaultTenantsRefresh)
	if err != nil {
		return tenantSettings{}, err
	}
	return tenantSettings{held: held, refresh: refresh}, nil
}

// invitationSettings names the lifetime of an invitation link and the limits invitations and resends count against.
type invitationSettings struct {
	ttl               time.Duration
	invitesPerInviter int
	invitesPerTenant  int
	resendsPerInviter int
	resendsPerTenant  int
	window            time.Duration
}

// budget returns the rate limit allowing count calls per key in the window the invitation limits count over.
func (s invitationSettings) budget(count int) ratelimit.Config {
	return ratelimit.Config{Limit: count, Window: s.window}
}

// defaultInvitesPerInviter caps the invitations one inviting account sends in one window.
const defaultInvitesPerInviter = 10

// defaultInvitesPerTenant caps the invitations one tenant sends in one window.
const defaultInvitesPerTenant = 20

// defaultInviteResendsPerInviter caps the invitation resends one inviting account sends in one window.
const defaultInviteResendsPerInviter = 5

// defaultInviteResendsPerTenant caps the invitation resends one tenant sends in one window.
const defaultInviteResendsPerTenant = 10

// defaultInviteLimitWindow is the window the invitation and resend limits count over.
const defaultInviteLimitWindow = 24 * time.Hour

// resetSettings names the lifetime, stack and rate the reset links ride under.
type resetSettings struct {
	ttl      time.Duration
	attempts int
	links    int
	cooldown time.Duration
}

// mailSettings names the relay and sender identity mail rides on.
type mailSettings struct {
	host        string
	port        int
	username    string
	password    string
	from        string
	tls         string
	templateDir string
}

// defaultMailPort is the submission port a relay listens on when the environment names none.
const defaultMailPort = 587

// highestPort is the highest TCP port a relay can listen on.
const highestPort = 65535

// parseMailTLS reads the transport security policy.
func parseMailTLS(value string) (string, error) {
	switch value {
	case "mandatory", "opportunistic", "none":
		return value, nil
	}
	return "", fmt.Errorf("must be mandatory, opportunistic or none, got %q", value)
}

// resetCooldownBudget answers the rate limit reset mail to one address rides under.
func resetCooldownBudget(settings runConfig) ratelimit.Config {
	return ratelimit.Config{Limit: 1, Window: settings.reset.cooldown}
}

// resetBudget answers the rate limit reset requests ride under.
func resetBudget(settings runConfig) ratelimit.Config {
	return ratelimit.Config{Limit: settings.reset.attempts, Window: settings.reset.ttl}
}

// defaultResetAttempts caps reset requests per client within one token lifetime.
const defaultResetAttempts = 3

// defaultResetLinks caps the reset links standing for one account at once.
const defaultResetLinks = 3

// defaultResetCooldown spaces the reset mail one address may receive.
const defaultResetCooldown = time.Minute

// parsePublicURL reads the address people reach the application at, without its trailing slash.
func parsePublicURL(value string) (string, error) {
	held, err := url.Parse(value)
	if err != nil {
		return "", fmt.Errorf("must be a URL: %w", err)
	}
	if (held.Scheme != "http" && held.Scheme != "https") || held.Host == "" {
		return "", fmt.Errorf("must be an http or https address, got %q", value)
	}
	if strings.ContainsAny(value, "?#") {
		return "", fmt.Errorf("must carry no query or fragment, got %q", value)
	}
	if escaped := held.EscapedPath(); escaped != "" && escaped != "/" {
		return "", fmt.Errorf("must name a site root, got %q", value)
	}
	return strings.TrimSuffix(value, "/"), nil
}

// loadMailSettings reads the mail relay settings from the environment.
func loadMailSettings(env gonsole.Env) (mailSettings, error) {
	host := env.Value("SMTP_HOST")
	if host == "" {
		for _, name := range []string{"SMTP_PORT", "SMTP_USERNAME", "SMTP_PASSWORD", "SMTP_FROM", "SMTP_TLS"} {
			if env.Value(name) != "" {
				return mailSettings{}, fmt.Errorf("%s is set but %s is not", env.Key(name), env.Key("SMTP_HOST"))
			}
		}
		return mailSettings{}, nil
	}
	port, err := env.Count("SMTP_PORT", defaultMailPort, gonsole.AtMost(highestPort))
	if err != nil {
		return mailSettings{}, err
	}
	tlsPolicy, err := gonsole.Parse(env, "SMTP_TLS", "mandatory", parseMailTLS)
	if err != nil {
		return mailSettings{}, err
	}
	from := env.Value("SMTP_FROM")
	if from == "" {
		return mailSettings{}, fmt.Errorf("%s is required when %s is set", env.Key("SMTP_FROM"), env.Key("SMTP_HOST"))
	}
	return mailSettings{
		host:        host,
		port:        port,
		username:    env.Value("SMTP_USERNAME"),
		password:    env.Value("SMTP_PASSWORD"),
		from:        from,
		tls:         tlsPolicy,
		templateDir: env.Value("MAIL_TEMPLATE_DIR"),
	}, nil
}

// loadMailAndPublicURL reads the mail relay settings and the address people reach the application at.
func loadMailAndPublicURL(env gonsole.Env) (mailSettings, string, error) {
	mail, err := loadMailSettings(env)
	if err != nil {
		return mailSettings{}, "", err
	}
	publicURL, err := loadPublicURL(env, mail)
	return mail, publicURL, err
}

// loadWebhookSettings reads the internal addresses webhooks may reach and how long a settled delivery keeps a payload.
func loadWebhookSettings(env gonsole.Env) (webhook.AllowList, time.Duration, error) {
	hosts, err := gonsole.Parse(env, "WEBHOOK_ALLOWED_HOSTS", webhook.AllowList{}, webhook.ParseAllowList)
	if err != nil {
		return webhook.AllowList{}, 0, err
	}
	payloadAge, err := env.Duration("WEBHOOK_PAYLOAD_AGE", webhook.DefaultPayloadAge)
	return hosts, payloadAge, err
}

// loadPublicURL reads the address people reach the application at, which a mail relay requires.
func loadPublicURL(env gonsole.Env, mail mailSettings) (string, error) {
	publicURL, err := gonsole.Parse(env, "PUBLIC_URL", "", parsePublicURL)
	if err != nil {
		return "", err
	}
	if mail.host != "" && publicURL == "" {
		return "", fmt.Errorf("%s is required when %s is set", env.Key("PUBLIC_URL"), env.Key("SMTP_HOST"))
	}
	return publicURL, nil
}

// loadComposeSettings reads the settings compose hands the plugins and the stores it builds.
func loadComposeSettings(env gonsole.Env) (composeSettings, error) {
	machineGrace, err := env.Duration("TENANT_MACHINE_GRACE", tenant.DefaultMachineGrace, gonsole.AllowZero())
	if err != nil {
		return composeSettings{}, err
	}
	tenants, err := loadTenantSettings(env)
	if err != nil {
		return composeSettings{}, err
	}
	contactMatchMax, err := env.Count("CONTACT_MATCH_MAX", contact.DefaultMatchMax, gonsole.AtMost(math.MaxInt32))
	if err != nil {
		return composeSettings{}, err
	}
	mail, publicURL, err := loadMailAndPublicURL(env)
	if err != nil {
		return composeSettings{}, err
	}
	webhookHosts, payloadAge, err := loadWebhookSettings(env)
	if err != nil {
		return composeSettings{}, err
	}
	paging, err := loadPaging(env)
	if err != nil {
		return composeSettings{}, err
	}
	files, err := loadStorageSettings(env)
	if err != nil {
		return composeSettings{}, err
	}
	keys, err := loadEncryptionKeys(env)
	return composeSettings{
		machineGrace: machineGrace, tenants: tenants, contactMatchMax: contactMatchMax,
		publicURL: publicURL, mail: mail, webhookHosts: webhookHosts, webhookPayloadAge: payloadAge,
		paging: paging, storage: files, encryption: keys,
	}, err
}

// loadRunConfig reads the server settings from the environment.
func loadRunConfig(getenv func(string) string) (runConfig, error) {
	env := settingsEnv(getenv)
	databaseURL, err := env.Required("DATABASE_URL")
	if err != nil {
		return runConfig{}, err
	}
	trustedProxies, err := gonsole.Parse(env, "TRUSTED_PROXIES", nil, ratelimit.ParseTrustedProxies)
	if err != nil {
		return runConfig{}, err
	}
	settingsForCompose, err := loadComposeSettings(env)
	if err != nil {
		return runConfig{}, err
	}
	invitation, err := loadInvitationSettings(env)
	if err != nil {
		return runConfig{}, err
	}
	resetLinkSettings, err := loadResetSettings(env)
	if err != nil {
		return runConfig{}, err
	}
	screens, err := loadScreens(env, settingsForCompose.paging.Cap)
	if err != nil {
		return runConfig{}, err
	}
	graph, err := loadGraphSettings(env)
	if err != nil {
		return runConfig{}, err
	}
	legalLinks, err := loadLegalLinks(env, graph.bounds.AnonymousAnswerMaxBytes)
	if err != nil {
		return runConfig{}, err
	}
	hooks, err := loadHookSettings(env)
	if err != nil {
		return runConfig{}, err
	}
	timeouts, err := env.Timeouts(servingDefaults)
	return runConfig{
		composeSettings: settingsForCompose,
		databaseURL:     databaseURL,
		addr:            valueOr(env, "ADDR", "localhost:8080"),
		webDir:          env.Value("WEB_DIR"),
		trustedProxies:  trustedProxies,
		graphiql:        env.Value("DEV_GRAPHIQL") != "",
		invitation:      invitation,
		reset:           resetLinkSettings,
		screens:         screens,
		legal:           legalLinks,
		graph:           graph,
		hooks:           hooks,
		serving:         timeouts,
	}, err
}

// loadInvitationSettings reads the invitation link lifetime and the invitation and resend limits from the environment.
func loadInvitationSettings(env gonsole.Env) (invitationSettings, error) {
	ttl, err := env.Duration("INVITE_TTL", authkit.DefaultInviteTTL)
	if err != nil {
		return invitationSettings{}, err
	}
	invitesPerInviter, err := env.Count("INVITES_PER_INVITER", defaultInvitesPerInviter)
	if err != nil {
		return invitationSettings{}, err
	}
	invitesPerTenant, err := env.Count("INVITES_PER_TENANT", defaultInvitesPerTenant)
	if err != nil {
		return invitationSettings{}, err
	}
	resendsPerInviter, err := env.Count("INVITE_RESENDS_PER_INVITER", defaultInviteResendsPerInviter)
	if err != nil {
		return invitationSettings{}, err
	}
	resendsPerTenant, err := env.Count("INVITE_RESENDS_PER_TENANT", defaultInviteResendsPerTenant)
	if err != nil {
		return invitationSettings{}, err
	}
	window, err := env.Duration("INVITE_LIMIT_WINDOW", defaultInviteLimitWindow)
	if err != nil {
		return invitationSettings{}, err
	}
	return invitationSettings{
		ttl: ttl, invitesPerInviter: invitesPerInviter, invitesPerTenant: invitesPerTenant,
		resendsPerInviter: resendsPerInviter, resendsPerTenant: resendsPerTenant, window: window,
	}, nil
}

// valueOr returns the setting's value, or fallback when it is empty.
func valueOr(env gonsole.Env, name, fallback string) string {
	if value := env.Value(name); value != "" {
		return value
	}
	return fallback
}

// loadResetSettings reads the reset link lifetime, stack and rates from the environment.
func loadResetSettings(env gonsole.Env) (resetSettings, error) {
	ttl, err := env.Duration("RESET_TTL", authkit.DefaultResetTTL)
	if err != nil {
		return resetSettings{}, err
	}
	attempts, err := env.Count("RESET_ATTEMPTS", defaultResetAttempts)
	if err != nil {
		return resetSettings{}, err
	}
	links, err := env.Count("RESET_LINKS", defaultResetLinks)
	if err != nil {
		return resetSettings{}, err
	}
	cooldown, err := env.Duration("RESET_COOLDOWN", defaultResetCooldown)
	if err != nil {
		return resetSettings{}, err
	}
	return resetSettings{ttl: ttl, attempts: attempts, links: links, cooldown: cooldown}, nil
}
