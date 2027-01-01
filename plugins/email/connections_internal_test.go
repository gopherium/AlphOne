// SPDX-License-Identifier: Elastic-2.0

package email

import (
	"bytes"
	"context"
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype/zeronull"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/gopherium/alphone/sdk"
)

// organisationID names the organisation at Microsoft the connection tests read a mailbox of.
var organisationID = uuid.MustParse("11111111-2222-4333-8444-555555555555")

// appID names the app at Microsoft the connection tests read a mailbox with.
var appID = uuid.MustParse("66666666-7777-4888-9999-000000000000")

// connectionWindow is how old a mail may be in the connection tests to be read.
const connectionWindow = 720 * time.Hour

// clientSecret is the client secret of the connection tests.
const clientSecret = "synthetic-client-secret"

// workspaceEncrypter ties each value to its workspace and purpose without a key.
type workspaceEncrypter struct{}

// Encrypt returns plaintext reversed behind the workspace of ctx and purpose.
func (workspaceEncrypter) Encrypt(ctx context.Context, purpose string, plaintext []byte) ([]byte, error) {
	reversed := slices.Clone(plaintext)
	slices.Reverse(reversed)
	return append(encryptionPrefix(ctx, purpose), reversed...), nil
}

// Decrypt returns what Encrypt took, ErrCannotDecrypt for another workspace or purpose.
func (workspaceEncrypter) Decrypt(ctx context.Context, purpose string, ciphertext []byte) ([]byte, error) {
	reversed, found := bytes.CutPrefix(ciphertext, encryptionPrefix(ctx, purpose))
	if !found {
		return nil, sdk.ErrCannotDecrypt
	}
	plaintext := slices.Clone(reversed)
	slices.Reverse(plaintext)
	return plaintext, nil
}

// encryptionPrefix returns the bytes that tie a value to the workspace of ctx and to purpose.
func encryptionPrefix(ctx context.Context, purpose string) []byte {
	return []byte(sdk.TenantOrDefault(ctx).String() + "/" + purpose + "/")
}

// keylessEncrypter is the encrypter of a host with no encryption key.
type keylessEncrypter struct{}

// Encrypt returns ErrNoEncryptionKey.
func (keylessEncrypter) Encrypt(context.Context, string, []byte) ([]byte, error) {
	return nil, sdk.ErrNoEncryptionKey
}

// Decrypt returns ErrNoEncryptionKey.
func (keylessEncrypter) Decrypt(context.Context, string, []byte) ([]byte, error) {
	return nil, sdk.ErrNoEncryptionKey
}

// valuesAt returns the values that connect the mailbox at address, with no word on its aliases.
func valuesAt(address string) connectionValues {
	return connectionValues{
		address: address, config: microsoftConfig{TenantID: organisationID, ClientID: appID},
		encryptedSecret: []byte("first encrypted secret"),
	}
}

// trySave runs saveConnection in a transaction of its own that commits when it answers no error.
func trySave(
	t *testing.T, pool *pgxpool.Pool, tenant uuid.UUID, values connectionValues,
) (connectionChange, error) {
	t.Helper()
	tx := beginTx(t, pool)
	change, err := saveConnection(t.Context(), tx, tenant, values, connectionWindow)
	if err != nil {
		return change, errors.Join(err, tx.Rollback(t.Context()))
	}
	return change, tx.Commit(t.Context())
}

// connect saves values as the connection of the workspace tenant, failing the test on an error.
func connect(t *testing.T, pool *pgxpool.Pool, tenant uuid.UUID, values connectionValues) connectionChange {
	t.Helper()
	change, err := trySave(t, pool, tenant, values)
	if err != nil {
		t.Fatalf("saveConnection() error = %v, want nil", err)
	}
	return change
}

// storedConnection reads the connection of the workspace tenant, failing the test when there is none.
func storedConnection(t *testing.T, db rowQuerier, tenant uuid.UUID) connection {
	t.Helper()
	conn, found, err := readConnection(t.Context(), db, tenant)
	if err != nil || !found {
		t.Fatalf("readConnection() = %+v, %t, %v, want the connection", conn, found, err)
	}
	return conn
}

// setColumns sets columns of the connection of the workspace tenant, args counted from $2.
func setColumns(t *testing.T, db execer, tenant uuid.UUID, assignments string, args ...any) {
	t.Helper()
	tag, err := db.Exec(t.Context(), "UPDATE plugin_email.mailbox_connections SET "+assignments+" WHERE tenant_id = $1",
		append([]any{tenant}, args...)...)
	if err != nil || tag.RowsAffected() != 1 {
		t.Fatalf("setting %s changed %d connections, %v, want 1", assignments, tag.RowsAffected(), err)
	}
}

// databaseTime returns the time of the database.
func databaseTime(t *testing.T, db rowReader) time.Time {
	t.Helper()
	var now time.Time
	if err := db.QueryRow(t.Context(), "SELECT now()").Scan(&now); err != nil {
		t.Fatalf("reading the time of the database: %v", err)
	}
	return now.UTC()
}

// isRecent reports whether at is no older than the start of a test at since and not ahead of the database.
func isRecent(t *testing.T, db rowReader, at, since time.Time) bool {
	t.Helper()
	return !at.Before(since) && !at.After(databaseTime(t, db))
}

// failedMailAt returns a mail received at receivedAt that failed once for reason and is tried again at next.
func failedMailAt(ref, reason string, receivedAt, next time.Time) dueMail {
	return dueMail{
		in: Incoming{ProviderRef: ref, ReceivedAt: receivedAt},
		failure: failedMail{
			reason: reason, firstFailedAt: receivedAt, lastFailedAt: receivedAt, attempts: 1, nextAttemptAt: next,
		},
	}
}

// storeFailures stores each of mails as a failed mail of the mailbox box in the workspace tenant.
func storeFailures(t *testing.T, db execer, tenant uuid.UUID, box mailbox, mails ...dueMail) {
	t.Helper()
	for _, mail := range mails {
		if _, err := db.Exec(t.Context(), `INSERT INTO plugin_email.failed_mail (tenant_id, mailbox_id, provider_ref,
				reason, first_failed_at, last_failed_at, attempts, unfinished_attempts, next_attempt_at, received_at,
				sent_copy, backfill, provider_thread_id)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
			tenant, box.id, mail.in.ProviderRef, mail.failure.reason, mail.failure.firstFailedAt,
			mail.failure.lastFailedAt, mail.failure.attempts, mail.failure.unfinishedAttempts,
			zeronull.Timestamptz(mail.failure.nextAttemptAt), zeronull.Timestamptz(mail.in.ReceivedAt),
			mail.in.SentCopy, mail.in.Backfill, mail.in.ProviderThreadID); err != nil {
			t.Fatalf("storing the failure of %s: %v", mail.in.ProviderRef, err)
		}
	}
}

// failedRefs returns the references of the failed mail of the workspace tenant in order.
func failedRefs(t *testing.T, db rowReader, tenant uuid.UUID) []string {
	t.Helper()
	refs := []string{}
	if err := db.QueryRow(t.Context(), `SELECT coalesce(array_agg(provider_ref ORDER BY provider_ref), '{}')
		FROM plugin_email.failed_mail WHERE tenant_id = $1`, tenant).Scan(&refs); err != nil {
		t.Fatalf("reading the failed mail: %v", err)
	}
	return refs
}

func TestSaveConnectionConnectsTheFirstMailboxOfAWorkspace(t *testing.T) {
	t.Parallel()

	pool := newMigratedPool(t)
	start := databaseTime(t, pool)
	values := valuesAt(" Info@Example.com ")
	values.aliases, values.lastError = []string{"sales@example.com"}, lastErrorAccessDenied

	change := connect(t, pool, sdk.DefaultTenantID, values)

	box, found, err := readWorkspaceMailbox(t.Context(), pool, sdk.DefaultTenantID)
	if err != nil || !found || box.address != "info@example.com" ||
		!slices.Equal(box.aliases, []string{"sales@example.com"}) {
		t.Fatalf("readWorkspaceMailbox() = %+v, %t, %v, want info@example.com with its alias", box, found, err)
	}
	if want := (connectionChange{box: box, startsImport: true}); !reflect.DeepEqual(change, want) {
		t.Errorf("saveConnection() = %+v, want %+v", change, want)
	}
	conn := storedConnection(t, pool, sdk.DefaultTenantID)
	want := connection{
		tenantID: sdk.DefaultTenantID, mailboxID: box.id, provider: "microsoft", address: "info@example.com",
		config: values.config, encryptedSecret: values.encryptedSecret, backfillBefore: conn.nextPollAt,
		nextPollAt: conn.nextPollAt, lastProgressAt: conn.nextPollAt, lastError: "access_denied", readAt: conn.readAt,
	}
	if !reflect.DeepEqual(conn, want) {
		t.Errorf("the connection = %+v, want a first import due at once, %+v", conn, want)
	}
	if !isRecent(t, pool, conn.nextPollAt, start) || conn.readAt.Before(conn.nextPollAt) {
		t.Errorf("the connection is due at %v and read at %v, want it due since the save", conn.nextPollAt, conn.readAt)
	}
}

func TestSaveConnectionKeepsTheCursorAndTheBackfillTimeForANewSecret(t *testing.T) {
	t.Parallel()

	pool := newMigratedPool(t)
	connect(t, pool, sdk.DefaultTenantID, valuesAt("info@example.com"))
	setColumns(t, pool, sdk.DefaultTenantID, `sync_cursor = 'the third page', restarted_rounds = 1, listed_mails = 200,
		matched_mails = 7, backfill_before = $2, last_polled_at = $3, last_progress_at = $3, next_poll_at = $4,
		gap_start = $2, gap_end = $3, last_error = 'invalid_credentials', failed_polls = 4,
		lease_token = gen_random_uuid(), leased_until = $4`,
		mailReceived, mailReceived.Add(time.Hour), mailReceived.Add(2*time.Hour))
	before := storedConnection(t, pool, sdk.DefaultTenantID)
	start := databaseTime(t, pool)
	values := valuesAt("INFO@example.com")
	values.config.ClientID, values.encryptedSecret = uuid.Must(uuid.NewV7()), []byte("second encrypted secret")

	change := connect(t, pool, sdk.DefaultTenantID, values)

	if change.startsImport || change.replacedAddress != "" || change.box.id != before.mailboxID {
		t.Errorf("saveConnection() = %+v, want the same mailbox read on from its place", change)
	}
	after := storedConnection(t, pool, sdk.DefaultTenantID)
	want := before
	want.config, want.encryptedSecret = values.config, values.encryptedSecret
	want.lastError, want.failedPolls, want.leaseToken = "", 0, uuid.Nil
	want.nextPollAt, want.lastProgressAt, want.readAt = after.nextPollAt, after.nextPollAt, after.readAt
	if !reflect.DeepEqual(after, want) {
		t.Errorf("the connection = %+v, want the place, the counts and the times kept, %+v", after, want)
	}
	if !isRecent(t, pool, after.nextPollAt, start) {
		t.Errorf("the connection is due at %v, want at once", after.nextPollAt)
	}
	if rows := countRows(t, pool, `SELECT count(*) FROM plugin_email.mailbox_connections
		WHERE tenant_id = $1 AND leased_until IS NULL`, sdk.DefaultTenantID); rows != 1 {
		t.Error("the connection keeps its old lease, want it free")
	}
}

func TestSaveConnectionMakesTheFailedMailOfTheSameAddressDueAgain(t *testing.T) {
	t.Parallel()

	pool := newMigratedPool(t)
	box := connect(t, pool, sdk.DefaultTenantID, valuesAt("info@example.com")).box
	start := databaseTime(t, pool)
	yesterday, later := start.Add(-24*time.Hour), start.Add(20*time.Minute)
	setAside := failedMailAt("microsoft:set-aside", attemptInterrupted, yesterday, time.Time{})
	setAside.failure.attempts, setAside.failure.unfinishedAttempts = 3, 3
	storeFailures(t, pool, sdk.DefaultTenantID, box, setAside,
		failedMailAt("microsoft:waiting", providerError, yesterday, later),
		failedMailAt("microsoft:old", providerError, start.Add(-connectionWindow-time.Hour), time.Time{}),
		failedMailAt("file:set-aside", permanentDatabaseError, yesterday, time.Time{}))

	change := connect(t, pool, sdk.DefaultTenantID, valuesAt("info@example.com"))

	if change.deletedFailures != 0 {
		t.Errorf("saveConnection() deleted %d failures, want none", change.deletedFailures)
	}
	for _, ref := range []string{"microsoft:set-aside", "microsoft:waiting"} {
		failure := heldFailure(t, pool, box, ref)
		if !isRecent(t, pool, failure.nextAttemptAt, start) || failure.unfinishedAttempts != 0 {
			t.Errorf("the failure of %s = %+v, want it due at once with its unfinished tries forgotten", ref, failure)
		}
		if !failure.firstFailedAt.Equal(yesterday) {
			t.Errorf("the failure of %s first failed at %v, want %v kept", ref, failure.firstFailedAt, yesterday)
		}
	}
	for _, ref := range []string{"microsoft:old", "file:set-aside"} {
		if failure := heldFailure(t, pool, box, ref); !failure.nextAttemptAt.IsZero() {
			t.Errorf("the failure of %s is tried at %v, want it left aside", ref, failure.nextAttemptAt)
		}
	}
}

func TestSaveConnectionStartsANewImportForAnotherAddressOrOrganisation(t *testing.T) {
	t.Parallel()

	otherOrganisation := valuesAt("info@example.com")
	otherOrganisation.config.TenantID = uuid.Must(uuid.NewV7())
	for name, test := range map[string]struct {
		values   connectionValues
		replaced string
	}{
		"another address":      {valuesAt("hello@example.com"), "info@example.com"},
		"another organisation": {otherOrganisation, ""},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			pool := newMigratedPool(t)
			box := connect(t, pool, sdk.DefaultTenantID, valuesAt("info@example.com")).box
			setColumns(t, pool, sdk.DefaultTenantID, `sync_cursor = 'the third page', skipped_refs = '{microsoft:a}',
				restarted_rounds = 2, listed_mails = 200, matched_mails = 7, backfill_before = $2, last_polled_at = $2,
				gap_start = $2, gap_end = $2, last_error = 'stalled', failed_polls = 4,
				lease_token = gen_random_uuid(), leased_until = $2`, mailReceived)

			change := connect(t, pool, sdk.DefaultTenantID, test.values)

			if !change.startsImport || change.box.id != box.id || change.replacedAddress != test.replaced {
				t.Errorf("saveConnection() = %+v, want a new import that replaces %q", change, test.replaced)
			}
			conn := storedConnection(t, pool, sdk.DefaultTenantID)
			want := connection{
				tenantID: sdk.DefaultTenantID, mailboxID: box.id, provider: "microsoft", address: test.values.address,
				config: test.values.config, encryptedSecret: test.values.encryptedSecret, backfillBefore: conn.nextPollAt,
				nextPollAt: conn.nextPollAt, lastProgressAt: conn.nextPollAt, readAt: conn.readAt,
			}
			if !reflect.DeepEqual(conn, want) {
				t.Errorf("the connection = %+v, want nothing of the old one, %+v", conn, want)
			}
		})
	}
}

func TestSaveConnectionDeletesTheFailedMailOfTheOldAddressAndKeepsThatOfTheFiles(t *testing.T) {
	t.Parallel()

	pool := newMigratedPool(t)
	acme := storeWorkspace(t, pool)
	box := connect(t, pool, sdk.DefaultTenantID, valuesAt("info@example.com")).box
	acmeBox := connect(t, pool, acme, valuesAt("sales@example.com")).box
	first := failedMailAt("microsoft:first", providerError, mailReceived, mailReceived)
	storeFailures(t, pool, sdk.DefaultTenantID, box, first,
		failedMailAt("microsoft:second", mailNotFound, mailReceived, time.Time{}),
		failedMailAt(failingRef, permanentDatabaseError, mailReceived, time.Time{}))
	storeFailures(t, pool, acme, acmeBox, first)

	change := connect(t, pool, sdk.DefaultTenantID, valuesAt("hello@example.com"))

	if change.deletedFailures != 2 {
		t.Errorf("saveConnection() deleted %d failures, want the 2 of the old address", change.deletedFailures)
	}
	if refs := failedRefs(t, pool, sdk.DefaultTenantID); !slices.Equal(refs, []string{failingRef}) {
		t.Errorf("the workspace keeps the failures %q, want the file alone", refs)
	}
	if refs := failedRefs(t, pool, acme); !slices.Equal(refs, []string{"microsoft:first"}) {
		t.Errorf("the other workspace keeps the failures %q, want its own", refs)
	}
}

func TestSaveConnectionDropsTheAliasesOfTheOldAddress(t *testing.T) {
	t.Parallel()

	storedAliases, givenAliases := []string{"sales@example.com"}, []string{"shop@example.com"}
	for name, test := range map[string]struct {
		address string
		aliases []string
		want    []string
	}{
		"the same address with no word on aliases": {"info@example.com", nil, storedAliases},
		"the same address with no alias":           {"info@example.com", []string{}, []string{}},
		"the same address with another alias":      {"info@example.com", givenAliases, givenAliases},
		"another address with no word on aliases":  {"hello@example.com", nil, []string{}},
		"another address with an alias":            {"hello@example.com", givenAliases, givenAliases},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			pool := newMigratedPool(t)
			first := valuesAt("info@example.com")
			first.aliases = storedAliases
			connect(t, pool, sdk.DefaultTenantID, first)
			second := valuesAt(test.address)
			second.aliases = test.aliases

			change := connect(t, pool, sdk.DefaultTenantID, second)

			box, _, err := readWorkspaceMailbox(t.Context(), pool, sdk.DefaultTenantID)
			if err != nil || !slices.Equal(box.aliases, test.want) || !slices.Equal(change.box.aliases, test.want) {
				t.Errorf("the mailbox = %+v, %v and saveConnection() = %+v, want the aliases %q", box, err, change, test.want)
			}
		})
	}
}

func TestSaveConnectionRejectsAMailboxAnotherWorkspaceHolds(t *testing.T) {
	t.Parallel()

	pool := newMigratedPool(t)
	acme := storeWorkspace(t, pool)
	connect(t, pool, sdk.DefaultTenantID, valuesAt("info@example.com"))

	_, err := trySave(t, pool, acme, valuesAt("Info@Example.com"))

	if !errors.Is(err, errMailboxTaken) {
		t.Errorf("saveConnection() of a mailbox another workspace holds error = %v, want %v", err, errMailboxTaken)
	}
	if _, found, err := readConnection(t.Context(), pool, acme); err != nil || found {
		t.Errorf("readConnection() = %t, %v, want nothing saved", found, err)
	}
	if rows := mailboxRows(t, pool, acme); rows != 0 {
		t.Errorf("the workspace holds %d mailboxes, want none", rows)
	}
}

func TestSaveConnectionTakesTheSameAddressOfAnotherOrganisation(t *testing.T) {
	t.Parallel()

	pool := newMigratedPool(t)
	acme := storeWorkspace(t, pool)
	connect(t, pool, sdk.DefaultTenantID, valuesAt("info@example.com"))
	values := valuesAt("info@example.com")
	values.config.TenantID = uuid.Must(uuid.NewV7())

	connect(t, pool, acme, values)

	if conn := storedConnection(t, pool, acme); conn.address != "info@example.com" || conn.config != values.config {
		t.Errorf("the connection = %+v, want info@example.com of the other organisation", conn)
	}
}

func TestSaveConnectionReplacesTheAddressOfTheWorkspaceMailbox(t *testing.T) {
	t.Parallel()

	pool := newMigratedPool(t)
	box := storeMailbox(t, pool, sdk.DefaultTenantID)

	change := connect(t, pool, sdk.DefaultTenantID, valuesAt("hello@example.com"))

	if change.box.id != box.id || change.replacedAddress != box.address || !change.startsImport {
		t.Errorf("saveConnection() = %+v, want the mailbox %v moved from %s", change, box.id, box.address)
	}
	stored, err := readMailbox(t.Context(), pool, sdk.DefaultTenantID, box.id)
	if err != nil || stored.address != "hello@example.com" || len(stored.aliases) != 0 {
		t.Errorf("readMailbox() = %+v, %v, want hello@example.com with no alias", stored, err)
	}
}

func TestSaveConnectionReportsEachStatementThatFails(t *testing.T) {
	t.Parallel()

	for act, test := range map[string]struct {
		stored   bool
		address  string
		fragment string
	}{
		"read the workspace mailbox": {true, "info@example.com", "FOR NO KEY UPDATE"},
		"ensure mailbox":             {false, "info@example.com", "INSERT INTO plugin_email.mailboxes"},
		"update the mailbox":         {true, "info@example.com", "UPDATE plugin_email.mailboxes"},
		"update the connection":      {true, "info@example.com", "SET provider_config"},
		"make the failed mail due":   {true, "info@example.com", "UPDATE plugin_email.failed_mail"},
		"delete the connection":      {true, "hello@example.com", "DELETE FROM plugin_email.mailbox_connections"},
		"delete the failed mail of the mailbox": {
			true, "hello@example.com", "DELETE FROM plugin_email.failed_mail",
		},
		"store the connection": {true, "hello@example.com", "INSERT INTO plugin_email.mailbox_connections"},
	} {
		t.Run(act, func(t *testing.T) {
			t.Parallel()
			pool := newMigratedPool(t)
			if test.stored {
				connect(t, pool, sdk.DefaultTenantID, valuesAt("info@example.com"))
			}
			tx := failingTx{Tx: beginTx(t, pool), fragment: test.fragment}

			change, err := saveConnection(t.Context(), tx, sdk.DefaultTenantID, valuesAt(test.address), connectionWindow)

			if pgCode(err) != undefinedFunction || !strings.HasPrefix(err.Error(), "email: "+act+": ") {
				t.Errorf("saveConnection() error = %v, want it to name the statement", err)
			}
			if !reflect.DeepEqual(change, connectionChange{}) {
				t.Errorf("saveConnection() = %+v beside an error, want nothing", change)
			}
		})
	}
}

func TestDeleteConnectionKeepsTheMailboxAndItsMail(t *testing.T) {
	t.Parallel()

	pool := newMigratedPool(t)
	acme := storeWorkspace(t, pool)
	box := connect(t, pool, sdk.DefaultTenantID, valuesAt("info@example.com")).box
	connect(t, pool, acme, valuesAt("sales@example.com"))
	storeFailures(t, pool, sdk.DefaultTenantID, box,
		failedMailAt("microsoft:first", providerError, mailReceived, mailReceived),
		failedMailAt(failingRef, permanentDatabaseError, mailReceived, time.Time{}))
	tx := beginTx(t, pool)
	mail := storeMail(t, tx, sdk.DefaultTenantID, mailRow(box, storeEmptyThread(t, tx, sdk.DefaultTenantID, box)))

	deletedFailures, err := deleteConnection(t.Context(), tx, sdk.DefaultTenantID)

	if err != nil || deletedFailures != 1 {
		t.Fatalf("deleteConnection() = %d, %v, want the one failed mail of the mailbox deleted", deletedFailures, err)
	}
	if _, found, err := readConnection(t.Context(), tx, sdk.DefaultTenantID); err != nil || found {
		t.Errorf("readConnection() after the delete = %t, %v, want none", found, err)
	}
	if refs := failedRefs(t, tx, sdk.DefaultTenantID); !slices.Equal(refs, []string{failingRef}) {
		t.Errorf("the workspace keeps the failures %q, want the file alone", refs)
	}
	if rows := countRows(t, tx, `SELECT count(*) FROM plugin_email.messages m
		JOIN plugin_email.mailboxes b ON b.id = m.mailbox_id WHERE m.id = $1`, mail); rows != 1 {
		t.Error("the mail or its mailbox is gone, want both kept")
	}
	storedConnection(t, tx, acme)
}

func TestDeleteConnectionDeletesNothingInAWorkspaceThatIsNotConnected(t *testing.T) {
	t.Parallel()

	pool := newMigratedPool(t)
	record(t, pool, storeMailbox(t, pool, sdk.DefaultTenantID), failingRef, permanentDatabaseError, mailReceived)

	deletedFailures, err := deleteConnection(t.Context(), beginTx(t, pool), sdk.DefaultTenantID)

	if err != nil || deletedFailures != 0 {
		t.Errorf("deleteConnection() = %d, %v, want the failed mail of the files kept", deletedFailures, err)
	}
}

func TestReadConnectionReportsAReadThatFails(t *testing.T) {
	t.Parallel()

	_, found, err := readConnection(t.Context(), endedTx(t), sdk.DefaultTenantID)

	if found || err == nil || !strings.HasPrefix(err.Error(), "email: read the connection: ") {
		t.Errorf("readConnection() on an ended transaction = %t, %v, want the read named", found, err)
	}
}

func TestTheStoredSecretIsEncryptedForItsWorkspace(t *testing.T) {
	t.Parallel()

	pool := newMigratedPool(t)
	acme := storeWorkspace(t, pool)
	p := &Plugin{fetcher: &mailFetcher{}}
	p.UseEncrypter(workspaceEncrypter{})
	encrypted, err := encryptClientSecret(t.Context(), p.encrypter, acme, clientSecret)
	if err != nil {
		t.Fatalf("encryptClientSecret() error = %v, want nil", err)
	}
	values := valuesAt("info@example.com")
	values.encryptedSecret = encrypted
	connect(t, pool, acme, values)
	conn := storedConnection(t, pool, acme)

	secret, err := decryptClientSecret(t.Context(), p.encrypter, conn)
	if err != nil || secret != clientSecret {
		t.Errorf("decryptClientSecret() = %q, %v, want the client secret", secret, err)
	}

	if bytes.Contains(conn.encryptedSecret, []byte(clientSecret)) {
		t.Errorf("the connection stores the client secret as %q, want it encrypted", conn.encryptedSecret)
	}
	conn.tenantID = sdk.DefaultTenantID
	secret, err = decryptClientSecret(sdk.WithTenant(t.Context(), acme), p.encrypter, conn)
	if !errors.Is(err, sdk.ErrCannotDecrypt) || secret != "" {
		t.Errorf("decryptClientSecret() in another workspace = %q, %v, want %v", secret, err, sdk.ErrCannotDecrypt)
	}
}

func TestTheClientSecretNeedsAnEncryptionKeyAndNoErrorNamesIt(t *testing.T) {
	t.Parallel()

	conn := connection{encryptedSecret: []byte(clientSecret)}
	_, encryptErr := encryptClientSecret(t.Context(), keylessEncrypter{}, sdk.DefaultTenantID, clientSecret)
	_, decryptErr := decryptClientSecret(t.Context(), keylessEncrypter{}, conn)

	for prefix, err := range map[string]error{
		"email: encrypt the client secret: ": encryptErr,
		"email: decrypt the client secret: ": decryptErr,
	} {
		if !errors.Is(err, sdk.ErrNoEncryptionKey) || !strings.HasPrefix(err.Error(), prefix) ||
			strings.Contains(err.Error(), clientSecret) {
			t.Errorf("the error without a key = %v, want %q naming the missing key and no secret", err, prefix)
		}
	}
}
