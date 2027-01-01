// SPDX-License-Identifier: Elastic-2.0

// Package email is the email channel plugin.
package email

import (
	"cmp"
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/gopherium/alphone/plugins/email/microsoft"
	"github.com/gopherium/alphone/sdk"
)

// adminRole is the role the plugin gives the capability to manage the mailbox.
const adminRole = "admin"

// pluginID names the plugin, its route namespace and the scope area its fields and routes are held to.
const pluginID = "email"

// deleteMessagesCapability is the capability an account needs to delete a mail or a whole thread.
const deleteMessagesCapability = "email.delete_messages"

// deleteFilesCapability is the capability an account needs to delete an attachment or the original of a mail.
const deleteFilesCapability = "email.delete_files"

// Plugin is the email channel, storing raw mail on the known contacts it names.
type Plugin struct {
	// pool reaches the mail of every workspace.
	pool *pgxpool.Pool
	// pages bounds the pages each list of the graph answers.
	pages sdk.PageBounds
	// ingester stores and threads each raw mail.
	ingester *ingester
	// sweeper deletes the files no stored mail holds.
	sweeper *sweeper
	// fetcher reads the new mail of each connected mailbox.
	fetcher *mailFetcher
	// poller has fetcher read every connected mailbox that is due.
	poller *poller
	// loaders read the people, bodies, files and contacts of the mail one graph request asks for.
	loaders mailLoaders
	// downloads serves the kept files of mail.
	downloads *downloads
	// now answers the time a delete runs at, kept as the time each deleted key went.
	now func() time.Time
	// logger records by ids who deleted which mail or files.
	logger *slog.Logger
	// syncWindow is how long ago a mail a mailbox sync brought in was received before a delete takes it whole.
	syncWindow time.Duration
	// stallTimeout is how long a connected mailbox may go without progress before it counts as stalled.
	stallTimeout time.Duration
	// backoffMax is the longest wait between two tries of a connected mailbox that cannot be read.
	backoffMax time.Duration
	// microsoft reads every connected mailbox of Microsoft 365.
	microsoft *microsoft.Client
	// encrypter encrypts the client secret of each connected mailbox for its workspace.
	encrypter sdk.Encrypter
}

// Register builds the email [Plugin] from the host-provided deps.
func Register(deps sdk.Deps) (*Plugin, error) {
	cfg, settingsErr := readSettings(deps)
	client, clientErr := newMicrosoftClient(deps, cfg)
	if err := cmp.Or(settingsErr, clientErr); err != nil {
		return nil, err
	}
	pool, err := pgxpool.New(context.Background(), deps.DatabaseURL)
	if err != nil {
		return nil, fmt.Errorf("email: connect database: %w", err)
	}
	ingester := newIngester(pool, deps, cfg)
	fetcher := newMailFetcher(ingester, client, cfg)
	return &Plugin{
		pool:     pool,
		pages:    deps.Pages,
		ingester: ingester,
		sweeper:  &sweeper{pool: pool, logger: deps.Logger, pace: cfg.sweep},
		fetcher:  fetcher,
		poller:   &poller{claim: fetcher.claim, run: fetcher.poll, logger: deps.Logger, pace: cfg.poll},
		loaders: mailLoaders{
			db: pool, bodiesPerRequest: cfg.graph.bodiesPerRequest, listsPerRequest: cfg.graph.listsPerRequest,
		},
		downloads:    &downloads{db: pool},
		now:          time.Now,
		logger:       deps.Logger,
		syncWindow:   cfg.times.syncWindow,
		stallTimeout: cfg.stallTimeout(),
		backoffMax:   cfg.retry.backoffMax,
		microsoft:    client,
	}, nil
}

// ID reports the plugin identifier.
func (p *Plugin) ID() string {
	return pluginID
}

var _ sdk.RouteProvider = (*Plugin)(nil)

// Routes returns the downloads of an attachment and of the original of a mail, served relative to the namespace.
func (p *Plugin) Routes() http.Handler {
	return p.downloads.routes()
}

var _ sdk.AreaProvider = (*Plugin)(nil)

// Area names the scope area the downloads are held to.
func (p *Plugin) Area() string {
	return pluginID
}

// Start launches the sweep of the files no stored mail holds and the read of the connected mailboxes.
func (p *Plugin) Start(_ context.Context) error {
	p.sweeper.Start()
	p.poller.Start()
	return nil
}

// Stop ends the sweep and the poller together and closes the database pool, answering the error of ctx on an overrun.
func (p *Plugin) Stop(ctx context.Context) error {
	pollerStopped := make(chan error, 1)
	go func() { pollerStopped <- p.poller.Stop(ctx) }()
	sweeperErr, pollerErr := p.sweeper.Stop(ctx), <-pollerStopped
	switch {
	case sweeperErr != nil:
		go p.pool.Close()
		return fmt.Errorf("email: stop the sweep: %w", sweeperErr)
	case pollerErr != nil:
		go p.pool.Close()
		return fmt.Errorf("email: stop the poller: %w", pollerErr)
	}
	p.pool.Close()
	return nil
}

// Migrate creates and updates the plugin-owned plugin_email schema.
func (p *Plugin) Migrate(ctx context.Context) error {
	return migrate(ctx, p.pool)
}

// Roles gives admin the capabilities to manage the mailbox, to delete mail and to delete its files.
func (p *Plugin) Roles() []sdk.RoleDeclaration {
	return []sdk.RoleDeclaration{{
		Name: adminRole, Capabilities: []string{manageMailbox, deleteMessagesCapability, deleteFilesCapability},
	}}
}

// Commands returns the commands the email plugin offers.
func (p *Plugin) Commands() []sdk.Command {
	return []sdk.Command{
		p.ingester.ingestCommand(), p.connectCommand(), p.disconnectCommand(), p.statusCommand(),
	}
}

var _ sdk.EventProvider = (*Plugin)(nil)

// Events declares the event names the plugin publishes.
func (p *Plugin) Events() []string {
	return []string{eventMessageReceived}
}

// Seed stores the sample mailbox and its mail in the workspace ctx names, the default one when it names none.
func (p *Plugin) Seed(ctx context.Context) error {
	return p.ingester.seed(ctx, sdk.TenantOrDefault(ctx))
}

var _ sdk.ScreenGate = (*Plugin)(nil)

// ShowsScreens reports whether the workspace ctx names, the default one when it names none, holds a mailbox.
func (p *Plugin) ShowsScreens(ctx context.Context) (bool, error) {
	_, held, err := readWorkspaceMailbox(ctx, p.pool, sdk.TenantOrDefault(ctx))
	return held, err
}

var _ sdk.TenantGateConsumer = (*Plugin)(nil)

// UseTenantGate receives the host's tenant gate.
func (p *Plugin) UseTenantGate(gate sdk.TenantGate) {
	p.ingester.gate = gate
}

var _ sdk.EncrypterConsumer = (*Plugin)(nil)

// UseEncrypter receives the host's encrypter, which encrypts the client secrets of connected mailboxes.
func (p *Plugin) UseEncrypter(encrypter sdk.Encrypter) {
	p.encrypter = encrypter
	p.fetcher.encrypter = encrypter
}

var _ sdk.FileStoreConsumer = (*Plugin)(nil)

// UseFileStore receives the host's file store, which keeps, serves and deletes the files of mail.
func (p *Plugin) UseFileStore(store sdk.FileStore) {
	p.ingester.files.store = store
	p.sweeper.store = store
	p.downloads.store = store
}

var _ sdk.SettingStoreConsumer = (*Plugin)(nil)

// UseSettingStore receives the host's settings store, which holds a workspace's own mail limit.
func (p *Plugin) UseSettingStore(store sdk.SettingStore) {
	p.ingester.files.settings = store
}
