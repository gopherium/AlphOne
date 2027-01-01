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

	"github.com/gopherium/alphone/plugins/email/provider"
)

const (
	// permanentDatabaseError marks a mail the database rejects for good, which is never tried again.
	permanentDatabaseError = "permanent_database_error"
	// temporaryDatabaseError marks a mail that failed on a database error a retry can pass.
	temporaryDatabaseError = "temporary_database_error"
	// fileStoreError marks a mail one of whose files the file store could not save.
	fileStoreError = "file_store_error"
	// providerError marks a mail its provider failed to hand over.
	providerError = "provider_error"
	// mailNotFound marks a mail its provider listed and then said it does not hold.
	mailNotFound = "not_found"
	// attemptInterrupted marks a mail whose last try started and never ended.
	attemptInterrupted = "interrupted"
	// attemptTooSlow marks a mail that used up the whole time of a read by itself.
	attemptTooSlow = "too_slow"
	// attemptPanicked marks a mail the code that reads it panicked on.
	attemptPanicked = "panic"
)

// failedMail is what one mail that could not be stored left behind.
type failedMail struct {
	// reason says what failed, one of the eight fixed reasons.
	reason string
	// firstFailedAt is when the mail first failed.
	firstFailedAt time.Time
	// lastFailedAt is when the mail last failed.
	lastFailedAt time.Time
	// attempts counts how many times the mail was tried.
	attempts int
	// unfinishedAttempts counts the last tries in a row that ended with the process, the time or a panic.
	unfinishedAttempts int
	// nextAttemptAt is when the mail is tried again, zero when nobody tries it again by itself.
	nextAttemptAt time.Time
}

// dueMail is one failed mail whose next try has come.
type dueMail struct {
	// in is the mail as its first try handed it to an ingest, with no raw mail to read.
	in Incoming
	// failure is what its last try left behind.
	failure failedMail
}

// setAsideMail is one failed mail of a connected mailbox that nobody tries again by itself.
type setAsideMail struct {
	// receivedAt is when the mailbox received the mail.
	receivedAt time.Time
	// reason says what failed at the last try.
	reason string
}

// setAsidePage is the newest mail set aside, beside how many mails are.
type setAsidePage struct {
	// items are the mails of the page, newest first.
	items []setAsideMail
	// total counts every mail set aside.
	total int
}

// isSetAside reports whether an ingest leaves the mail out at now, never one whose last try did not end.
func (f failedMail) isSetAside(now time.Time, window time.Duration) bool {
	if f.reason == attemptInterrupted {
		return false
	}
	return f.reason == permanentDatabaseError || now.Sub(f.firstFailedAt) > window
}

// scanTargets returns where a row of failed_mail is read into, from its reason to its next attempt.
func (f *failedMail) scanTargets() []any {
	return []any{
		&f.reason, &f.firstFailedAt, &f.lastFailedAt, &f.attempts, &f.unfinishedAttempts,
		(*zeronull.Timestamptz)(&f.nextAttemptAt),
	}
}

// inUTC returns the failure with every time in UTC.
func (f failedMail) inUTC() failedMail {
	f.firstFailedAt, f.lastFailedAt = f.firstFailedAt.UTC(), f.lastFailedAt.UTC()
	f.nextAttemptAt = f.nextAttemptAt.UTC()
	return f
}

// failureReason returns the fixed reason err sets a mail aside for, never the text of err.
func failureReason(err error) string {
	var pgErr *pgconn.PgError
	switch {
	case errors.Is(err, errMailPanicked):
		return attemptPanicked
	case errors.Is(err, provider.ErrMessageNotFound):
		return mailNotFound
	case errors.Is(err, errDownload):
		return providerError
	case errors.Is(err, errFileStore):
		return fileStoreError
	case errors.As(err, &pgErr) && (strings.HasPrefix(pgErr.Code, "22") || strings.HasPrefix(pgErr.Code, "23")):
		return permanentDatabaseError
	}
	return temporaryDatabaseError
}

// recordFailure sets aside the mail ref names in the mailbox of the workspace tenant for reason, failed at failedAt.
func recordFailure(
	ctx context.Context, db statementRunner, tenant, mailboxID uuid.UUID, ref, reason string, failedAt time.Time,
) error {
	_, err := db.Exec(ctx, `INSERT INTO plugin_email.failed_mail
			(tenant_id, mailbox_id, provider_ref, reason, first_failed_at, last_failed_at, attempts)
		VALUES ($1, $2, $3, $4, $5, $5, 1)
		ON CONFLICT (tenant_id, mailbox_id, provider_ref) DO UPDATE
		SET reason = EXCLUDED.reason, last_failed_at = EXCLUDED.last_failed_at, unfinished_attempts = 0,
			attempts = plugin_email.failed_mail.attempts
				+ CASE WHEN plugin_email.failed_mail.reason = $6 THEN 0 ELSE 1 END`,
		tenant, mailboxID, ref, reason, failedAt, attemptInterrupted)
	if err != nil {
		return fmt.Errorf("email: set the mail aside: %w", err)
	}
	return nil
}

// readFailedMail returns the failure of the mail ref names in the workspace tenant's mailbox, and whether it failed.
func readFailedMail(
	ctx context.Context, db rowQuerier, tenant, mailboxID uuid.UUID, ref string,
) (failedMail, bool, error) {
	var failure failedMail
	err := db.QueryRow(ctx, `SELECT reason, first_failed_at, last_failed_at, attempts, unfinished_attempts,
			next_attempt_at
		FROM plugin_email.failed_mail WHERE tenant_id = $1 AND mailbox_id = $2 AND provider_ref = $3`,
		tenant, mailboxID, ref,
	).Scan(failure.scanTargets()...)
	if errors.Is(err, pgx.ErrNoRows) {
		return failedMail{}, false, nil
	}
	if err != nil {
		return failedMail{}, false, fmt.Errorf("email: read the failure of a mail: %w", err)
	}
	return failure.inUTC(), true, nil
}

// leasedMailbox names as leased the connection of $1 and $2 while its lease is $3, locked until the statement ends.
const leasedMailbox = `WITH leased AS (
		SELECT tenant_id, mailbox_id FROM plugin_email.mailbox_connections
		WHERE tenant_id = $1 AND mailbox_id = $2 AND lease_token = $3 FOR SHARE
	)`

// startAttempt stores that a try of the mail in begins, tried again after wait unless something ends the try.
func startAttempt(ctx context.Context, db statementRunner, conn connection, in Incoming, wait time.Duration) error {
	return execUnderLease(ctx, db, conn, "start a try of a mail", leasedMailbox+`
		INSERT INTO plugin_email.failed_mail (tenant_id, mailbox_id, provider_ref, reason, first_failed_at,
			last_failed_at, attempts, unfinished_attempts, next_attempt_at, received_at, sent_copy, backfill,
			provider_thread_id)
		SELECT tenant_id, mailbox_id, $4, $5, now(), now(), 1, 1, now() + $6::interval, $7, $8, $9, $10 FROM leased
		ON CONFLICT (tenant_id, mailbox_id, provider_ref) DO UPDATE
		SET reason = EXCLUDED.reason, last_failed_at = EXCLUDED.last_failed_at,
			attempts = plugin_email.failed_mail.attempts + 1,
			unfinished_attempts = plugin_email.failed_mail.unfinished_attempts + 1,
			next_attempt_at = EXCLUDED.next_attempt_at, received_at = EXCLUDED.received_at,
			sent_copy = EXCLUDED.sent_copy, backfill = EXCLUDED.backfill,
			provider_thread_id = EXCLUDED.provider_thread_id`,
		in.ProviderRef, attemptInterrupted, wait, in.ReceivedAt, in.SentCopy, in.Backfill, in.ProviderThreadID)
}

// failAttempt stores that the started try of the mail ref names failed for reason, tried again after wait.
func failAttempt(
	ctx context.Context, db statementRunner, conn connection, ref, reason string, wait time.Duration,
) error {
	return endAttempt(ctx, db, conn, "store the next try of a mail", ref, reason, &wait)
}

// setMailAside stores that the started try of the mail ref names failed for reason and that no other try follows.
func setMailAside(ctx context.Context, db statementRunner, conn connection, ref, reason string) error {
	return endAttempt(ctx, db, conn, "set the mail aside", ref, reason, nil)
}

// endAttempt stores why the try of the mail ref names failed, tried again after wait or never when wait is nil.
func endAttempt(
	ctx context.Context, db statementRunner, conn connection, action, ref, reason string, wait *time.Duration,
) error {
	return execUnderLease(ctx, db, conn, action, leasedMailbox+`, ended AS (
			UPDATE plugin_email.failed_mail
			SET reason = $5, last_failed_at = now(), next_attempt_at = now() + $6::interval,
				unfinished_attempts = CASE WHEN $5 = ANY($7) THEN unfinished_attempts ELSE 0 END
			WHERE tenant_id = $1 AND mailbox_id = $2 AND provider_ref = $4 AND EXISTS (SELECT FROM leased)
		)
		SELECT mailbox_id FROM leased`,
		ref, reason, wait, []string{attemptInterrupted, attemptTooSlow, attemptPanicked})
}

// undoAttempt takes the started try of the mail ref names back, leaving previousFailure or no failure when it is empty.
func undoAttempt(
	ctx context.Context, db statementRunner, conn connection, ref string, previousFailure failedMail,
) error {
	const action = "undo a try of a mail"
	if previousFailure.attempts == 0 {
		return execUnderLease(ctx, db, conn, action, leasedMailbox+`, undone AS (
				DELETE FROM plugin_email.failed_mail
				WHERE tenant_id = $1 AND mailbox_id = $2 AND provider_ref = $4 AND EXISTS (SELECT FROM leased)
			)
			SELECT mailbox_id FROM leased`, ref)
	}
	return execUnderLease(ctx, db, conn, action, leasedMailbox+`, undone AS (
			UPDATE plugin_email.failed_mail
			SET reason = $5, last_failed_at = $6, attempts = $7, unfinished_attempts = $8, next_attempt_at = $9
			WHERE tenant_id = $1 AND mailbox_id = $2 AND provider_ref = $4 AND EXISTS (SELECT FROM leased)
		)
		SELECT mailbox_id FROM leased`,
		ref, previousFailure.reason, previousFailure.lastFailedAt, previousFailure.attempts,
		previousFailure.unfinishedAttempts, zeronull.Timestamptz(previousFailure.nextAttemptAt))
}

// skipMail deletes the failure of the mail ref names and keeps ref among the skipped mail of the page.
func skipMail(ctx context.Context, db statementRunner, conn connection, ref string) error {
	return execUnderLease(ctx, db, conn, "skip a mail", `WITH leased AS (
			UPDATE plugin_email.mailbox_connections SET skipped_refs = array_append(skipped_refs, $4)
			WHERE tenant_id = $1 AND mailbox_id = $2 AND lease_token = $3
			RETURNING mailbox_id
		), skipped AS (
			DELETE FROM plugin_email.failed_mail
			WHERE tenant_id = $1 AND mailbox_id = $2 AND provider_ref = $4 AND EXISTS (SELECT FROM leased)
		)
		SELECT mailbox_id FROM leased`, ref)
}

// readDueMails returns up to limit failed mails conn listed whose next try has come, longest overdue first.
func readDueMails(ctx context.Context, db querier, conn connection, limit int) ([]dueMail, error) {
	rows, _ := db.Query(ctx, `SELECT provider_ref, provider_thread_id, received_at, sent_copy, backfill, reason,
			first_failed_at, last_failed_at, attempts, unfinished_attempts, next_attempt_at
		FROM plugin_email.failed_mail
		WHERE tenant_id = $1 AND mailbox_id = $2 AND next_attempt_at <= now() AND received_at IS NOT NULL
		ORDER BY next_attempt_at, provider_ref
		LIMIT $3`,
		conn.tenantID, conn.mailboxID, limit)
	mails, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (dueMail, error) {
		mail := dueMail{in: Incoming{MailboxID: conn.mailboxID}}
		err := row.Scan(append([]any{
			&mail.in.ProviderRef, &mail.in.ProviderThreadID, &mail.in.ReceivedAt, &mail.in.SentCopy, &mail.in.Backfill,
		}, mail.failure.scanTargets()...)...)
		mail.in.ReceivedAt, mail.failure = mail.in.ReceivedAt.UTC(), mail.failure.inUTC()
		return mail, err
	})
	if err != nil {
		return nil, fmt.Errorf("email: read the mail to try again: %w", err)
	}
	return mails, nil
}

// countMailsToRetry counts the failed mails of the workspace tenant to try again, none whose first try still runs.
func countMailsToRetry(ctx context.Context, db rowQuerier, tenant uuid.UUID, lease time.Duration) (int, error) {
	var count int
	if err := db.QueryRow(ctx, `SELECT count(*) FROM plugin_email.failed_mail AS mail
		WHERE tenant_id = $1 AND next_attempt_at IS NOT NULL AND NOT (attempts = 1 AND reason = $2 AND EXISTS (
			SELECT FROM plugin_email.mailbox_connections
			WHERE tenant_id = $1 AND mailbox_id = mail.mailbox_id AND leased_until > now()
				AND leased_until - $3::interval <= mail.last_failed_at))`,
		tenant, attemptInterrupted, lease).Scan(&count); err != nil {
		return 0, fmt.Errorf("email: count the mail to try again: %w", err)
	}
	return count, nil
}

// readSetAsideMails returns the newest mails of the workspace tenant's mailbox set aside, at least one asked for.
func readSetAsideMails(ctx context.Context, db querier, tenant uuid.UUID, limit int) (setAsidePage, error) {
	var page setAsidePage
	rows, _ := db.Query(ctx, `SELECT received_at, reason, count(*) OVER () FROM plugin_email.failed_mail
		WHERE tenant_id = $1 AND received_at IS NOT NULL AND next_attempt_at IS NULL
		ORDER BY received_at DESC, provider_ref
		LIMIT $2`,
		tenant, limit)
	items, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (setAsideMail, error) {
		var mail setAsideMail
		err := row.Scan(&mail.receivedAt, &mail.reason, &page.total)
		mail.receivedAt = mail.receivedAt.UTC()
		return mail, err
	})
	if err != nil {
		return setAsidePage{}, fmt.Errorf("email: read the mail set aside: %w", err)
	}
	page.items = items
	return page, nil
}

// makeFailedMailDue makes every failed mail of the connected mailbox received within syncWindow due for another try.
func makeFailedMailDue(
	ctx context.Context, db statementRunner, tenant, mailboxID uuid.UUID, syncWindow time.Duration,
) error {
	_, err := db.Exec(ctx, `UPDATE plugin_email.failed_mail SET next_attempt_at = now(), unfinished_attempts = 0
		WHERE tenant_id = $1 AND mailbox_id = $2 AND starts_with(provider_ref, $3)
			AND received_at >= now() - $4::interval`,
		tenant, mailboxID, microsoftPrefix, syncWindow)
	if err != nil {
		return fmt.Errorf("email: make the failed mail due: %w", err)
	}
	return nil
}

// deleteFailedMail removes the failure of the mail ref names in the mailbox of the workspace tenant.
func deleteFailedMail(ctx context.Context, db statementRunner, tenant, mailboxID uuid.UUID, ref string) error {
	_, err := db.Exec(ctx, `DELETE FROM plugin_email.failed_mail
		WHERE tenant_id = $1 AND mailbox_id = $2 AND provider_ref = $3`,
		tenant, mailboxID, ref)
	if err != nil {
		return fmt.Errorf("email: delete the failure of a mail: %w", err)
	}
	return nil
}
