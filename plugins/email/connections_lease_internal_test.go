// SPDX-License-Identifier: Elastic-2.0

package email

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/gopherium/alphone/sdk"
)

// claimLease is how long a claim of the connection tests takes a mailbox for.
const claimLease = 6 * time.Minute

// claimPauseMax is the longest pause of a mailbox in the connection tests.
const claimPauseMax = 24 * time.Hour

// connectWorkspace stores a workspace named address and connected there, due at next, its first import done.
func connectWorkspace(t *testing.T, pool *pgxpool.Pool, address string, next time.Time) uuid.UUID {
	t.Helper()
	tenant := uuid.Must(uuid.NewV7())
	_, err := pool.Exec(t.Context(), "INSERT INTO core.tenants (id, name) VALUES ($1, $2)", tenant, address)
	if err != nil {
		t.Fatalf("storing the workspace %s: %v", address, err)
	}
	connect(t, pool, tenant, valuesAt(address))
	setColumns(t, pool, tenant, "next_poll_at = $2, last_polled_at = $3", next, mailReceived)
	return tenant
}

// claim returns the mailbox a claim takes on db, first imports included, an empty connection when none is due.
func claim(t *testing.T, db rowQuerier) connection {
	t.Helper()
	conn, found, err := claimConnection(t.Context(), db, claimLease, claimPauseMax, true)
	if err != nil || found == (conn.tenantID == uuid.Nil) {
		t.Fatalf("claimConnection() = %+v, %t, %v, want a mailbox or none and no error", conn, found, err)
	}
	return conn
}

// claimAll claims one mailbox after the other on db until none is due and returns their ids.
func claimAll(ctx context.Context, db rowQuerier) ([]uuid.UUID, error) {
	var ids []uuid.UUID
	for {
		conn, found, err := claimConnection(ctx, db, claimLease, claimPauseMax, true)
		if err != nil || !found {
			return ids, err
		}
		ids = append(ids, conn.mailboxID)
	}
}

// claimedConnection returns the connection of the default workspace at info@example.com, claimed on a migrated pool.
func claimedConnection(t *testing.T) (*pgxpool.Pool, connection) {
	t.Helper()
	pool := newMigratedPool(t)
	connect(t, pool, sdk.DefaultTenantID, valuesAt("info@example.com"))
	return pool, claim(t, pool)
}

// connectionRow returns every column of the connection of the workspace tenant as JSON.
func connectionRow(t *testing.T, db rowReader, tenant uuid.UUID) string {
	t.Helper()
	var row string
	if err := db.QueryRow(t.Context(),
		"SELECT to_jsonb(c)::text FROM plugin_email.mailbox_connections c WHERE tenant_id = $1", tenant,
	).Scan(&row); err != nil {
		t.Fatalf("reading the connection: %v", err)
	}
	return row
}

func TestClaimTakesTheMostOverdueMailbox(t *testing.T) {
	t.Parallel()

	pool := newMigratedPool(t)
	now := databaseTime(t, pool)
	second := connectWorkspace(t, pool, "second@example.com", now.Add(-time.Minute))
	first := connectWorkspace(t, pool, "first@example.com", now.Add(-time.Hour))
	connectWorkspace(t, pool, "later@example.com", now.Add(time.Hour))

	claimed := claim(t, pool)

	if claimed.tenantID != first || claimed.leaseToken == uuid.Nil || !isRecent(t, pool, claimed.readAt, now) {
		t.Fatalf("claimConnection() = %+v, want the mailbox of %v under a lease from now", claimed, first)
	}
	stored := storedConnection(t, pool, first)
	stored.readAt = claimed.readAt
	if !reflect.DeepEqual(claimed, stored) {
		t.Errorf("claimConnection() = %+v, want the row as stored, %+v", claimed, stored)
	}
	if rows := countRows(t, pool, "SELECT count(*) FROM plugin_email.mailbox_connections WHERE leased_until = $1",
		claimed.readAt.Add(claimLease)); rows != 1 {
		t.Errorf("%d mailboxes are leased until %v, want the claimed one", rows, claimed.readAt.Add(claimLease))
	}
	if next := claim(t, pool); next.tenantID != second {
		t.Errorf("the next claimConnection() took %v, want %v", next.tenantID, second)
	}
	if last := claim(t, pool); last.tenantID != uuid.Nil {
		t.Errorf("the last claimConnection() took %v, want none since the rest is not due", last.tenantID)
	}
}

func TestTwoClaimsAtOnceNeverTakeOneMailbox(t *testing.T) {
	t.Parallel()

	const mailboxes = 60
	pool, address := newUnmigratedPool(t)
	if err := migrate(t.Context(), pool); err != nil {
		t.Fatalf("migrate() error = %v, want nil", err)
	}
	overdue := databaseTime(t, pool).Add(-time.Hour)
	for i := range mailboxes {
		connectWorkspace(t, pool, fmt.Sprintf("mailbox%d@example.com", i), overdue)
	}
	sessions := []*pgx.Conn{sessionTo(t, address), sessionTo(t, address)}
	start, claims := make(chan struct{}), make(chan []uuid.UUID, len(sessions))
	failures := make(chan error, len(sessions))
	for _, session := range sessions {
		go func() {
			<-start
			ids, err := claimAll(t.Context(), session)
			claims <- ids
			failures <- err
		}()
	}

	close(start)

	first, second := <-claims, <-claims
	if err := errors.Join(<-failures, <-failures); err != nil {
		t.Fatalf("claimConnection() error = %v, want nil", err)
	}
	ids := map[uuid.UUID]bool{}
	for _, id := range slices.Concat(first, second) {
		ids[id] = true
	}
	if len(first)+len(second) != mailboxes || len(ids) != mailboxes {
		t.Errorf("the sessions made %d and %d claims of %d mailboxes, want each of the %d claimed once", len(first),
			len(second), len(ids), mailboxes)
	}
}

func TestAClaimPassesOverTheMailboxAnotherClaimIsTaking(t *testing.T) {
	t.Parallel()

	pool := newMigratedPool(t)
	now := databaseTime(t, pool)
	first := connectWorkspace(t, pool, "first@example.com", now.Add(-time.Hour))
	second := connectWorkspace(t, pool, "second@example.com", now.Add(-time.Minute))
	openTx, otherTx := beginTx(t, pool), beginTx(t, pool)
	if claimed := claim(t, openTx); claimed.tenantID != first {
		t.Fatalf("claimConnection() took %v, want %v", claimed.tenantID, first)
	}
	if _, err := otherTx.Exec(t.Context(), heldLockTimeout); err != nil {
		t.Fatalf("bounding the lock wait of the second claim: %v", err)
	}

	claimed := claim(t, otherTx)

	if claimed.tenantID != second {
		t.Errorf("claimConnection() beside an open claim took %v, want %v without a wait", claimed.tenantID, second)
	}
}

func TestAClaimThatStartedEarlierLeavesTheMailboxOfALaterOne(t *testing.T) {
	t.Parallel()

	pool := newMigratedPool(t)
	leasedTenant := connectWorkspace(t, pool, "leased@example.com", databaseTime(t, pool).Add(-time.Hour))
	pausedTenant := connectWorkspace(t, pool, "paused@example.com", databaseTime(t, pool).Add(-time.Minute))
	earlierTx := beginTx(t, pool)
	startTime := databaseTime(t, earlierTx)
	if claimed := claim(t, pool); claimed.tenantID != leasedTenant || !claimed.readAt.After(startTime) {
		t.Fatalf("claimConnection() = %+v, want the mailbox of %v after %v", claimed, leasedTenant, startTime)
	}
	if err := settle(t.Context(), pool, claim(t, pool), settlement{wait: claimPauseMax}); err != nil {
		t.Fatalf("settle() of the mailbox of %v error = %v, want nil", pausedTenant, err)
	}

	claimed := claim(t, earlierTx)

	if claimed.tenantID != uuid.Nil {
		t.Errorf("claimConnection() took the mailbox of %v, want neither the leased nor the paused one", claimed.tenantID)
	}
}

func TestClaimLeavesALeasedMailboxAloneUntilItsLeaseEnds(t *testing.T) {
	t.Parallel()

	pool, claimed := claimedConnection(t)

	if again := claim(t, pool); again.tenantID != uuid.Nil {
		t.Fatalf("claimConnection() took a leased mailbox: %+v", again)
	}
	setColumns(t, pool, sdk.DefaultTenantID, "leased_until = now()")

	again := claim(t, pool)

	if again.mailboxID != claimed.mailboxID || again.leaseToken == claimed.leaseToken {
		t.Errorf("claimConnection() after the lease ended = %+v, want the mailbox under a new lease", again)
	}
}

func TestClaimTakesAMailboxWhoseTimesStandTooFarAhead(t *testing.T) {
	t.Parallel()

	for name, test := range map[string]struct {
		assignments string
		ahead       time.Duration
		want        bool
	}{
		"due a lease past the longest pause": {
			"next_poll_at = now() + $2::interval", claimPauseMax + claimLease - time.Minute, false,
		},
		"due more than a lease past the longest pause": {
			"next_poll_at = now() + $2::interval", claimPauseMax + claimLease + time.Minute, true,
		},
		"leased for two leases":           {"leased_until = now() + $2::interval", 2*claimLease - time.Minute, false},
		"leased for more than two leases": {"leased_until = now() + $2::interval", 2*claimLease + time.Minute, true},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			pool := newMigratedPool(t)
			connect(t, pool, sdk.DefaultTenantID, valuesAt("info@example.com"))
			setColumns(t, pool, sdk.DefaultTenantID, test.assignments, test.ahead)

			if isTaken := claim(t, pool).tenantID != uuid.Nil; isTaken != test.want {
				t.Errorf("claimConnection() took the mailbox %t, want %t", isTaken, test.want)
			}
		})
	}
}

func TestAClaimWithoutFirstImportsLeavesThemAlone(t *testing.T) {
	t.Parallel()

	pool := newMigratedPool(t)
	connect(t, pool, sdk.DefaultTenantID, valuesAt("info@example.com"))
	setColumns(t, pool, sdk.DefaultTenantID, "next_poll_at = now() - interval '1 hour'")

	if conn, found, err := claimConnection(t.Context(), pool, time.Minute, time.Hour, false); err != nil || found {
		t.Fatalf("claimConnection() without first imports = %+v, %t, %v, want none", conn, found, err)
	}
	importedTenant := connectWorkspace(t, pool, "sales@example.com", databaseTime(t, pool))
	conn, found, err := claimConnection(t.Context(), pool, time.Minute, time.Hour, false)
	if err != nil || !found || conn.tenantID != importedTenant {
		t.Errorf("claimConnection() without first imports = %+v, %t, %v, want the mailbox of %v", conn, found, err,
			importedTenant)
	}
	if claimed := claim(t, pool); claimed.tenantID != sdk.DefaultTenantID {
		t.Errorf("claimConnection() took %v, want the first import", claimed.tenantID)
	}
}

func TestClaimReportsAClaimThatFails(t *testing.T) {
	t.Parallel()

	_, found, err := claimConnection(t.Context(), endedTx(t), claimLease, claimPauseMax, true)

	if found || err == nil || !strings.HasPrefix(err.Error(), "email: claim a mailbox: ") {
		t.Errorf("claimConnection() on an ended transaction = %t, %v, want the claim named", found, err)
	}
}

func TestSavePageMovesTheCursorAndCountsTheMails(t *testing.T) {
	t.Parallel()

	pool := newMigratedPool(t)
	connect(t, pool, sdk.DefaultTenantID, valuesAt("info@example.com"))
	setColumns(t, pool, sdk.DefaultTenantID, `listed_mails = 100, matched_mails = 3, skipped_refs = '{microsoft:a}',
		restarted_rounds = 1, last_progress_at = $2`, mailReceived)
	claimed := claim(t, pool)

	saved, err := savePage(t.Context(), pool, claimed,
		listedPage{cursor: "the second page", listedMails: 100, matchedMails: 4})

	want := claimed
	want.syncCursor, want.listedMails, want.matchedMails = "the second page", 200, 7
	want.lastProgressAt = saved.lastProgressAt
	if err != nil || !reflect.DeepEqual(saved, want) {
		t.Errorf("savePage() = %+v, %v, want %+v", saved, err, want)
	}
	if !isRecent(t, pool, saved.lastProgressAt, claimed.readAt) {
		t.Errorf("savePage() made progress at %v, want now", saved.lastProgressAt)
	}
	if rows := countRows(t, pool, "SELECT count(*) FROM plugin_email.mailbox_connections WHERE skipped_refs = $1",
		[]string{}); rows != 1 {
		t.Error("the page keeps its skipped references once saved, want none")
	}
}

func TestSavePageOfTheLastPageFinishesTheRoundAtTheTimeOfTheClaim(t *testing.T) {
	t.Parallel()

	pool := newMigratedPool(t)
	connect(t, pool, sdk.DefaultTenantID, valuesAt("info@example.com"))
	setColumns(t, pool, sdk.DefaultTenantID, "restarted_rounds = 2")
	claimed := claim(t, pool)

	saved, err := savePage(t.Context(), pool, claimed, listedPage{cursor: "the next round", endsRound: true})

	if err != nil || !saved.lastPolledAt.Equal(claimed.readAt) || saved.restartedRounds != 0 {
		t.Errorf("savePage() of the last page = %+v, %v, want a round finished at %v", saved, err, claimed.readAt)
	}
	stored := storedConnection(t, pool, sdk.DefaultTenantID)
	stored.readAt = claimed.readAt
	if !reflect.DeepEqual(saved, stored) {
		t.Errorf("savePage() = %+v, want the row as stored, %+v", saved, stored)
	}
}

func TestSavePageFinishesARoundOfManyRunsAtTheTimeOfItsFirstClaim(t *testing.T) {
	t.Parallel()

	pool := newMigratedPool(t)
	connect(t, pool, sdk.DefaultTenantID, valuesAt("info@example.com"))
	claimAndSave := func(page listedPage) connection {
		t.Helper()
		setColumns(t, pool, sdk.DefaultTenantID, "leased_until = NULL")
		conn := claim(t, pool)
		if _, err := savePage(t.Context(), pool, conn, page); err != nil {
			t.Fatalf("savePage() of %+v error = %v, want nil", page, err)
		}
		return conn
	}

	firstClaim := claimAndSave(listedPage{cursor: "the second page"})
	claimAndSave(listedPage{cursor: "the last page"})
	claimAndSave(listedPage{cursor: "the next round", endsRound: true})

	if conn := storedConnection(t, pool, sdk.DefaultTenantID); !conn.lastPolledAt.Equal(firstClaim.readAt) {
		t.Errorf("the round of three runs started at %v, want %v", conn.lastPolledAt, firstClaim.readAt)
	}
	nextClaim := claimAndSave(listedPage{cursor: "the round after", endsRound: true})
	if conn := storedConnection(t, pool, sdk.DefaultTenantID); !conn.lastPolledAt.Equal(nextClaim.readAt) {
		t.Errorf("the next round started at %v, want %v", conn.lastPolledAt, nextClaim.readAt)
	}
}

func TestRestartRoundStartsTheListingAnewAndMovesTheBackfillTime(t *testing.T) {
	t.Parallel()

	for name, test := range map[string]struct {
		polledAt *time.Time
		want     time.Time
	}{
		"before the first import is done": {nil, mailReceived},
		"after a finished round":          {new(mailReceived.Add(time.Hour)), mailReceived.Add(time.Hour)},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			pool := newMigratedPool(t)
			connect(t, pool, sdk.DefaultTenantID, valuesAt("info@example.com"))
			setColumns(t, pool, sdk.DefaultTenantID, `sync_cursor = 'the third page', skipped_refs = '{microsoft:a}',
				restarted_rounds = 1, listed_mails = 200, matched_mails = 7, backfill_before = $2, last_polled_at = $3,
				round_started_at = now()`, mailReceived, test.polledAt)
			conn := claim(t, pool)

			restartedConnection, err := restartRound(t.Context(), pool, conn)

			want := conn
			want.syncCursor, want.listedMails, want.matchedMails, want.restartedRounds = "", 0, 0, 2
			want.backfillBefore = test.want
			if err != nil || !reflect.DeepEqual(restartedConnection, want) {
				t.Errorf("restartRound() = %+v, %v, want %+v", restartedConnection, err, want)
			}
			if rows := countRows(t, pool, `SELECT count(*) FROM plugin_email.mailbox_connections
				WHERE skipped_refs = $1 AND round_started_at IS NULL`, []string{}); rows != 1 {
				t.Error("the new round keeps the start or the skipped references of the old one, want neither")
			}
		})
	}
}

func TestSaveGapStoresTheTimeWhoseMailNobodyListed(t *testing.T) {
	t.Parallel()

	pool, claimed := claimedConnection(t)

	err := saveGap(t.Context(), pool, claimed, mailReceived, mailReceived.Add(time.Hour))

	conn := storedConnection(t, pool, sdk.DefaultTenantID)
	if err != nil || conn.gapStart != mailReceived || conn.gapEnd != mailReceived.Add(time.Hour) {
		t.Errorf("saveGap() = %v and the connection = %+v, want the gap stored", err, conn)
	}
}

func TestSettleGivesTheLeaseBackAndSetsTheNextPoll(t *testing.T) {
	t.Parallel()

	for name, test := range map[string]settlement{
		"a good round":           {wait: time.Minute},
		"a run cut by its time":  {madeProgress: true},
		"a run that ended early": {wait: 4 * time.Minute, lastError: lastErrorUnavailable, failedPolls: 3},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			pool := newMigratedPool(t)
			connect(t, pool, sdk.DefaultTenantID, valuesAt("info@example.com"))
			setColumns(t, pool, sdk.DefaultTenantID,
				"last_error = 'throttled', failed_polls = 2, last_progress_at = $2", mailReceived)
			claimed := claim(t, pool)
			start := databaseTime(t, pool)

			err := settle(t.Context(), pool, claimed, test)

			settled := storedConnection(t, pool, sdk.DefaultTenantID)
			want := claimed
			want.leaseToken, want.lastError, want.failedPolls = uuid.Nil, test.lastError, test.failedPolls
			want.nextPollAt, want.lastProgressAt, want.readAt = settled.nextPollAt, settled.lastProgressAt, settled.readAt
			if err != nil || !reflect.DeepEqual(settled, want) {
				t.Errorf("settle() = %v and the connection = %+v, want %+v", err, settled, want)
			}
			if !isRecent(t, pool, settled.nextPollAt.Add(-test.wait), start) {
				t.Errorf("the mailbox is read next at %v, want %v from now", settled.nextPollAt, test.wait)
			}
			if madeProgress := !settled.lastProgressAt.Equal(mailReceived); madeProgress != test.madeProgress {
				t.Errorf("the last progress stands at %v, want it moved %t", settled.lastProgressAt, test.madeProgress)
			}
			if rows := countRows(t, pool, `SELECT count(*) FROM plugin_email.mailbox_connections
				WHERE tenant_id = $1 AND leased_until IS NULL`, sdk.DefaultTenantID); rows != 1 {
				t.Error("the mailbox keeps its lease, want it given back")
			}
		})
	}
}

func TestSettleStoresEachWordForWhatWentWrong(t *testing.T) {
	t.Parallel()

	pool := newMigratedPool(t)
	connect(t, pool, sdk.DefaultTenantID, valuesAt("info@example.com"))
	for lastError, want := range map[string]string{
		lastErrorThrottled:          "throttled",
		lastErrorUnavailable:        "unavailable",
		lastErrorStorage:            "storage_error",
		lastErrorCursorExpired:      "cursor_expired",
		lastErrorUnexpectedLink:     "unexpected_link",
		lastErrorInvalidCredentials: "invalid_credentials",
		lastErrorAccessDenied:       "access_denied",
		lastErrorMailboxNotFound:    "mailbox_not_found",
		lastErrorSecretUnreadable:   "secret_unreadable",
		lastErrorStalled:            "stalled",
	} {
		err := settle(t.Context(), pool, claim(t, pool), settlement{lastError: lastError, failedPolls: 1})

		if conn := storedConnection(t, pool, sdk.DefaultTenantID); err != nil || conn.lastError != want {
			t.Errorf("settle() = %v and the connection names %q, want %q", err, conn.lastError, want)
		}
	}
}

func TestReadKnownRefsFindsTheStoredTheFailedAndTheSkippedMail(t *testing.T) {
	t.Parallel()

	pool, claimed := claimedConnection(t)
	acme := storeWorkspace(t, pool)
	box, acmeBox := mailbox{id: claimed.mailboxID}, storeMailbox(t, pool, acme)
	tx := beginTx(t, pool)
	mail := storeMail(t, tx, sdk.DefaultTenantID, mailRow(box, storeEmptyThread(t, tx, sdk.DefaultTenantID, box)))
	if err := addProviderRef(t.Context(), tx, sdk.DefaultTenantID,
		providerRef{mailboxID: box.id, ref: "microsoft:stored", messageID: mail}); err != nil {
		t.Fatalf("addProviderRef() error = %v, want nil", err)
	}
	storeFailures(t, tx, sdk.DefaultTenantID, box,
		failedMailAt("microsoft:failed", providerError, mailReceived, mailReceived))
	storeFailures(t, tx, acme, acmeBox, failedMailAt("microsoft:new", providerError, mailReceived, mailReceived))
	setColumns(t, tx, sdk.DefaultTenantID, "skipped_refs = '{microsoft:skipped,microsoft:other}'")

	known, err := readKnownRefs(t.Context(), tx, claimed,
		[]string{"microsoft:stored", "microsoft:failed", "microsoft:skipped", "microsoft:new"})

	want := map[string]bool{"microsoft:stored": true, "microsoft:failed": true, "microsoft:skipped": true}
	if err != nil || !maps.Equal(known, want) {
		t.Errorf("readKnownRefs() = %v, %v, want %v", known, err, want)
	}
	if none, err := readKnownRefs(t.Context(), tx, claimed, nil); err != nil || len(none) != 0 {
		t.Errorf("readKnownRefs() of no reference = %v, %v, want none", none, err)
	}
}

func TestReadKnownRefsReportsAReadThatFails(t *testing.T) {
	t.Parallel()

	_, err := readKnownRefs(t.Context(), endedTx(t), connection{}, []string{"microsoft:a"})

	if err == nil || !strings.HasPrefix(err.Error(), "email: read the known mail of a page: ") {
		t.Errorf("readKnownRefs() on an ended transaction error = %v, want the read named", err)
	}
}

// leasedWriter runs the writes of a worker on a pool or inside a transaction.
type leasedWriter interface {
	statementRunner
	rowQuerier
}

// leasedWrite is one write a worker makes under a lease.
type leasedWrite struct {
	// action is what the write does, in the text of its errors.
	action string
	// run makes the write on db.
	run func(ctx context.Context, db leasedWriter) error
}

// leasedWrites returns every write a worker makes under the lease of conn.
func leasedWrites(conn connection) []leasedWrite {
	in := Incoming{MailboxID: conn.mailboxID, ProviderRef: "microsoft:a", ReceivedAt: mailReceived}
	return []leasedWrite{
		{"save the page", func(ctx context.Context, db leasedWriter) error {
			_, err := savePage(ctx, db, conn, listedPage{cursor: "the next page", listedMails: 1, endsRound: true})
			return err
		}},
		{"start the round over", func(ctx context.Context, db leasedWriter) error {
			_, err := restartRound(ctx, db, conn)
			return err
		}},
		{"save the gap", func(ctx context.Context, db leasedWriter) error {
			return saveGap(ctx, db, conn, mailReceived, mailReceived)
		}},
		{"settle the mailbox", func(ctx context.Context, db leasedWriter) error {
			return settle(ctx, db, conn, settlement{wait: time.Minute, madeProgress: true})
		}},
		{"start a try of a mail", func(ctx context.Context, db leasedWriter) error {
			return startAttempt(ctx, db, conn, in, time.Minute)
		}},
		{"store the next try of a mail", func(ctx context.Context, db leasedWriter) error {
			return failAttempt(ctx, db, conn, in.ProviderRef, providerError, time.Minute)
		}},
		{"set the mail aside", func(ctx context.Context, db leasedWriter) error {
			return setMailAside(ctx, db, conn, in.ProviderRef, permanentDatabaseError)
		}},
		{"undo a try of a mail", func(ctx context.Context, db leasedWriter) error {
			return undoAttempt(ctx, db, conn, in.ProviderRef, failedMail{})
		}},
		{"undo a try of a mail", func(ctx context.Context, db leasedWriter) error {
			return undoAttempt(ctx, db, conn, in.ProviderRef, failedMail{reason: providerError, attempts: 1})
		}},
		{"skip a mail", func(ctx context.Context, db leasedWriter) error {
			return skipMail(ctx, db, conn, in.ProviderRef)
		}},
	}
}

// wantLeaseLost fails the test unless every write under the lease of conn says that the lease is lost.
func wantLeaseLost(t *testing.T, db leasedWriter, conn connection) {
	t.Helper()
	for i, write := range leasedWrites(conn) {
		if err := write.run(t.Context(), db); !errors.Is(err, errLeaseLost) {
			t.Errorf("write %d, to %s, under a lost lease error = %v, want %v", i, write.action, err, errLeaseLost)
		}
	}
}

func TestALostLeaseSavesNoPageStartsNoMailAndSettlesNothing(t *testing.T) {
	t.Parallel()

	pool, connectionWithLostLease := claimedConnection(t)
	setColumns(t, pool, sdk.DefaultTenantID, "leased_until = now()")
	reclaimedConnection := claim(t, pool)
	box := mailbox{id: reclaimedConnection.mailboxID}
	mail := failedMailAt("microsoft:a", providerError, mailReceived, mailReceived)
	storeFailures(t, pool, sdk.DefaultTenantID, box, mail)
	before := connectionRow(t, pool, sdk.DefaultTenantID)

	wantLeaseLost(t, pool, connectionWithLostLease)

	if after := connectionRow(t, pool, sdk.DefaultTenantID); after != before {
		t.Errorf("the connection = %s, want it left as the new worker has it, %s", after, before)
	}
	if failure := heldFailure(t, pool, box, "microsoft:a"); failure != mail.failure {
		t.Errorf("the failure = %+v, want it left as it was, %+v", failure, mail.failure)
	}
}

func TestADisconnectTakesTheLeaseAway(t *testing.T) {
	t.Parallel()

	pool, claimed := claimedConnection(t)
	tx := beginTx(t, pool)
	if _, err := deleteConnection(t.Context(), tx, sdk.DefaultTenantID); err != nil {
		t.Fatalf("deleteConnection() error = %v, want nil", err)
	}

	wantLeaseLost(t, tx, claimed)
}

func TestLeasedWritesReportAnEndedTransaction(t *testing.T) {
	t.Parallel()

	tx := endedTx(t)

	for i, write := range leasedWrites(connection{}) {
		err := write.run(t.Context(), tx)

		if !errors.Is(err, pgx.ErrTxClosed) || !strings.HasPrefix(err.Error(), "email: "+write.action+": ") {
			t.Errorf("write %d, to %s, on an ended transaction error = %v, want it named", i, write.action, err)
		}
	}
}
