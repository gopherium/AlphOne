// SPDX-License-Identifier: Elastic-2.0

package postgres_test

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/gopherium/alphone/internal/postgres"
	"github.com/gopherium/alphone/internal/task"
	"github.com/gopherium/alphone/internal/testdb"
)

// listingRowCompare is the left side of the keyset compare every task listing must hold inside an Index Cond.
const listingRowCompare = "ROW(CASE WHEN (status = 'open'::text) THEN ((- priority))::integer ELSE 0 END, " +
	"due_on, CASE WHEN (status = 'open'::text) THEN COALESCE(due_time, '24:00:00'::time without time zone) " +
	"ELSE '24:00:00'::time without time zone END, id) > ROW("

// sentQuery is one statement a pool sent with its arguments.
type sentQuery struct {
	sql  string
	args []any
}

// queryCapture records every statement a pool sends.
type queryCapture struct {
	mu   sync.Mutex
	sent []sentQuery
}

// TraceQueryStart records the statement and its arguments.
func (c *queryCapture) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.sent = append(c.sent, sentQuery{sql: data.SQL, args: data.Args})
	return ctx
}

// TraceQueryEnd records nothing at the end of a statement.
func (*queryCapture) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

// last returns the statement the pool sent most recently.
func (c *queryCapture) last() sentQuery {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.sent[len(c.sent)-1]
}

// planNode is one node of a JSON query plan.
type planNode struct {
	NodeType  string     `json:"Node Type"`
	IndexName string     `json:"Index Name"`
	IndexCond string     `json:"Index Cond"`
	Plans     []planNode `json:"Plans"`
}

// nodes returns the node and every node below it.
func (n planNode) nodes() []planNode {
	all := []planNode{n}
	for _, child := range n.Plans {
		all = append(all, child.nodes()...)
	}
	return all
}

// newTracedPool returns a pool over a fresh migrated test database that reports every statement to tracer.
func newTracedPool(t *testing.T, tracer pgx.QueryTracer) *pgxpool.Pool {
	t.Helper()
	if testing.Short() {
		t.Skip("skipping database test in short mode")
	}
	config, err := pgxpool.ParseConfig(testdb.New(t, testdb.Migrator()))
	if err != nil {
		t.Fatalf("parsing the pool config: %v", err)
	}
	config.ConnConfig.Tracer = tracer
	pool, err := pgxpool.NewWithConfig(t.Context(), config)
	if err != nil {
		t.Fatalf("connecting pool: %v", err)
	}
	t.Cleanup(pool.Close)
	return pool
}

// planReader reads the JSON plan of a sent statement inside a transaction.
type planReader func(ctx context.Context, tx pgx.Tx, query sentQuery) ([]byte, error)

// readCustomPlan reads the plan Postgres picks for the query with its own arguments.
func readCustomPlan(ctx context.Context, tx pgx.Tx, query sentQuery) ([]byte, error) {
	var planJSON []byte
	err := tx.QueryRow(ctx, "EXPLAIN (FORMAT JSON)\n"+query.sql, query.args...).Scan(&planJSON)
	return planJSON, err
}

// readGenericPlan reads the plan Postgres caches for the query under any arguments.
func readGenericPlan(ctx context.Context, tx pgx.Tx, query sentQuery) ([]byte, error) {
	if _, err := tx.Exec(ctx, "SET LOCAL plan_cache_mode = force_generic_plan"); err != nil {
		return nil, err
	}
	if _, err := tx.Prepare(ctx, "task_listing", query.sql); err != nil {
		return nil, err
	}
	defer func() { _ = tx.Conn().Deallocate(ctx, "task_listing") }()
	nullArguments := strings.Join(slices.Repeat([]string{"NULL"}, len(query.args)), ", ")
	var planJSON []byte
	err := tx.QueryRow(ctx, "EXPLAIN (FORMAT JSON) EXECUTE task_listing("+nullArguments+")").Scan(&planJSON)
	return planJSON, err
}

// planOf returns the plan Postgres picks for the sent statement with sequential and bitmap scans turned off.
func planOf(t *testing.T, pool *pgxpool.Pool, query sentQuery) planNode {
	t.Helper()
	return indexScanPlan(t, pool, query, readCustomPlan)
}

// genericPlanOf returns the plan Postgres caches for the sent statement with sequential and bitmap scans turned off.
func genericPlanOf(t *testing.T, pool *pgxpool.Pool, query sentQuery) planNode {
	t.Helper()
	return indexScanPlan(t, pool, query, readGenericPlan)
}

// indexScanPlan returns the plan readPlan reads for the sent statement with sequential and bitmap scans turned off.
func indexScanPlan(t *testing.T, pool *pgxpool.Pool, query sentQuery, readPlan planReader) planNode {
	t.Helper()
	tx, err := pool.Begin(t.Context())
	if err != nil {
		t.Fatalf("starting the explain transaction: %v", err)
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(t.Context())) }()
	for _, setting := range []string{"SET LOCAL enable_seqscan = off", "SET LOCAL enable_bitmapscan = off"} {
		if _, err := tx.Exec(t.Context(), setting); err != nil {
			t.Fatalf("%s: %v", setting, err)
		}
	}
	planJSON, err := readPlan(t.Context(), tx, query)
	if err != nil {
		t.Fatalf("explaining the listing: %v", err)
	}
	var plans []struct {
		Plan planNode `json:"Plan"`
	}
	if err := json.Unmarshal(planJSON, &plans); err != nil || len(plans) != 1 {
		t.Fatalf("reading the plan %s: %v", planJSON, err)
	}
	return plans[0].Plan
}

// wantIndexOrder fails the test when the plan sorts or holds the keyset compare anywhere but the Index Cond of index.
func wantIndexOrder(t *testing.T, plan planNode, index string) {
	t.Helper()
	var compared []string
	for _, node := range plan.nodes() {
		if strings.Contains(node.NodeType, "Sort") {
			t.Errorf("plan holds a %s node, want the index order", node.NodeType)
		}
		if strings.Contains(node.IndexCond, listingRowCompare) {
			compared = append(compared, node.IndexName)
		}
	}
	if !slices.Equal(compared, []string{index}) {
		t.Errorf("indexes holding the keyset compare %q = %v, want [%s], plan %+v", listingRowCompare, compared, index, plan)
	}
}

// listing reads one task listing and names the index its plan walks.
type listing struct {
	read  func(status string, page task.Page) error
	index string
}

func TestOpenAndDoneTaskListingsSkipTheSortInEveryPlan(t *testing.T) {
	t.Parallel()

	capture := &queryCapture{}
	pool := newTracedPool(t, capture)
	store := postgres.NewTaskStore(pool)
	linkedContact := mustContact(t, "Maria Perez")
	if err := postgres.NewContactStore(pool).Create(t.Context(), linkedContact); err != nil {
		t.Fatalf("storing the contact: %v", err)
	}
	assignee := uuid.Must(uuid.NewV7())
	storedTasks := storeAll(t, store, assignee, []task.Input{
		{Title: "Call her at nine", DueOn: taskDay, ContactID: linkedContact.ID, Priority: 1, DueTime: clockAt(t, "09:00")},
		{Title: "Send her the quote", DueOn: taskDay, ContactID: linkedContact.ID},
	})
	completed(t, pool, storedTasks[1].ID)
	storedTasks[1].Status = task.StatusDone
	listings := map[string]listing{
		"day": {
			read: func(status string, page task.Page) error {
				_, err := store.ListForDay(t.Context(), assignee, taskDay, status, page)
				return err
			},
			index: "tasks_assignee_status_day_rank_time_idx",
		},
		"backlog": {
			read: func(status string, page task.Page) error {
				_, err := store.ListDueBefore(t.Context(), assignee, taskDay.AddDate(0, 0, 1), status, page)
				return err
			},
			index: "tasks_assignee_status_rank_time_idx",
		},
		"contact": {
			read: func(status string, page task.Page) error {
				_, err := store.ListForContact(t.Context(), linkedContact.ID, status, page)
				return err
			},
			index: "tasks_contact_status_rank_time_idx",
		},
	}
	pages := map[string]task.Page{
		"open first page": {Limit: 51},
		"open mid walk":   task.PageAfter(storedTasks[0], 51),
		"done first page": {Limit: 51},
		"done mid walk":   task.PageAfter(storedTasks[1], 51),
	}

	for listName, taskListing := range listings {
		var query sentQuery
		for pageName, page := range pages {
			status, _, _ := strings.Cut(pageName, " ")
			if err := taskListing.read(status, page); err != nil {
				t.Fatalf("%s %s: listing error = %v, want nil", listName, pageName, err)
			}
			query = capture.last()
			t.Run(listName+" "+pageName, func(t *testing.T) {
				wantIndexOrder(t, planOf(t, pool, query), taskListing.index)
			})
		}
		t.Run(listName+" generic plan", func(t *testing.T) {
			wantIndexOrder(t, genericPlanOf(t, pool, query), taskListing.index)
		})
	}
}
