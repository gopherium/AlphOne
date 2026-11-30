// SPDX-License-Identifier: Elastic-2.0

// Package graphres resolves the GraphQL schema over the core services.
package graphres

import (
	"context"
	"log/slog"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/gopherium/framework/goncierge"
	"github.com/gopherium/gouncer"
	"github.com/gopherium/gouncer/authkit"

	"github.com/gopherium/alphone/graph/model"
	"github.com/gopherium/alphone/internal/apitoken"
	"github.com/gopherium/alphone/internal/contact"
	"github.com/gopherium/alphone/internal/event"
	"github.com/gopherium/alphone/internal/task"
	"github.com/gopherium/alphone/internal/tenant"
	"github.com/gopherium/alphone/internal/webhook"
	"github.com/gopherium/alphone/sdk"
)

// ContactStore provides the contact reads and writes the graph resolves from.
type ContactStore interface {
	Get(ctx context.Context, id uuid.UUID) (contact.Contact, error)
	ListContacts(
		ctx context.Context, query, digits, afterName string, afterID uuid.UUID, limit int,
	) ([]contact.Contact, error)
	PageContacts(ctx context.Context, filter contact.Filter, page contact.Page) ([]contact.Contact, error)
	CountContacts(ctx context.Context, filter contact.Filter) (int, error)
	ListContactIdentities(ctx context.Context, contactIDs []uuid.UUID) ([]contact.Identity, error)
	ListByIDs(ctx context.Context, ids []uuid.UUID) ([]contact.Contact, error)
	Create(ctx context.Context, c contact.Contact) error
	CreateContactWithIdentities(ctx context.Context, c contact.Contact, identities []contact.Identity) error
	RenameContact(ctx context.Context, id uuid.UUID, name string) (contact.Contact, error)
	AddIdentity(ctx context.Context, identity contact.Identity) error
	DeleteIdentity(ctx context.Context, contactID, identityID uuid.UUID) error
}

// TaskStore provides the task reads the graph resolves from.
type TaskStore interface {
	Get(ctx context.Context, id uuid.UUID) (task.Task, error)
	ListForDay(
		ctx context.Context, assigneeID uuid.UUID, dueOn time.Time, status string, page task.Page,
	) ([]task.Task, error)
	ListDueBefore(
		ctx context.Context, assigneeID uuid.UUID, dueBefore time.Time, status string, page task.Page,
	) ([]task.Task, error)
	ListForContact(
		ctx context.Context, contactID uuid.UUID, status string, page task.Page,
	) ([]task.Task, error)
	Create(ctx context.Context, t task.Task) (task.Task, bool, error)
	Update(ctx context.Context, t task.Task) (task.Task, error)
}

// TenantStore reads the tenant a caller stands in.
type TenantStore interface {
	TenantForUser(ctx context.Context, userID uuid.UUID) (tenant.Tenant, error)
	TenantsOf(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID]uuid.UUID, error)
}

// WebhookStore provides the webhook subscriptions the graph manages.
type WebhookStore interface {
	CreateSubscription(ctx context.Context, sub webhook.Subscription) error
	ListSubscriptionsForUser(ctx context.Context, userID uuid.UUID) ([]webhook.Listed, error)
	ListWorkspaceSubscriptions(ctx context.Context) ([]webhook.Listed, error)
	DeleteSubscription(ctx context.Context, userID, id uuid.UUID) error
	DeleteWorkspaceSubscription(ctx context.Context, id uuid.UUID) error
}

// heldWithinReach returns the role the target holds, refusing another tenant's account or a declared role holding more.
func (r *Resolver) heldWithinReach(ctx context.Context, actor authkit.Identity, target uuid.UUID) (string, error) {
	accounts, err := r.Admin.ListAccounts(ctx)
	if err != nil {
		return "", err
	}
	for _, account := range accounts {
		if account.ID != target {
			continue
		}
		placed, err := r.tenantsOf(ctx, []uuid.UUID{actor.ID, account.ID})
		if err != nil {
			return "", err
		}
		if placedIn(placed, actor.ID) != placedIn(placed, account.ID) {
			return "", gouncer.ErrUserNotFound
		}
		if !r.reaches(actor.Role, account.Role) {
			return "", authkit.ErrUserNotEditable
		}
		return account.Role, nil
	}
	return "", gouncer.ErrUserNotFound
}

// reaches reports whether an actor may change an account holding the role, any role nobody declares within reach.
func (r *Resolver) reaches(actor, held string) bool {
	return !r.Roles.Known(held) || r.Roles.Outranks(actor, held)
}

// writeWithinReach hands the write the role the account holds once the actor reaches it, answering whether it applied.
func (r *Resolver) writeWithinReach(
	ctx context.Context, actor authkit.Identity, target uuid.UUID, write func(held string) error,
) (bool, error) {
	held, err := r.heldWithinReach(ctx, actor, target)
	if err != nil {
		return false, err
	}
	if err := write(held); err != nil {
		return false, err
	}
	return true, nil
}

// refuseGrant refuses an actor granting a role the registry does not declare or one carrying more than its own.
func (r *Resolver) refuseGrant(actor, tier string) error {
	if !r.Roles.Known(tier) {
		return authkit.ErrUnknownRole
	}
	if !r.Roles.Outranks(actor, tier) {
		return authkit.ErrRoleNotGrantable
	}
	return nil
}

// sharesTenant reports whether the actor and the target stand in one tenant.
func (r *Resolver) sharesTenant(ctx context.Context, actor, target uuid.UUID) (bool, error) {
	placed, err := r.tenantsOf(ctx, []uuid.UUID{actor, target})
	if err != nil {
		return false, err
	}
	return placedIn(placed, actor) == placedIn(placed, target), nil
}

// tenantsOf returns the tenant each named account a row places stands in, the rest absent.
func (r *Resolver) tenantsOf(
	ctx context.Context, ids []uuid.UUID,
) (map[uuid.UUID]uuid.UUID, error) {
	if r.Tenants == nil {
		return nil, nil
	}
	return r.Tenants.TenantsOf(ctx, ids)
}

// placedIn returns the tenant a placement holds for one account, the default when none does.
func placedIn(placed map[uuid.UUID]uuid.UUID, id uuid.UUID) uuid.UUID {
	if standing, ok := placed[id]; ok {
		return standing
	}
	return tenant.DefaultID
}

// TokenStore serves the caller's own API tokens.
type TokenStore interface {
	Create(ctx context.Context, token apitoken.Token) error
	ListForUser(ctx context.Context, userID uuid.UUID) ([]apitoken.Token, error)
	Revoke(ctx context.Context, userID, id uuid.UUID) error
}

// Publisher announces domain events.
type Publisher interface {
	Publish(ctx context.Context, frame event.Frame, data map[string]any)
}

// Broadcaster hands out the event names a user may see.
type Broadcaster interface {
	Subscribe(user, tenant uuid.UUID) chan event.Name
	Unsubscribe(names chan event.Name)
}

// AttemptLimiter budgets attempts per key.
type AttemptLimiter interface {
	Check(key string) (bool, time.Duration, error)
	RecordFailure(key string) error
}

// Mailer delivers the invitation and reset mail.
type Mailer interface {
	SendInvite(ctx context.Context, to, name, link string) error
	SendReset(ctx context.Context, to, name, link string) error
}

// AccountReader reads one account by its normalized address.
type AccountReader interface {
	UserByEmail(ctx context.Context, email string) (gouncer.User, error)
}

// Onboarder invites an account into a tenant as one transaction.
type Onboarder interface {
	InviteInto(ctx context.Context, tenantID uuid.UUID, email, name, role string) (gouncer.Token, error)
}

// Resolver is the root resolver serving the core schema.
type Resolver struct {
	// Version is the reported application version.
	Version string
	// Contacts serves contact reads and writes.
	Contacts ContactStore
	// Tasks serves task reads and writes.
	Tasks TaskStore
	// Webhooks serves the webhook subscriptions.
	Webhooks WebhookStore
	// WebhookGuard decides which internal addresses a webhook may name, none when zero.
	WebhookGuard webhook.AddressGuard
	// Tenants serves the caller's own tenant.
	Tenants TenantStore
	// Tokens serves the caller's own API tokens.
	Tokens TokenStore
	// Events announces domain events. Nil publishes nothing.
	Events Publisher
	// Live hands subscriptions the frames they may see. Nil serves no subscription.
	Live Broadcaster
	// Auth serves login sessions through the authkit seams.
	Auth *authkit.Handlers
	// Admin serves user administration through the authkit seams.
	Admin *authkit.AdminHandlers
	// Roles answers which roles the deployment declares and the capabilities each carries.
	Roles *goncierge.Registry
	// Settings reads and writes the caller's stored preferences.
	Settings UserSettingStore
	// LoginLimiter counts failed logins per client IP.
	LoginLimiter AttemptLimiter
	// Invites serves the invitation and reset flows.
	Invites *authkit.Invites
	// Accounts reads accounts for the mail the flows deliver.
	Accounts AccountReader
	// Onboarding invites accounts into the caller's tenant.
	Onboarding Onboarder
	// Mailer delivers the account mail. Nil runs without a mailer.
	Mailer Mailer
	// PublicURL is the address email and invitation links lead back to, empty when unset.
	PublicURL string
	// TokenLimiter counts token operations per client IP.
	TokenLimiter AttemptLimiter

	// ResetLimiter budgets reset requests per client IP.
	ResetLimiter AttemptLimiter

	// ResetCooldown budgets reset mail per address. Nil sends on every request.
	ResetCooldown AttemptLimiter

	// resetCooldownMu serializes the reset cooldown spend.
	resetCooldownMu sync.Mutex

	// InvitationLimiterPerInviter budgets the invitations of one inviting account. Nil sets no limit.
	InvitationLimiterPerInviter AttemptLimiter

	// InvitationLimiterPerTenant budgets the invitations of one tenant. Nil sets no limit.
	InvitationLimiterPerTenant AttemptLimiter

	// ResendLimiterPerInviter budgets the invitation resends of one inviting account. Nil sets no limit.
	ResendLimiterPerInviter AttemptLimiter

	// ResendLimiterPerTenant budgets the invitation resends of one tenant. Nil sets no limit.
	ResendLimiterPerTenant AttemptLimiter

	// invitationLimitsMu serializes the check and the count of the invitation and resend limits.
	invitationLimitsMu sync.Mutex

	// Logger records what a neutral reset answer hides, undelivered invitation mail and limit rejections. Nil discards it.
	Logger *slog.Logger
	// BatchWait bounds the loader batching window. Zero means one millisecond.
	BatchWait time.Duration
	// Paging bounds the pages the core lists answer.
	Paging Paging
	// Screens carries the settings the admin screens read once.
	Screens Screens
	// Legal carries the addresses of the install's legal pages.
	Legal LegalLinks
	// HiddenScreens answers the ids of the plugins that hide their screens for the caller ctx carries. Nil hides none.
	HiddenScreens func(ctx context.Context) []string
}

// publish announces an event in the caller's tenant unless no publisher is wired.
func (r *Resolver) publish(ctx context.Context, frame event.Frame, data map[string]any) {
	if r.Events == nil {
		return
	}
	frame.Tenant = sdk.TenantOrDefault(ctx)
	r.Events.Publish(ctx, frame, data)
}

// QueryResolvers returns the core Query resolver set.
func (r *Resolver) QueryResolvers() QueryResolvers {
	return QueryResolvers{root: r}
}

// ContactResolvers returns the core Contact resolver set.
func (r *Resolver) ContactResolvers() ContactResolvers {
	return ContactResolvers{root: r}
}

// TaskResolvers returns the core Task resolver set.
func (r *Resolver) TaskResolvers() TaskResolvers {
	return TaskResolvers{root: r}
}

// MutationResolvers returns the core Mutation resolver set.
func (r *Resolver) MutationResolvers() MutationResolvers {
	return MutationResolvers{root: r}
}

// MutationResolvers serves the Mutation root fields.
type MutationResolvers struct {
	root *Resolver
}

// QueryResolvers serves the Query root fields.
type QueryResolvers struct {
	root *Resolver
}

// Version reports the application version.
func (q QueryResolvers) Version(context.Context) (string, error) {
	return q.root.Version, nil
}

// Tenant answers the caller's own tenant.
func (q QueryResolvers) Tenant(ctx context.Context) (*model.Tenant, error) {
	held, err := q.root.Tenants.TenantForUser(ctx, authkit.IdentityFromContext(ctx).ID)
	if err != nil {
		return nil, err
	}
	return &model.Tenant{ID: held.ID, Name: held.Name}, nil
}
