// SPDX-License-Identifier: Elastic-2.0

package email

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"gocloud.dev/blob/memblob"

	"github.com/gopherium/alphone/internal/postgres"
	"github.com/gopherium/alphone/internal/storage"
	"github.com/gopherium/alphone/plugins/email/microsoft/microsofttest"
	"github.com/gopherium/alphone/sdk"
)

// signalClaims has the poller of plugin send on the returned channel after each claim it made.
func signalClaims(plugin *Plugin) <-chan struct{} {
	claims, claim := make(chan struct{}), plugin.poller.claim
	plugin.poller.claim = func(ctx context.Context, takesFirstImports bool) (connection, bool, error) {
		conn, isDue, err := claim(ctx, takesFirstImports)
		select {
		case claims <- struct{}{}:
		case <-ctx.Done():
		}
		return conn, isDue, err
	}
	return claims
}

// awaitSignal returns once signals answers, failing the test for want after a while.
func awaitSignal(t *testing.T, signals <-chan struct{}, want string) {
	t.Helper()
	select {
	case <-signals:
	case <-time.After(rivalBudget):
		t.Fatalf("waited %v, want %s", rivalBudget, want)
	}
}

func TestStartReadsAConnectedMailboxUntilStop(t *testing.T) {
	t.Parallel()

	ct := newConnectTest(t)
	ct.plugin.UseFileStore(storage.NewFileStore(memblob.OpenBucket(nil), "email", fileCap))
	const maria = "maria.perez@example.com"
	ct.plugin.ingester.matcher = &fakeMatcher{log: &callLog{}, known: map[uuid.UUID]map[string]uuid.UUID{
		sdk.DefaultTenantID: {maria: storeContact(t, ct.pool, sdk.DefaultTenantID, maria)},
	}}
	ct.plugin.UseSettingStore(postgres.NewSettingStore(ct.pool, nil).ForPlugin("email"))
	storedSignals := make(chan struct{}, 1)
	ct.plugin.ingester.publisher = &steppingPublisher{
		log: &callLog{}, hook: func(context.Context, map[string]any) { storedSignals <- struct{}{} },
	}
	if answer := ct.apply(ct.line("info@example.com")); answer.err != nil {
		t.Fatalf("email:connect-microsoft error = %v, want nil", answer.err)
	}
	ct.microsoft.Deliver("info@example.com", microsofttest.Mail{
		From: maria, To: []string{"info@example.com"}, Subject: "Order 1", Text: "Please send one lamp.",
		ReceivedAt: time.Now().Add(time.Minute),
	})

	if err := ct.plugin.Start(t.Context()); err != nil {
		t.Fatalf("Start() error = %v, want nil", err)
	}

	awaitSignal(t, storedSignals, "the event of the new mail")
	if err := ct.plugin.Stop(t.Context()); err != nil {
		t.Errorf("Stop() error = %v, want nil", err)
	}
	if conn := storedConnection(t, ct.pool, sdk.DefaultTenantID); conn.leaseToken != uuid.Nil || conn.lastError != "" {
		t.Errorf("the connection = %+v, want no lease and no error after the stop", conn)
	}
}

func TestThePollerIsSilentWithNoMailboxAndNoEncryptionKey(t *testing.T) {
	t.Parallel()

	logger, written := bufferLogger()
	ct := newCommandTest(t, func(deps *sdk.Deps) { deps.Logger = logger })
	ct.plugin.UseEncrypter(keylessEncrypter{})
	claims := signalClaims(ct.plugin)

	if err := ct.plugin.Start(t.Context()); err != nil {
		t.Fatalf("Start() error = %v, want nil", err)
	}

	for range defaultPollWorkers {
		awaitSignal(t, claims, "a claim of each worker")
	}
	if err := ct.plugin.Stop(t.Context()); err != nil {
		t.Errorf("Stop() error = %v, want nil", err)
	}
	if written.Len() != 0 {
		t.Errorf("the plugin logged %s, want nothing", written)
	}
}

func TestStopWaitsForNoDatabaseConnectionOfARunThatOverruns(t *testing.T) {
	t.Parallel()

	ct := newCommandTest(t)
	inRun, release := make(chan struct{}), make(chan struct{})
	t.Cleanup(func() { close(release) })
	ct.plugin.poller = &poller{
		claim: func(context.Context, bool) (connection, bool, error) { return connection{}, true, nil },
		run: func(context.Context, connection) {
			_ = ct.plugin.pool.AcquireFunc(context.Background(), func(*pgxpool.Conn) error {
				inRun <- struct{}{}
				<-release
				return nil
			})
		},
		pace: pollSettings{workers: 1},
	}
	if err := ct.plugin.Start(t.Context()); err != nil {
		t.Fatalf("Start() error = %v, want nil", err)
	}
	awaitSignal(t, inRun, "a run that uses the database")
	ctx, cancel := context.WithTimeout(t.Context(), 100*time.Millisecond)
	defer cancel()
	stopped := make(chan struct{})

	go func() {
		defer close(stopped)
		_ = ct.plugin.Stop(ctx)
	}()

	awaitSignal(t, stopped, "Stop() back while the run still uses the database")
}

func TestStopEndsTheSweepAndThePollerAtOnce(t *testing.T) {
	t.Parallel()

	sweeper, pool, store, _ := testSweeper(t, 100)
	leaveFile(t, pool, store, sdk.DefaultTenantID, "deleting")
	inSweep, sweepCut := make(chan struct{}), make(chan struct{})
	inRun, runCut := make(chan struct{}), make(chan struct{})
	sweeper.pace.interval = 10 * time.Millisecond
	sweeper.store = deletingStore{FileStore: store, before: func(ctx context.Context, _ uuid.UUID) error {
		close(inSweep)
		<-ctx.Done()
		close(sweepCut)
		<-runCut
		return ctx.Err()
	}}
	claims := &fakeClaims{answer: func(int) (connection, bool, error) { return connection{}, true, nil }}
	plugin := &Plugin{pool: pool, sweeper: sweeper, poller: &poller{
		claim: claims.claim, pace: pollSettings{workers: 1}, run: func(ctx context.Context, _ connection) {
			close(inRun)
			<-ctx.Done()
			close(runCut)
			<-sweepCut
		},
	}}
	if err := plugin.Start(t.Context()); err != nil {
		t.Fatalf("Start() error = %v, want nil", err)
	}
	awaitSignal(t, inSweep, "a sweep in its delete")
	awaitSignal(t, inRun, "a run of the poller")
	ctx, cancel := context.WithTimeout(t.Context(), rivalBudget)
	defer cancel()

	err := plugin.Stop(ctx)

	if err != nil {
		t.Errorf("Stop() error = %v, want the sweep and the poller told to end at once", err)
	}
	if err := pool.Ping(t.Context()); err == nil {
		t.Error("the pool answers after Stop(), want it closed")
	}
}
