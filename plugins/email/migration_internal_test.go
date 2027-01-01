// SPDX-License-Identifier: Elastic-2.0

package email

import (
	"net/http"
	"reflect"
	"slices"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
	"github.com/pressly/goose/v3/database"

	"github.com/gopherium/alphone/sdk"
)

// mailboxTables lists the tables the first migration creates.
var mailboxTables = []string{"plugin_email.mailboxes", "plugin_email.workspace_usage"}

// versionBeforeDeletes is the migration an install from before the email deletes stands on.
const versionBeforeDeletes = 5

// versionBeforeConnections is the migration an install from before the mailbox connections stands on.
const versionBeforeConnections = 6

// emailProvider returns a goose provider over the plugin's migrations and its own version table.
func emailProvider(t *testing.T, pool *pgxpool.Pool) *goose.Provider {
	t.Helper()
	db := stdlib.OpenDBFromPool(pool)
	t.Cleanup(func() { _ = db.Close() })
	store, err := database.NewStore(database.DialectPostgres, "plugin_email.goose_db_version")
	if err != nil {
		t.Fatalf("building the version store: %v", err)
	}
	provider, err := goose.NewProvider("", db, migrationSource, goose.WithStore(store))
	if err != nil {
		t.Fatalf("building the provider: %v", err)
	}
	return provider
}

// newestMigration returns the version of the newest migration file the plugin embeds.
func newestMigration(t *testing.T, pool *pgxpool.Pool) int64 {
	t.Helper()
	sources := emailProvider(t, pool).ListSources()
	if len(sources) == 0 {
		t.Fatal("the plugin embeds no migration, want its files listed")
	}
	return sources[len(sources)-1].Version
}

// emailTables counts the tables of the plugin_email schema, its version table left out.
func emailTables(t *testing.T, pool *pgxpool.Pool) int {
	t.Helper()
	var tables int
	if err := pool.QueryRow(t.Context(),
		"SELECT count(*) FROM pg_tables WHERE schemaname = 'plugin_email' AND tablename <> 'goose_db_version'",
	).Scan(&tables); err != nil {
		t.Fatalf("counting the plugin_email tables: %v", err)
	}
	return tables
}

func TestMigrateCreatesTheMailboxTables(t *testing.T) {
	t.Parallel()

	pool := newMigratedPool(t)

	for _, table := range mailboxTables {
		if !tableExists(t, pool, table) {
			t.Errorf("migrate() left out %s, want it created", table)
		}
	}
}

func TestMigrateCountsItsMigrationsInThePluginsOwnVersionTable(t *testing.T) {
	t.Parallel()

	pool := newMigratedPool(t)

	var newest int64
	if err := pool.QueryRow(t.Context(),
		"SELECT max(version_id) FROM plugin_email.goose_db_version").Scan(&newest); err != nil {
		t.Fatalf("reading plugin_email.goose_db_version: %v", err)
	}
	if want := newestMigration(t, pool); newest != want {
		t.Errorf("plugin_email.goose_db_version holds version %d, want the newest file's %d", newest, want)
	}
}

func TestMigrateAgainChangesNothing(t *testing.T) {
	t.Parallel()

	pool := newMigratedPool(t)
	migrated := emailTables(t, pool)

	if err := migrate(t.Context(), pool); err != nil {
		t.Fatalf("migrate() a second time error = %v, want nil", err)
	}
	if tables := emailTables(t, pool); tables != migrated {
		t.Errorf("plugin_email holds %d tables after a second migrate, want %d", tables, migrated)
	}
}

func TestTheMigrationsRollBackToNoTableAndUpAgain(t *testing.T) {
	t.Parallel()

	pool := newMigratedPool(t)
	migrated := emailTables(t, pool)
	provider := emailProvider(t, pool)

	if _, err := provider.DownTo(t.Context(), 0); err != nil {
		t.Fatalf("rolling every migration back: %v", err)
	}
	if tables := emailTables(t, pool); tables != 0 {
		t.Errorf("plugin_email holds %d tables after the rollback, want none", tables)
	}
	if _, err := provider.Up(t.Context()); err != nil {
		t.Fatalf("applying the migrations again: %v", err)
	}
	if tables := emailTables(t, pool); tables != migrated {
		t.Errorf("plugin_email holds %d tables after applying again, want %d", tables, migrated)
	}
}

func TestTheDeleteMigrationRollsBackAfterAFileDeleteAndLeavesTheFilesKeptWithNoFile(t *testing.T) {
	t.Parallel()

	it := newIngestTest(t)
	it.ingest(it.incoming(invoiceMail("%PDF-1.4 march"), "file:invoice"))
	id := it.mailTitled("Invoice")
	file := it.attachmentIDs(id)[0]
	if _, err := it.freeFiles(filesDelete{message: id, attachment: &file, original: true}); err != nil {
		t.Fatalf("deleteFiles() error = %v, want nil", err)
	}
	mail, files := storedRow(t, it.pool, id), it.attachmentsOf(id)
	provider := emailProvider(t, it.pool)

	if _, err := provider.DownTo(t.Context(), versionBeforeDeletes); err != nil {
		t.Fatalf("DownTo(%d) after a file delete error = %v, want nil", versionBeforeDeletes, err)
	}

	mail.rawState, files[0].state = fileOverLimit, fileOverLimit
	if got := storedRow(t, it.pool, id); !reflect.DeepEqual(got, mail) {
		t.Errorf("the mail after the rollback = %+v, want %+v with its original kept with no file", got, mail)
	}
	if got := it.attachmentsOf(id); !reflect.DeepEqual(got, files) {
		t.Errorf("the files after the rollback = %+v, want %+v with the deleted one kept with no file", got, files)
	}
	_, attachmentErr := readAttachmentDownload(t.Context(), it.pool, sdk.DefaultTenantID, file)
	_, originalErr := readOriginalDownload(t.Context(), it.pool, sdk.DefaultTenantID, id)
	for name, err := range map[string]error{"attachment": attachmentErr, "original": originalErr} {
		if status := failureStatus(err); status != http.StatusNotFound {
			t.Errorf("a download of the %s after the rollback answers %d, want %d", name, status, http.StatusNotFound)
		}
	}
	_, err := it.pool.Exec(t.Context(), "UPDATE plugin_email.attachments SET state = 'deleted' WHERE id = $1", file)
	if code := pgCode(err); code != checkViolation {
		t.Errorf("an attachment turned deleted after the rollback error = %v, want the old check to reject it", err)
	}
	if _, err := provider.Up(t.Context()); err != nil {
		t.Errorf("Up() after the rollback error = %v, want nil", err)
	}
}

func TestTheConnectionsMigrationRollsBack(t *testing.T) {
	t.Parallel()

	pool, box := failingMailbox(t)
	for _, reason := range slices.Concat(storageReasons, attemptReasons) {
		record(t, pool, box, "microsoft:"+reason, reason, mailReceived)
	}
	if _, err := pool.Exec(t.Context(), `INSERT INTO plugin_email.mailbox_connections (mailbox_id, tenant_id, provider,
		address, provider_config, backfill_before, next_poll_at, last_progress_at)
		VALUES ($1, $2, 'microsoft', 'info@example.com', '{}', now(), now(), now())`,
		box.id, sdk.DefaultTenantID); err != nil {
		t.Fatalf("storing a connection: %v", err)
	}
	provider := emailProvider(t, pool)

	if _, err := provider.DownTo(t.Context(), versionBeforeConnections); err != nil {
		t.Fatalf("DownTo(%d) with a connection and failed mail error = %v, want nil", versionBeforeConnections, err)
	}

	if tableExists(t, pool, "plugin_email.mailbox_connections") {
		t.Error("plugin_email.mailbox_connections stands after the rollback, want it dropped")
	}
	rows, _ := pool.Query(t.Context(), "SELECT reason FROM plugin_email.failed_mail ORDER BY reason")
	reasons, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil || !slices.Equal(reasons, slices.Sorted(slices.Values(storageReasons))) {
		t.Errorf("the failed mail after the rollback holds the reasons %q, %v, want %q alone", reasons, err, storageReasons)
	}
	_, err = pool.Exec(t.Context(), "UPDATE plugin_email.failed_mail SET reason = 'interrupted'")
	if code := pgCode(err); code != checkViolation {
		t.Errorf("a failed mail turned interrupted after the rollback error = %v, want the old check to reject it", err)
	}
	if _, err := provider.Up(t.Context()); err != nil || !tableExists(t, pool, "plugin_email.mailbox_connections") {
		t.Errorf("Up() after the rollback error = %v, want nil and plugin_email.mailbox_connections created again", err)
	}
}

func TestMustSubPanicsOnAFolderItCannotOpen(t *testing.T) {
	t.Parallel()

	defer func() {
		if recover() == nil {
			t.Fatal("mustSub(migrations, \"..\") did not panic, want a panic")
		}
	}()

	mustSub(migrations, "..")
}
