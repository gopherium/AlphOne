// SPDX-License-Identifier: Elastic-2.0

package email

import (
	"context"
	"log/slog"
	"runtime/debug"
	"sync"
	"sync/atomic"
	"time"
)

// poller claims the connections that are due and runs each one, several at once, until it is stopped.
type poller struct {
	// claim leases the most overdue connection, a first import only when takesFirstImports, if one is due.
	claim func(ctx context.Context, takesFirstImports bool) (connection, bool, error)
	// run does what is due for a claimed connection and gives its lease back.
	run func(ctx context.Context, conn connection)
	// logger takes the claims that fail or come late and the runs that panic.
	logger *slog.Logger
	// pace sets the number of workers and the waits between their claims.
	pace pollSettings
	// isLate reports that the last claim came late.
	isLate atomic.Bool
	// cancel ends the workers and their runs, nil before Start.
	cancel context.CancelFunc
	// done is closed once every worker ended.
	done chan struct{}
}

// Start launches the workers, one of several taking no first import.
func (p *poller) Start() {
	ctx, cancel := context.WithCancel(context.Background())
	p.cancel = cancel
	p.done = make(chan struct{})
	var workers sync.WaitGroup
	for i := range p.pace.workers {
		takesFirstImports := i > 0 || p.pace.workers == 1
		workers.Go(func() { p.work(ctx, takesFirstImports) })
	}
	go func() {
		defer close(p.done)
		workers.Wait()
	}()
}

// Stop ends the workers and waits for their runs, answering the error of ctx when ctx ends first.
func (p *poller) Stop(ctx context.Context) error {
	if p.cancel == nil {
		return nil
	}
	p.cancel()
	select {
	case <-p.done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// work runs one due connection after another until ctx ends.
func (p *poller) work(ctx context.Context, takesFirstImports bool) {
	for ctx.Err() == nil {
		wait := p.runNext(ctx, takesFirstImports)
		select {
		case <-ctx.Done():
		case <-time.After(wait):
		}
	}
}

// runNext runs the most overdue connection, if one is due, and returns the wait before the next claim.
func (p *poller) runNext(ctx context.Context, takesFirstImports bool) time.Duration {
	conn, isDue, err := p.claim(ctx, takesFirstImports)
	switch {
	case err != nil:
		if ctx.Err() == nil {
			p.logger.ErrorContext(ctx, "email: could not claim a mailbox", "error", err)
		}
		return p.pace.interval
	case !isDue:
		return p.pace.claimInterval
	}
	p.logDelay(ctx, conn)
	p.runClaimed(ctx, conn)
	return 0
}

// runClaimed runs conn, a panic logged by its ids and the lease then left to run out.
func (p *poller) runClaimed(ctx context.Context, conn connection) {
	defer func() {
		if recover() != nil {
			p.logger.ErrorContext(ctx, "email: the code that reads a mailbox panicked",
				"workspace", conn.tenantID, "mailbox", conn.mailboxID, "stack", string(debug.Stack()))
		}
	}()
	p.run(ctx, conn)
}

// logDelay logs a conn claimed more than one interval after it was due, once until a claim comes in time again.
func (p *poller) logDelay(ctx context.Context, conn connection) {
	isLate := conn.readAt.Sub(conn.nextPollAt) > p.pace.interval
	if wasLate := p.isLate.Swap(isLate); isLate && !wasLate {
		p.logger.InfoContext(ctx, "email: a mailbox is read later than planned",
			"workspace", conn.tenantID, "mailbox", conn.mailboxID, "due_at", conn.nextPollAt)
	}
}
