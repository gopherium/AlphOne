-- SPDX-License-Identifier: Elastic-2.0

-- name: CreateContact :exec
INSERT INTO core.contacts (id, name, created_at, tenant_id)
VALUES ($1, $2, $3, @tenant_id);

-- name: ListContacts :many
SELECT id, name, created_at, tenant_id
FROM core.contacts c
WHERE c.tenant_id = @tenant_id
    AND (c.name, c.id) > (@after_name::text, @after_id::uuid)
    AND (@query::text = '' OR c.name ILIKE '%' || @query || '%' ESCAPE @like_escape::text
        OR EXISTS (
            SELECT 1 FROM core.contact_identities i
            WHERE i.contact_id = c.id AND i.tenant_id = @tenant_id
                AND (i.display_name ILIKE '%' || @query || '%' ESCAPE @like_escape::text
                    OR (@digits::text <> '' AND i.identifier LIKE '%' || @digits || '%'))))
ORDER BY c.name, c.id
LIMIT @row_limit;

-- name: PageContacts :many
SELECT c.id, c.name, c.created_at, c.tenant_id
FROM core.contacts c
WHERE c.tenant_id = @tenant_id
    AND (@query::text = '' OR c.name ILIKE '%' || @query || '%' ESCAPE @like_escape::text
        OR EXISTS (
            SELECT 1 FROM core.contact_identities i
            WHERE i.contact_id = c.id AND i.tenant_id = @tenant_id
                AND (i.display_name ILIKE '%' || @query || '%' ESCAPE @like_escape::text
                    OR (@digits::text <> '' AND i.identifier LIKE '%' || @digits || '%'))))
    AND (coalesce(cardinality(@channels::text[]), 0) = 0 OR EXISTS (
        SELECT 1 FROM core.contact_identities r
        WHERE r.contact_id = c.id AND r.tenant_id = @tenant_id AND r.channel = ANY (@channels::text[])))
ORDER BY
    CASE WHEN NOT @by_created::boolean AND NOT @descending::boolean THEN c.name END,
    CASE WHEN NOT @by_created::boolean AND @descending::boolean THEN c.name END DESC,
    CASE WHEN @by_created::boolean AND NOT @descending::boolean THEN c.created_at END,
    CASE WHEN @by_created::boolean AND @descending::boolean THEN c.created_at END DESC,
    CASE WHEN @descending::boolean THEN c.id END DESC,
    c.id
LIMIT @row_limit::bigint OFFSET @row_offset::bigint;

-- name: CountContacts :one
SELECT count(*)
FROM core.contacts c
WHERE c.tenant_id = @tenant_id
    AND (@query::text = '' OR c.name ILIKE '%' || @query || '%' ESCAPE @like_escape::text
        OR EXISTS (
            SELECT 1 FROM core.contact_identities i
            WHERE i.contact_id = c.id AND i.tenant_id = @tenant_id
                AND (i.display_name ILIKE '%' || @query || '%' ESCAPE @like_escape::text
                    OR (@digits::text <> '' AND i.identifier LIKE '%' || @digits || '%'))))
    AND (coalesce(cardinality(@channels::text[]), 0) = 0 OR EXISTS (
        SELECT 1 FROM core.contact_identities r
        WHERE r.contact_id = c.id AND r.tenant_id = @tenant_id AND r.channel = ANY (@channels::text[])));

-- name: GetContact :one
SELECT id, name, created_at, tenant_id
FROM core.contacts
WHERE id = $1 AND tenant_id = @tenant_id;

-- name: UpdateContactName :one
UPDATE core.contacts SET name = $2 WHERE id = $1 AND tenant_id = @tenant_id
RETURNING id, name, created_at, tenant_id;

-- name: ListContactIdentities :many
SELECT id, contact_id, channel, identifier, display_name, created_at, tenant_id
FROM core.contact_identities
WHERE contact_id = ANY (@contact_ids::uuid[]) AND tenant_id = @tenant_id
ORDER BY contact_id, channel, identifier;

-- name: GetIdentity :one
SELECT id, contact_id, channel, identifier, display_name, created_at, tenant_id
FROM core.contact_identities
WHERE channel = $1 AND identifier = $2 AND tenant_id = @tenant_id;

-- name: AddIdentity :one
WITH inserted AS (
    INSERT INTO core.contact_identities
        (id, contact_id, channel, identifier, display_name, created_at, tenant_id)
    VALUES (@id, @contact_id, @channel, @identifier, @display_name, @created_at, @tenant_id)
    ON CONFLICT (tenant_id, channel, identifier) DO NOTHING
    RETURNING contact_id
)
SELECT contact_id AS owner_id, TRUE AS created FROM inserted
UNION ALL
SELECT contact_id, FALSE
FROM core.contact_identities
WHERE channel = @channel AND identifier = @identifier AND tenant_id = @tenant_id
    AND NOT EXISTS (SELECT 1 FROM inserted);

-- name: DeleteIdentity :execrows
DELETE FROM core.contact_identities
WHERE id = $1 AND contact_id = $2 AND tenant_id = @tenant_id;

-- name: MatchIdentities :many
SELECT i.identifier, c.id, c.name, c.created_at
FROM core.contact_identities i
JOIN core.contacts c ON c.id = i.contact_id AND c.tenant_id = @tenant_id
WHERE i.tenant_id = @tenant_id AND i.channel = @channel::text AND i.identifier = ANY (@identifiers::text[]);

-- name: ListIdentitiesAddedSince :many
SELECT i.id, i.contact_id, i.identifier, i.created_at, i.added_xid
FROM core.contact_identities i
WHERE i.tenant_id = @tenant_id AND i.channel = @channel::text
    AND (i.added_xid, i.id) > (@after_xid::xid8, @after_id::uuid)
    AND i.added_xid < pg_snapshot_xmin(pg_current_snapshot())
ORDER BY i.added_xid, i.id
LIMIT @row_limit;

-- name: IdentityHorizon :one
SELECT (pg_control_system()).system_identifier::bigint AS server,
    pg_snapshot_xmin(pg_current_snapshot())::xid8 AS horizon;

-- name: IdentityCursorCheck :one
SELECT (pg_control_system()).system_identifier::bigint AS server,
    @transaction::xid8 > pg_snapshot_xmax(pg_current_snapshot()) AS ahead;

-- name: CreateTask :one
INSERT INTO core.tasks (id, assignee_id, contact_id, title, status, priority, due_on,
    origin_source, origin_event_id, created_at, tenant_id, due_time)
VALUES (@id, @assignee_id, @contact_id, @title, @status, @priority, @due_on,
    @origin_source, @origin_event_id, @created_at, @tenant_id, @due_time)
ON CONFLICT (tenant_id, assignee_id, origin_source, origin_event_id) WHERE origin_event_id IS NOT NULL
DO UPDATE SET id = core.tasks.id
RETURNING id, assignee_id, contact_id, title, status, priority, due_on,
    origin_source, origin_event_id, created_at, due_time, (xmax = 0) AS created;

-- name: GetTask :one
SELECT id, assignee_id, contact_id, title, status, priority, due_on,
    origin_source, origin_event_id, created_at, tenant_id, due_time
FROM core.tasks
WHERE id = $1 AND tenant_id = @tenant_id;

-- name: ListTasksForDay :many
SELECT id, assignee_id, contact_id, title, status, priority, due_on,
    origin_source, origin_event_id, created_at, tenant_id, due_time
FROM core.tasks t
WHERE t.tenant_id = @tenant_id
    AND t.assignee_id = @assignee_id::uuid
    AND t.due_on = @due_on::date
    AND t.status = @status::text
    AND (CASE WHEN t.status = 'open' THEN -t.priority ELSE 0 END, t.due_on,
        CASE WHEN t.status = 'open' THEN COALESCE(t.due_time, '24:00'::time) ELSE '24:00'::time END, t.id)
        > (@after_rank::integer, @after_due_on::date, @after_clock::time, @after_id::uuid)
ORDER BY CASE WHEN t.status = 'open' THEN -t.priority ELSE 0 END, t.due_on,
    CASE WHEN t.status = 'open' THEN COALESCE(t.due_time, '24:00'::time) ELSE '24:00'::time END, t.id
LIMIT @row_limit;

-- name: ListAllTasksForDay :many
SELECT id, assignee_id, contact_id, title, status, priority, due_on,
    origin_source, origin_event_id, created_at, tenant_id, due_time
FROM core.tasks t
WHERE t.tenant_id = @tenant_id
    AND t.assignee_id = @assignee_id::uuid
    AND t.due_on = @due_on::date
    AND (CASE WHEN t.status = 'open' THEN -t.priority ELSE 0 END, t.due_on,
        CASE WHEN t.status = 'open' THEN COALESCE(t.due_time, '24:00'::time) ELSE '24:00'::time END, t.id)
        > (@after_rank::integer, @after_due_on::date, @after_clock::time, @after_id::uuid)
ORDER BY CASE WHEN t.status = 'open' THEN -t.priority ELSE 0 END, t.due_on,
    CASE WHEN t.status = 'open' THEN COALESCE(t.due_time, '24:00'::time) ELSE '24:00'::time END, t.id
LIMIT @row_limit;

-- name: ListTasksDueBefore :many
SELECT id, assignee_id, contact_id, title, status, priority, due_on,
    origin_source, origin_event_id, created_at, tenant_id, due_time
FROM core.tasks t
WHERE t.tenant_id = @tenant_id
    AND t.assignee_id = @assignee_id::uuid
    AND t.due_on < @due_before::date
    AND t.status = @status::text
    AND (CASE WHEN t.status = 'open' THEN -t.priority ELSE 0 END, t.due_on,
        CASE WHEN t.status = 'open' THEN COALESCE(t.due_time, '24:00'::time) ELSE '24:00'::time END, t.id)
        > (@after_rank::integer, @after_due_on::date, @after_clock::time, @after_id::uuid)
ORDER BY CASE WHEN t.status = 'open' THEN -t.priority ELSE 0 END, t.due_on,
    CASE WHEN t.status = 'open' THEN COALESCE(t.due_time, '24:00'::time) ELSE '24:00'::time END, t.id
LIMIT @row_limit;

-- name: ListAllTasksDueBefore :many
SELECT id, assignee_id, contact_id, title, status, priority, due_on,
    origin_source, origin_event_id, created_at, tenant_id, due_time
FROM core.tasks t
WHERE t.tenant_id = @tenant_id
    AND t.assignee_id = @assignee_id::uuid
    AND t.due_on < @due_before::date
    AND (CASE WHEN t.status = 'open' THEN -t.priority ELSE 0 END, t.due_on,
        CASE WHEN t.status = 'open' THEN COALESCE(t.due_time, '24:00'::time) ELSE '24:00'::time END, t.id)
        > (@after_rank::integer, @after_due_on::date, @after_clock::time, @after_id::uuid)
ORDER BY CASE WHEN t.status = 'open' THEN -t.priority ELSE 0 END, t.due_on,
    CASE WHEN t.status = 'open' THEN COALESCE(t.due_time, '24:00'::time) ELSE '24:00'::time END, t.id
LIMIT @row_limit;

-- name: ListTasksForContact :many
SELECT id, assignee_id, contact_id, title, status, priority, due_on,
    origin_source, origin_event_id, created_at, tenant_id, due_time
FROM core.tasks t
WHERE t.tenant_id = @tenant_id
    AND t.contact_id = @contact_id::uuid
    AND t.status = @status::text
    AND (CASE WHEN t.status = 'open' THEN -t.priority ELSE 0 END, t.due_on,
        CASE WHEN t.status = 'open' THEN COALESCE(t.due_time, '24:00'::time) ELSE '24:00'::time END, t.id)
        > (@after_rank::integer, @after_due_on::date, @after_clock::time, @after_id::uuid)
ORDER BY CASE WHEN t.status = 'open' THEN -t.priority ELSE 0 END, t.due_on,
    CASE WHEN t.status = 'open' THEN COALESCE(t.due_time, '24:00'::time) ELSE '24:00'::time END, t.id
LIMIT @row_limit;

-- name: ListAllTasksForContact :many
SELECT id, assignee_id, contact_id, title, status, priority, due_on,
    origin_source, origin_event_id, created_at, tenant_id, due_time
FROM core.tasks t
WHERE t.tenant_id = @tenant_id
    AND t.contact_id = @contact_id::uuid
    AND (CASE WHEN t.status = 'open' THEN -t.priority ELSE 0 END, t.due_on,
        CASE WHEN t.status = 'open' THEN COALESCE(t.due_time, '24:00'::time) ELSE '24:00'::time END, t.id)
        > (@after_rank::integer, @after_due_on::date, @after_clock::time, @after_id::uuid)
ORDER BY CASE WHEN t.status = 'open' THEN -t.priority ELSE 0 END, t.due_on,
    CASE WHEN t.status = 'open' THEN COALESCE(t.due_time, '24:00'::time) ELSE '24:00'::time END, t.id
LIMIT @row_limit;

-- name: UpdateTask :one
UPDATE core.tasks
SET title = $2, status = $3, priority = $4, due_on = $5, due_time = @due_time
WHERE id = $1 AND tenant_id = @tenant_id
RETURNING id, assignee_id, contact_id, title, status, priority, due_on,
    origin_source, origin_event_id, created_at, tenant_id, due_time;

-- name: CreateAPIToken :exec
INSERT INTO core.api_tokens
    (id, user_id, name, token_hash, created_at, last_used_at, scopes, expires_at, tenant_id)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, @tenant_id);

-- name: GetAPITokenByHash :one
SELECT id, user_id, name, token_hash, created_at, last_used_at, scopes, expires_at, tenant_id
FROM core.api_tokens
WHERE token_hash = $1;

-- name: TouchAPIToken :exec
UPDATE core.api_tokens
SET last_used_at = $2
WHERE id = $1;

-- name: ListAPITokensForUser :many
SELECT id, user_id, name, token_hash, created_at, last_used_at, scopes, expires_at, tenant_id
FROM core.api_tokens
WHERE user_id = $1 AND tenant_id = @tenant_id
ORDER BY created_at DESC, id DESC;

-- name: RevokeAPIToken :execrows
DELETE FROM core.api_tokens
WHERE id = $1 AND user_id = $2 AND tenant_id = @tenant_id;

-- name: ListEveryAPIToken :many
SELECT id, user_id, name, token_hash, created_at, last_used_at, scopes, expires_at, tenant_id
FROM core.api_tokens
ORDER BY tenant_id, user_id, created_at DESC, id DESC;

-- name: GetAPITokenInAnyTenant :one
SELECT id, user_id, name, token_hash, created_at, last_used_at, scopes, expires_at, tenant_id
FROM core.api_tokens
WHERE id = $1 AND user_id = $2;

-- name: RevokeAPITokenInAnyTenant :execrows
DELETE FROM core.api_tokens
WHERE id = $1 AND user_id = $2;

-- name: CreateWebhookSubscription :exec
INSERT INTO core.webhook_subscriptions (id, user_id, url, events, secret, created_at, tenant_id)
VALUES ($1, $2, $3, $4, $5, $6, @tenant_id);

-- name: ListWebhookSubscriptionsForUser :many
SELECT s.id, s.user_id, s.url, s.events, s.secret, s.created_at, s.tenant_id,
    u.name AS owner_name, u.email AS owner_email
FROM core.webhook_subscriptions s
LEFT JOIN auth.users u ON u.id = s.user_id
WHERE s.user_id = $1 AND s.tenant_id = @tenant_id
ORDER BY s.created_at DESC, s.id DESC;

-- name: ListWorkspaceWebhookSubscriptions :many
SELECT s.id, s.user_id, s.url, s.events, s.secret, s.created_at, s.tenant_id,
    u.name AS owner_name, u.email AS owner_email
FROM core.webhook_subscriptions s
LEFT JOIN auth.users u ON u.id = s.user_id
WHERE s.tenant_id = @tenant_id
ORDER BY s.created_at DESC, s.id DESC;

-- name: ListWebhookSubscriptionsForEvent :many
SELECT s.id, s.user_id, s.url, s.events, s.secret, s.created_at, s.tenant_id
FROM core.webhook_subscriptions s
JOIN auth.users u ON u.id = s.user_id AND NOT u.disabled
WHERE $1::text = ANY (s.events) AND s.tenant_id = @tenant_id
ORDER BY s.id;

-- name: DeleteWebhookSubscription :execrows
DELETE FROM core.webhook_subscriptions
WHERE id = $1 AND user_id = $2 AND tenant_id = @tenant_id;

-- name: DeleteWorkspaceWebhookSubscription :execrows
DELETE FROM core.webhook_subscriptions
WHERE id = $1 AND tenant_id = @tenant_id;

-- name: CreateWebhookDelivery :exec
INSERT INTO core.webhook_deliveries (
    id, subscription_id, event_id, event_name, payload,
    attempts, deliver_after, status, last_error, created_at, tenant_id)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, @tenant_id);

-- name: ClaimWebhookDeliveries :many
WITH claimed AS (
    UPDATE core.webhook_deliveries
    SET attempts = attempts + 1, deliver_after = @lease::timestamptz
    WHERE id IN (
        SELECT d.id
        FROM core.webhook_deliveries d
        WHERE d.status = 'pending' AND d.deliver_after <= @due::timestamptz
        ORDER BY d.deliver_after, d.id
        LIMIT @row_limit
        FOR UPDATE SKIP LOCKED
    )
    RETURNING id, subscription_id, event_id, event_name, payload,
        attempts, deliver_after, status, last_error, created_at, tenant_id
)
SELECT c.id, c.subscription_id, c.event_id, c.event_name, c.payload,
    c.attempts, c.deliver_after, c.status, c.last_error, c.created_at,
    s.url, s.secret
FROM claimed c
JOIN core.webhook_subscriptions s
    ON s.id = c.subscription_id AND s.tenant_id = c.tenant_id;

-- name: WebhookOwnerDisabled :one
SELECT COALESCE((
    SELECT u.disabled
    FROM core.webhook_subscriptions s
    JOIN auth.users u ON u.id = s.user_id
    WHERE s.id = $1
), TRUE)::boolean AS disabled;

-- name: SettleWebhookDelivery :exec
UPDATE core.webhook_deliveries
SET status = $2, deliver_after = $3, last_error = $4
WHERE id = $1 AND status = 'pending';

-- name: ClearSettledWebhookPayloads :execrows
UPDATE core.webhook_deliveries
SET payload = ''
WHERE id IN (
    SELECT d.id
    FROM core.webhook_deliveries d
    WHERE d.status <> 'pending' AND d.payload <> '' AND d.deliver_after < @settled_before::timestamptz
    ORDER BY d.deliver_after, d.id
    LIMIT @row_limit
    FOR UPDATE SKIP LOCKED
);

-- name: ListContactsByIDs :many
SELECT id, name, created_at, tenant_id
FROM core.contacts
WHERE id = ANY(@ids::uuid[]) AND tenant_id = @tenant_id;

-- name: TenantForUser :one
SELECT t.id, t.name, t.deactivated_at
FROM core.tenants t
LEFT JOIN core.tenant_members m ON m.tenant_id = t.id AND m.user_id = @user_id::uuid
WHERE m.user_id IS NOT NULL OR t.id = @default_id::uuid
ORDER BY m.user_id IS NOT NULL DESC
LIMIT 1;

-- name: TenantByID :one
SELECT id, name, deactivated_at
FROM core.tenants
WHERE id = @id::uuid;

-- name: TenantsOfUsers :many
SELECT user_id, tenant_id
FROM core.tenant_members
WHERE user_id = ANY(@ids::uuid[]);

-- name: PlaceMember :exec
INSERT INTO core.tenant_members (user_id, tenant_id)
VALUES (@user_id::uuid, @tenant_id::uuid);

-- name: UserSetting :many
SELECT value
FROM core.user_settings
WHERE user_id = @user_id::uuid AND key = @key::text AND tenant_id = @tenant_id;

-- name: SetUserSetting :exec
INSERT INTO core.user_settings (user_id, key, value, tenant_id)
VALUES (@user_id::uuid, @key::text, @value::text, @tenant_id)
ON CONFLICT (tenant_id, user_id, key) DO UPDATE SET value = EXCLUDED.value;

-- name: Setting :one
SELECT value, encrypted
FROM core.settings
WHERE tenant_id = @tenant_id AND key = @key::text;

-- name: SaveSetting :exec
INSERT INTO core.settings (tenant_id, key, value, encrypted, updated_at)
VALUES (@tenant_id, @key::text, @value, @encrypted, now())
ON CONFLICT (tenant_id, key) DO UPDATE
SET value = EXCLUDED.value, encrypted = EXCLUDED.encrypted, updated_at = EXCLUDED.updated_at;

-- name: SettingsUnder :many
SELECT key, value
FROM core.settings
WHERE tenant_id = @tenant_id AND starts_with(key, @prefix::text) AND value IS NOT NULL
ORDER BY key;
