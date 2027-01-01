// SPDX-License-Identifier: Elastic-2.0

package email

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype/zeronull"

	"github.com/gopherium/alphone/sdk"
)

// microsoftProvider names Microsoft 365 in the provider column of a connection.
const microsoftProvider = "microsoft"

// microsoftPrefix starts every provider reference and provider thread id of the mail read from Microsoft 365.
const microsoftPrefix = microsoftProvider + ":"

// clientSecretPurpose is the purpose a client secret is encrypted for.
const clientSecretPurpose = "client_secret"

const (
	// lastErrorThrottled says the provider asks for a pause.
	lastErrorThrottled = "throttled"
	// lastErrorUnavailable says the provider does not answer.
	lastErrorUnavailable = "unavailable"
	// lastErrorStorage says the database or the file store failed, or an error with no word of its own ended the run.
	lastErrorStorage = "storage_error"
	// lastErrorCursorExpired says the provider forgot the place in the listing twice before a round finished.
	lastErrorCursorExpired = "cursor_expired"
	// lastErrorUnexpectedLink says an answer of the provider names a link to another host.
	lastErrorUnexpectedLink = "unexpected_link"
	// lastErrorInvalidCredentials says the provider rejects the client secret, the app or the organisation.
	lastErrorInvalidCredentials = "invalid_credentials"
	// lastErrorAccessDenied says the app may not read the mailbox.
	lastErrorAccessDenied = "access_denied"
	// lastErrorMailboxNotFound says the provider holds no such mailbox.
	lastErrorMailboxNotFound = "mailbox_not_found"
	// lastErrorSecretUnreadable says the client secret does not decrypt.
	lastErrorSecretUnreadable = "secret_unreadable"
	// lastErrorStalled says no mail and no page was read for too long, with no other error.
	lastErrorStalled = "stalled"
)

// errMailboxTaken reports a mailbox that another workspace reads already.
var errMailboxTaken = errors.New("email: another workspace already holds this mailbox")

// errLeaseLost reports a mailbox that another worker reads now, or that nobody reads any more.
var errLeaseLost = errors.New("email: the lease of the mailbox is lost")

// microsoftConfig names the organisation and the app a mailbox of Microsoft 365 is read with.
type microsoftConfig struct {
	// TenantID is Microsoft's id of the organisation.
	TenantID uuid.UUID `json:"tenant_id"`
	// ClientID is Microsoft's id of the app.
	ClientID uuid.UUID `json:"client_id"`
}

// connection is one mailbox connected to its provider, beside how far its mail was read.
type connection struct {
	// tenantID names the workspace the mailbox serves.
	tenantID uuid.UUID
	// mailboxID names the mailbox.
	mailboxID uuid.UUID
	// provider names who hands over the mail.
	provider string
	// address is the connected address, trimmed and lowercased.
	address string
	// config names the organisation and the app at the provider.
	config microsoftConfig
	// encryptedSecret is the client secret, encrypted for the workspace.
	encryptedSecret []byte
	// syncCursor is the place in the listing, empty for its start.
	syncCursor string
	// restartedRounds counts the rounds started over since the last finished one.
	restartedRounds int
	// listedMails counts the mails listed since the last whole listing began.
	listedMails int
	// matchedMails counts the listed mails that name a known contact.
	matchedMails int
	// backfillBefore is the time a mail must be received before to count as old mail.
	backfillBefore time.Time
	// nextPollAt is when the mailbox is read next.
	nextPollAt time.Time
	// leaseToken names the lease of the worker that reads the mailbox, uuid.Nil when none does.
	leaseToken uuid.UUID
	// lastPolledAt is when the last finished round started, zero until the first import is done.
	lastPolledAt time.Time
	// lastProgressAt is when the mailbox was connected, a page was saved or a run finished a mail.
	lastProgressAt time.Time
	// gapStart is when the mail that nobody listed begins, zero when none is missing.
	gapStart time.Time
	// gapEnd is when the mail that nobody listed ends, zero when none is missing.
	gapEnd time.Time
	// lastError is the fixed word for what went wrong, empty when all is well.
	lastError string
	// failedPolls counts the failed runs in a row, from one again after a run that read its round to the end.
	failedPolls int
	// readAt is the time of the database when the row was read, the time of the claim for a leased mailbox.
	readAt time.Time
}

// connectionValues is what a person hands over to connect a mailbox.
type connectionValues struct {
	// address is the address of the mailbox.
	address string
	// aliases are the other addresses that reach the mailbox, nil to keep the stored ones of the same address.
	aliases []string
	// config names the organisation and the app at the provider.
	config microsoftConfig
	// encryptedSecret is the client secret, encrypted for the workspace.
	encryptedSecret []byte
	// lastError is the fixed word for what the check at the provider answered, empty when all is well.
	lastError string
}

// connectionChange is what saving a connection changed.
type connectionChange struct {
	// box is the mailbox of the workspace with its new address and aliases.
	box mailbox
	// replacedAddress is the address the mailbox had before, empty when it stays.
	replacedAddress string
	// startsImport reports a connection that reads the mail of the sync window from its start.
	startsImport bool
	// deletedFailures counts the failed mails deleted with the old connection.
	deletedFailures int
}

// connectionColumns reads every field of a connection, the time of the database last.
const connectionColumns = `tenant_id, mailbox_id, provider, address, provider_config, provider_secret, sync_cursor,
	restarted_rounds, listed_mails, matched_mails, backfill_before, next_poll_at, lease_token, last_polled_at,
	last_progress_at, gap_start, gap_end, last_error, failed_polls, now()`

// scanConnection returns the connection a row of connectionColumns holds, its times in UTC.
func scanConnection(row pgx.Row) (connection, error) {
	var conn connection
	err := row.Scan(
		&conn.tenantID, &conn.mailboxID, &conn.provider, &conn.address, &conn.config, &conn.encryptedSecret,
		&conn.syncCursor, &conn.restartedRounds, &conn.listedMails, &conn.matchedMails, &conn.backfillBefore,
		&conn.nextPollAt, (*zeronull.UUID)(&conn.leaseToken), (*zeronull.Timestamptz)(&conn.lastPolledAt),
		&conn.lastProgressAt, (*zeronull.Timestamptz)(&conn.gapStart), (*zeronull.Timestamptz)(&conn.gapEnd),
		&conn.lastError, &conn.failedPolls, &conn.readAt,
	)
	if err != nil {
		return connection{}, err
	}
	for _, at := range []*time.Time{
		&conn.backfillBefore, &conn.nextPollAt, &conn.lastPolledAt, &conn.lastProgressAt, &conn.gapStart, &conn.gapEnd,
		&conn.readAt,
	} {
		*at = at.UTC()
	}
	return conn, nil
}

// readConnection returns the connection of the workspace tenant, and whether the workspace has one.
func readConnection(ctx context.Context, db rowQuerier, tenant uuid.UUID) (connection, bool, error) {
	conn, err := scanConnection(db.QueryRow(ctx,
		"SELECT "+connectionColumns+" FROM plugin_email.mailbox_connections WHERE tenant_id = $1", tenant))
	if errors.Is(err, pgx.ErrNoRows) {
		return connection{}, false, nil
	}
	if err != nil {
		return connection{}, false, fmt.Errorf("email: read the connection: %w", err)
	}
	return conn, true, nil
}

// claimConnection leases the most overdue mailbox no worker reads for the time lease, and reports whether one was due.
func claimConnection(
	ctx context.Context, db rowQuerier, lease, pauseMax time.Duration, takesFirstImports bool,
) (connection, bool, error) {
	conn, err := scanConnection(db.QueryRow(ctx, `UPDATE plugin_email.mailbox_connections
		SET leased_until = now() + $1::interval, lease_token = gen_random_uuid()
		WHERE mailbox_id = (
			SELECT mailbox_id FROM plugin_email.mailbox_connections
			WHERE (next_poll_at <= now() OR next_poll_at > now() + $2::interval + $1::interval)
				AND (leased_until IS NULL OR leased_until <= now() OR leased_until > now() + 2 * $1::interval)
				AND ($3 OR last_polled_at IS NOT NULL)
			ORDER BY next_poll_at, mailbox_id
			LIMIT 1
			FOR UPDATE SKIP LOCKED
		)
		RETURNING `+connectionColumns,
		lease, pauseMax, takesFirstImports))
	if errors.Is(err, pgx.ErrNoRows) {
		return connection{}, false, nil
	}
	if err != nil {
		return connection{}, false, fmt.Errorf("email: claim a mailbox: %w", err)
	}
	return conn, true, nil
}

// leaseCondition holds a statement to the one connection $1 and $2 name while its lease is $3.
const leaseCondition = " WHERE tenant_id = $1 AND mailbox_id = $2 AND lease_token = $3"

// leaseArguments returns the arguments of leaseCondition for conn followed by args.
func leaseArguments(conn connection, args []any) []any {
	return append([]any{conn.tenantID, conn.mailboxID, conn.leaseToken}, args...)
}

// execUnderLease runs statement, which answers one row while the lease of conn holds, its failure naming action.
func execUnderLease(
	ctx context.Context, db statementRunner, conn connection, action, statement string, args ...any,
) error {
	tag, err := db.Exec(ctx, statement, leaseArguments(conn, args)...)
	if err != nil {
		return fmt.Errorf("email: %s: %w", action, err)
	}
	if tag.RowsAffected() == 0 {
		return errLeaseLost
	}
	return nil
}

// updateUnderLease returns conn as statement leaves its row while its lease holds, its failure naming action.
func updateUnderLease(
	ctx context.Context, db rowQuerier, conn connection, action, statement string, args ...any,
) (connection, error) {
	updatedConn, err := scanConnection(db.QueryRow(ctx, statement, leaseArguments(conn, args)...))
	if errors.Is(err, pgx.ErrNoRows) {
		return connection{}, errLeaseLost
	}
	if err != nil {
		return connection{}, fmt.Errorf("email: %s: %w", action, err)
	}
	updatedConn.readAt = conn.readAt
	return updatedConn, nil
}

// listedPage is what the read of one page of a listing leaves to save.
type listedPage struct {
	// cursor is the place after the page.
	cursor string
	// listedMails counts the mails of the page.
	listedMails int
	// matchedMails counts the mails of the page that name a known contact.
	matchedMails int
	// endsRound reports the last page of a round.
	endsRound bool
}

// savePage returns conn moved past page, its round started at the claim of the run that saved its first page.
func savePage(ctx context.Context, db rowQuerier, conn connection, page listedPage) (connection, error) {
	return updateUnderLease(ctx, db, conn, "save the page", `UPDATE plugin_email.mailbox_connections
		SET sync_cursor = $4, listed_mails = listed_mails + $5, matched_mails = matched_mails + $6,
			skipped_refs = '{}', last_progress_at = now(),
			round_started_at = CASE WHEN $7 THEN NULL ELSE coalesce(round_started_at, $8) END,
			last_polled_at = CASE WHEN $7 THEN coalesce(round_started_at, $8) ELSE last_polled_at END,
			restarted_rounds = CASE WHEN $7 THEN 0 ELSE restarted_rounds END`+
		leaseCondition+` RETURNING `+connectionColumns,
		page.cursor, page.listedMails, page.matchedMails, page.endsRound, conn.readAt)
}

// restartRound returns conn back at the start of its listing, mail from before its last finished round counted as old.
func restartRound(ctx context.Context, db rowQuerier, conn connection) (connection, error) {
	return updateUnderLease(ctx, db, conn, "start the round over", `UPDATE plugin_email.mailbox_connections
		SET sync_cursor = '', skipped_refs = '{}', listed_mails = 0, matched_mails = 0, round_started_at = NULL,
			restarted_rounds = restarted_rounds + 1, backfill_before = coalesce(last_polled_at, backfill_before)`+
		leaseCondition+` RETURNING `+connectionColumns)
}

// saveGap stores that nobody listed the mail conn's mailbox received from start to end, never shorter within a round.
func saveGap(ctx context.Context, db statementRunner, conn connection, start, end time.Time) error {
	return execUnderLease(ctx, db, conn, "save the gap", `UPDATE plugin_email.mailbox_connections
		SET gap_start = $4, gap_end = CASE WHEN round_started_at IS NULL THEN $5 ELSE greatest(gap_end, $5) END`+
		leaseCondition, start, end)
}

// settlement is how a run over a mailbox ended.
type settlement struct {
	// wait is how long the mailbox rests until its next run.
	wait time.Duration
	// lastError is the fixed word for what went wrong, empty when all is well.
	lastError string
	// failedPolls counts the failed runs in a row, this one included.
	failedPolls int
	// madeProgress reports a run that saved a page or finished a mail.
	madeProgress bool
}

// settle gives the lease of conn back and stores the result of its run.
func settle(ctx context.Context, db statementRunner, conn connection, result settlement) error {
	return execUnderLease(ctx, db, conn, "settle the mailbox", `UPDATE plugin_email.mailbox_connections
		SET leased_until = NULL, lease_token = NULL, next_poll_at = now() + $4::interval, last_error = $5,
			failed_polls = $6, last_progress_at = CASE WHEN $7 THEN now() ELSE last_progress_at END`+leaseCondition,
		result.wait, result.lastError, result.failedPolls, result.madeProgress)
}

// readKnownRefs returns which of refs the mailbox of conn holds as stored or skipped mail, or as failed mail it listed.
func readKnownRefs(ctx context.Context, db querier, conn connection, refs []string) (map[string]bool, error) {
	rows, _ := db.Query(ctx, `SELECT provider_ref FROM plugin_email.provider_refs
			WHERE tenant_id = $1 AND mailbox_id = $2 AND provider_ref = ANY($3)
		UNION SELECT provider_ref FROM plugin_email.failed_mail
			WHERE tenant_id = $1 AND mailbox_id = $2 AND provider_ref = ANY($3) AND received_at IS NOT NULL
		UNION SELECT skipped.ref FROM plugin_email.mailbox_connections, unnest(skipped_refs) AS skipped (ref)
			WHERE tenant_id = $1 AND mailbox_id = $2 AND skipped.ref = ANY($3)`,
		conn.tenantID, conn.mailboxID, refs)
	knownRefs := map[string]bool{}
	var ref string
	if _, err := pgx.ForEachRow(rows, []any{&ref}, func() error {
		knownRefs[ref] = true
		return nil
	}); err != nil {
		return nil, fmt.Errorf("email: read the known mail of a page: %w", err)
	}
	return knownRefs, nil
}

// encryptClientSecret returns secret encrypted for the workspace tenant.
func encryptClientSecret(
	ctx context.Context, encrypter sdk.Encrypter, tenant uuid.UUID, secret string,
) ([]byte, error) {
	encrypted, err := encrypter.Encrypt(sdk.WithTenant(ctx, tenant), clientSecretPurpose, []byte(secret))
	if err != nil {
		return nil, fmt.Errorf("email: encrypt the client secret: %w", err)
	}
	return encrypted, nil
}

// decryptClientSecret returns the client secret of conn, decrypted for its workspace.
func decryptClientSecret(ctx context.Context, encrypter sdk.Encrypter, conn connection) (string, error) {
	secret, err := encrypter.Decrypt(sdk.WithTenant(ctx, conn.tenantID), clientSecretPurpose, conn.encryptedSecret)
	if err != nil {
		return "", fmt.Errorf("email: decrypt the client secret: %w", err)
	}
	return string(secret), nil
}

// saveConnection connects the workspace tenant to the mailbox values names inside tx, errMailboxTaken when it cannot.
func saveConnection(
	ctx context.Context, tx pgx.Tx, tenant uuid.UUID, values connectionValues, syncWindow time.Duration,
) (connectionChange, error) {
	values.address = strings.ToLower(strings.TrimSpace(values.address))
	box, replacedAddress, err := moveMailbox(ctx, tx, tenant, values.address, values.aliases)
	if err != nil {
		return connectionChange{}, err
	}
	change := connectionChange{box: box, replacedAddress: replacedAddress}
	isSameMailbox, err := updateConnection(ctx, tx, tenant, values)
	if err != nil {
		return connectionChange{}, err
	}
	if !isSameMailbox {
		change.startsImport = true
		change.deletedFailures, err = replaceConnection(ctx, tx, tenant, box.id, values)
	} else {
		err = makeFailedMailDue(ctx, tx, tenant, box.id, syncWindow)
	}
	if err != nil {
		return connectionChange{}, err
	}
	return change, nil
}

// moveMailbox puts the workspace's mailbox at address inside tx, returning it and the address it replaced, if any.
func moveMailbox(
	ctx context.Context, tx pgx.Tx, tenant uuid.UUID, address string, aliases []string,
) (mailbox, string, error) {
	oldBox, found, err := lockWorkspaceMailbox(ctx, tx, tenant)
	if err == nil && !found {
		oldBox, err = ensureMailbox(ctx, tx, tenant, address, aliases)
	}
	if err != nil {
		return mailbox{}, "", err
	}
	box, replacedAddress := mailbox{id: oldBox.id, address: address, aliases: aliases}, ""
	if !strings.EqualFold(oldBox.address, address) {
		replacedAddress = oldBox.address
	} else if aliases == nil {
		box.aliases = oldBox.aliases
	}
	return box, replacedAddress, updateMailbox(ctx, tx, tenant, box)
}

// updateConnection gives the workspace's connection the new values, reporting whether it is at the same mailbox.
func updateConnection(
	ctx context.Context, db statementRunner, tenant uuid.UUID, values connectionValues,
) (bool, error) {
	tag, err := db.Exec(ctx, `UPDATE plugin_email.mailbox_connections
		SET provider_config = $4, provider_secret = $5, last_error = $6, failed_polls = 0, next_poll_at = now(),
			last_progress_at = now(), leased_until = NULL, lease_token = NULL
		WHERE tenant_id = $1 AND provider = $2 AND address = $3
			AND provider_config ->> 'tenant_id' = $4::jsonb ->> 'tenant_id'`,
		tenant, microsoftProvider, values.address, values.config, values.encryptedSecret, values.lastError)
	if err != nil {
		return false, fmt.Errorf("email: update the connection: %w", err)
	}
	return tag.RowsAffected() > 0, nil
}

// replaceConnection connects the mailbox id names anew inside tx, counting the failed mails deleted with the old one.
func replaceConnection(
	ctx context.Context, tx pgx.Tx, tenant, id uuid.UUID, values connectionValues,
) (int, error) {
	deletedFailures, err := deleteConnection(ctx, tx, tenant)
	if err != nil {
		return 0, err
	}
	_, err = tx.Exec(ctx, `INSERT INTO plugin_email.mailbox_connections (mailbox_id, tenant_id, provider, address,
			provider_config, provider_secret, last_error, backfill_before, next_poll_at, last_progress_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, now(), now(), now())`,
		id, tenant, microsoftProvider, values.address, values.config, values.encryptedSecret, values.lastError)
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == uniqueViolation {
		return 0, errMailboxTaken
	}
	if err != nil {
		return 0, fmt.Errorf("email: store the connection: %w", err)
	}
	return deletedFailures, nil
}

// deleteConnection deletes the connection of the workspace tenant inside tx, counting the failed mails deleted with it.
func deleteConnection(ctx context.Context, tx pgx.Tx, tenant uuid.UUID) (int, error) {
	_, err := tx.Exec(ctx, "DELETE FROM plugin_email.mailbox_connections WHERE tenant_id = $1", tenant)
	if err != nil {
		return 0, fmt.Errorf("email: delete the connection: %w", err)
	}
	tag, err := tx.Exec(ctx,
		"DELETE FROM plugin_email.failed_mail WHERE tenant_id = $1 AND starts_with(provider_ref, $2)",
		tenant, microsoftPrefix)
	if err != nil {
		return 0, fmt.Errorf("email: delete the failed mail of the mailbox: %w", err)
	}
	return int(tag.RowsAffected()), nil
}
