// SPDX-License-Identifier: Elastic-2.0

package email

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/google/uuid"

	"github.com/gopherium/alphone/sdk"
)

// errClaim is the failure of a claim that cannot reach the database.
var errClaim = errors.New("no database answers")

const (
	// claimFailureLine is the message logged for a claim that failed.
	claimFailureLine = "email: could not claim a mailbox"
	// lateReadLine is the message logged once mailboxes are read later than planned.
	lateReadLine = "email: a mailbox is read later than planned"
	// readPanicLine is the message logged for a run that panicked.
	readPanicLine = "email: the code that reads a mailbox panicked"
)

// fakeClaims answers the claims of a poller, recording when each one came and what it asked for.
type fakeClaims struct {
	// answer returns what the claim n finds, the first one numbered 1.
	answer func(n int) (connection, bool, error)
	// startedAt is when the poller started.
	startedAt time.Time
	// mu guards every field below.
	mu sync.Mutex
	// times are how long after the start each claim came, in order.
	times []time.Duration
	// takesFirstImports are whether each claim asked for a first import too, in order.
	takesFirstImports []bool
}

// claim records the call and returns its answer.
func (c *fakeClaims) claim(_ context.Context, takesFirstImports bool) (connection, bool, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.times = append(c.times, time.Since(c.startedAt))
	c.takesFirstImports = append(c.takesFirstImports, takesFirstImports)
	return c.answer(len(c.times))
}

// startTestPoller starts a poller with workers workers over claims and run, returning it beside its log.
func startTestPoller(workers int, claims *fakeClaims, run func(context.Context, connection)) (*poller, *bytes.Buffer) {
	logger, written := bufferLogger()
	claims.startedAt = time.Now()
	p := &poller{claim: claims.claim, run: run, logger: logger, pace: pollSettings{
		interval: defaultPollInterval, claimInterval: defaultPollClaimInterval, workers: workers,
	}}
	p.Start()
	return p, written
}

// stopWithin stops p, failing the test unless every worker ends without an error after want.
func stopWithin(t *testing.T, p *poller, want time.Duration) {
	t.Helper()
	stoppedAt := time.Now()
	if err := p.Stop(t.Context()); err != nil {
		t.Errorf("Stop() error = %v, want nil", err)
	}
	if took := time.Since(stoppedAt); took != want {
		t.Errorf("Stop() took %v, want %v", took, want)
	}
}

// nothingDue answers a claim that finds no work.
func nothingDue(int) (connection, bool, error) {
	return connection{}, false, nil
}

// newPoller returns a poller over the runs of the test's fetcher, paced by its settings.
func (pt *pollTest) newPoller() *poller {
	return &poller{
		claim: pt.fetcher.claim, run: pt.fetcher.poll, logger: pt.ingester.logger, pace: pt.fetcher.cfg.poll,
	}
}

func TestThePollerStopsWithoutAStart(t *testing.T) {
	t.Parallel()

	if err := (&poller{}).Stop(t.Context()); err != nil {
		t.Errorf("Stop() before Start error = %v, want nil", err)
	}
}

func TestAFreeWorkerTakesTheNextMailboxAtOnce(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		claims := &fakeClaims{answer: func(n int) (connection, bool, error) { return connection{}, n <= 3, nil }}
		p, written := startTestPoller(1, claims, func(context.Context, connection) { time.Sleep(time.Second) })

		time.Sleep(10 * time.Second)
		stopWithin(t, p, 0)

		if want := []time.Duration{0, time.Second, 2 * time.Second, 3 * time.Second, 8 * time.Second}; !slices.Equal(
			claims.times, want) {
			t.Errorf("the claims came after %v, want %v", claims.times, want)
		}
		if written.Len() != 0 {
			t.Errorf("the poller logged %s, want nothing", written)
		}
	})
}

func TestThePollerWaitsTheIntervalAfterAFailedClaim(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		claims := &fakeClaims{answer: func(n int) (connection, bool, error) {
			if n == 1 {
				return connection{}, false, errClaim
			}
			return connection{}, false, nil
		}}
		p, written := startTestPoller(1, claims, nil)

		time.Sleep(67 * time.Second)
		stopWithin(t, p, 0)

		if want := []time.Duration{0, time.Minute, 65 * time.Second}; !slices.Equal(claims.times, want) {
			t.Errorf("the claims came after %v, want %v", claims.times, want)
		}
		lines := loggedLines(t, written)
		if len(lines) != 1 || lines[0]["msg"] != claimFailureLine || lines[0]["level"] != "ERROR" ||
			lines[0]["error"] != errClaim.Error() {
			t.Errorf("the poller logged %v, want the one failed claim", lines)
		}
	})
}

func TestOneOfTwoWorkersTakesNoFirstImport(t *testing.T) {
	t.Parallel()

	for workers, want := range map[int][]bool{1: {true}, 2: {false, true}, 3: {false, true, true}} {
		t.Run(fmt.Sprintf("%d workers", workers), func(t *testing.T) {
			t.Parallel()
			synctest.Test(t, func(t *testing.T) {
				claims := &fakeClaims{answer: nothingDue}
				p, _ := startTestPoller(workers, claims, nil)

				synctest.Wait()
				stopWithin(t, p, 0)

				slices.SortFunc(claims.takesFirstImports, func(a, _ bool) int {
					if a {
						return 1
					}
					return -1
				})
				if !slices.Equal(claims.takesFirstImports, want) {
					t.Errorf("the workers took first imports %v, want %v", claims.takesFirstImports, want)
				}
			})
		})
	}
}

func TestThePollerSaysWhenAClaimComesLate(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		readAt := time.Date(2026, time.December, 30, 17, 20, 0, 0, time.UTC)
		delays := []time.Duration{time.Minute, 61 * time.Second, time.Hour, -time.Hour, 2 * time.Minute}
		ids := mapEach(delays, func(time.Duration) uuid.UUID { return uuid.Must(uuid.NewV7()) })
		tenant := uuid.Must(uuid.NewV7())
		claims := &fakeClaims{answer: func(n int) (connection, bool, error) {
			if n > len(delays) {
				return connection{}, false, nil
			}
			return connection{
				tenantID: tenant, mailboxID: ids[n-1], readAt: readAt, nextPollAt: readAt.Add(-delays[n-1]),
			}, true, nil
		}}
		p, written := startTestPoller(1, claims, func(context.Context, connection) {})

		synctest.Wait()
		stopWithin(t, p, 0)

		lines := loggedLines(t, written)
		if len(lines) != 2 {
			t.Fatalf("the poller logged %v, want a line each time the claims begin to come late", lines)
		}
		for i, late := range []int{1, 4} {
			line := lines[i]
			if line["msg"] != lateReadLine || line["level"] != "INFO" || line["workspace"] != tenant.String() ||
				line["mailbox"] != ids[late].String() || line["due_at"] != readAt.Add(-delays[late]).Format(time.RFC3339) {
				t.Errorf("line %d = %v, want the ids of the claim %d and when it was due", i+1, line, late+1)
			}
		}
	})
}

func TestThePollerGoesOnAfterARunThatPanics(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		conn := connection{tenantID: uuid.Must(uuid.NewV7()), mailboxID: uuid.Must(uuid.NewV7())}
		claims := &fakeClaims{answer: func(n int) (connection, bool, error) { return conn, n <= 2, nil }}
		runs := 0
		p, written := startTestPoller(1, claims, func(context.Context, connection) {
			if runs++; runs == 1 {
				panic("no place for the mail of maria.perez@example.com")
			}
		})

		synctest.Wait()
		stopWithin(t, p, 0)

		if runs != 2 {
			t.Errorf("the poller ran %d times, want the second run after the first one panicked", runs)
		}
		lines := loggedLines(t, written)
		if len(lines) != 1 || lines[0]["msg"] != readPanicLine || lines[0]["level"] != "ERROR" ||
			lines[0]["workspace"] != conn.tenantID.String() || lines[0]["mailbox"] != conn.mailboxID.String() ||
			!strings.Contains(fmt.Sprint(lines[0]["stack"]), "TestThePollerGoesOnAfterARunThatPanics") {
			t.Errorf("the poller logged %v, want one error with the ids and the stack", lines)
		}
		if strings.Contains(written.String(), "maria.perez") {
			t.Errorf("the log holds the panic value:\n%s", written)
		}
	})
}

func TestStopWaitsForARunToEnd(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		claims := &fakeClaims{answer: func(int) (connection, bool, error) { return connection{}, true, nil }}
		p, _ := startTestPoller(2, claims, func(ctx context.Context, _ connection) {
			<-ctx.Done()
			time.Sleep(3 * time.Second)
		})
		synctest.Wait()

		stopWithin(t, p, 3*time.Second)

		if len(claims.times) != 2 {
			t.Errorf("the poller claimed %d times, want no claim after the stop", len(claims.times))
		}
	})
}

func TestStopAnswersTheErrorOfItsContextWhenARunOverrunsIt(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		claims := &fakeClaims{answer: func(int) (connection, bool, error) { return connection{}, true, nil }}
		p, _ := startTestPoller(1, claims, func(ctx context.Context, _ connection) {
			<-ctx.Done()
			time.Sleep(time.Minute)
		})
		synctest.Wait()
		ctx, cancel := context.WithTimeout(t.Context(), time.Second)
		defer cancel()

		err := p.Stop(ctx)

		if !errors.Is(err, context.DeadlineExceeded) {
			t.Errorf("Stop() while a run overruns it error = %v, want %v", err, context.DeadlineExceeded)
		}
		<-p.done
	})
}

func TestAClaimCutByAStopIsNotLogged(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		logger, written := bufferLogger()
		p := &poller{logger: logger, pace: pollSettings{workers: 1}}
		p.claim = func(ctx context.Context, _ bool) (connection, bool, error) {
			<-ctx.Done()
			return connection{}, false, ctx.Err()
		}
		p.Start()
		synctest.Wait()

		stopWithin(t, p, 0)

		if written.Len() != 0 {
			t.Errorf("the poller logged %s, want nothing for a claim the stop cut", written)
		}
	})
}

func TestStopCancelsARunInTheMiddleAndSettlesItAsDueNow(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.setLastPage("", pt.orders(2)...)
	inDownload := make(chan struct{})
	pt.provider.beforeFetch = func(ctx context.Context, _ string) error {
		close(inDownload)
		<-ctx.Done()
		return context.Cause(ctx)
	}
	p := pt.newPoller()
	p.Start()
	awaitSignal(t, inDownload, "a run that began a download")

	err := p.Stop(t.Context())

	if err != nil {
		t.Errorf("Stop() error = %v, want nil", err)
	}
	conn := storedConnection(t, pt.pool, sdk.DefaultTenantID)
	wantFault(t, conn, "", 0)
	wantWait(t, conn, 0, 0)
	if conn.leaseToken != uuid.Nil || conn.syncCursor != "" {
		t.Errorf("the connection = %+v, want its lease given back and its place kept", conn)
	}
	pt.wantFetched("order-1")
	pt.wantFailedRefs()
	if pt.logged.Len() != 0 {
		t.Errorf("a stop logged %s, want nothing", pt.logged)
	}
}

func TestAClaimUnderAStopStillAnswersTheMailboxItLeased(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	ctx, stop := context.WithCancel(t.Context())
	stop()

	conn, isDue, err := pt.fetcher.claim(ctx, true)

	if err != nil || !isDue || conn.mailboxID != pt.box.id {
		t.Errorf("claim() after the stop = %+v, %t, %v, want the mailbox, so that its run gives the lease back", conn,
			isDue, err)
	}
}

func TestAClaimEndsWhenTheDatabaseDoesNotAnswer(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t, func(cfg *settings) { cfg.times.cleanupTimeout = 50 * time.Millisecond })
	tx, err := pt.pool.Begin(t.Context())
	if err != nil {
		t.Fatalf("beginning a transaction: %v", err)
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(t.Context())) }()
	if _, err := tx.Exec(t.Context(), "LOCK TABLE plugin_email.mailbox_connections"); err != nil {
		t.Fatalf("locking the connections: %v", err)
	}

	_, isDue, err := pt.fetcher.claim(t.Context(), true)

	if isDue || !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("claim() of a locked table = %t, %v, want the end of its time", isDue, err)
	}
}

func TestARunThatPanicsOutsideOfAMailLeavesItsLeaseToRunOut(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.provider.beforeList = func(string) error { panic("no place for the mail of maria.perez@example.com") }
	p := pt.newPoller()

	wait := p.runNext(t.Context(), true)

	conn := storedConnection(t, pt.pool, sdk.DefaultTenantID)
	if wait != 0 || conn.leaseToken == uuid.Nil {
		t.Errorf("the next claim comes after %v and the connection = %+v, want one at once and the lease kept", wait, conn)
	}
	if messages := pt.logMessages(); !slices.Equal(messages, []string{readPanicLine}) {
		t.Errorf("the poller logged %q, want the panic alone", messages)
	}
}
