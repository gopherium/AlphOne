// SPDX-License-Identifier: Elastic-2.0

package email

import (
	"context"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/gopherium/alphone/plugins/email/provider"
	"github.com/gopherium/alphone/sdk"
)

// asSentCopy marks a mail as a copy from the sent mail.
func asSentCopy(message *provider.Message) {
	message.SentCopy = true
}

// eventSubjects returns the subject of every event so far in order.
func (pt *pollTest) eventSubjects() []string {
	return mapEach(pt.events(), func(event published) string { return event.data["subject"].(string) })
}

func TestARunStoresTheMailOfKnownContactsAndDownloadsNoOther(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.setPageBefore("the sent mail", "", pt.message("offer", strangerMail(), fromAddress("stranger@example.com")),
		pt.order(1, func(message *provider.Message) { message.ThreadID = "conversation" }),
		pt.message("own", infoMail(), fromAddress("sales@example.com")))
	pt.setLastPage("the sent mail", pt.message("reply", infoMail(), asSentCopy, func(message *provider.Message) {
		message.Addresses = []string{"info@example.com", "stranger@example.com", "Maria.Perez@Example.com"}
	}))
	conn := pt.claim()

	pt.fetcher.poll(t.Context(), conn)

	pt.wantFetched("order-1", "reply")
	pt.wantFailedRefs()
	order := storedRow(t, pt.pool, pt.mailTitled("Order 1"))
	if order.direction != inbound || order.providerThreadID != "microsoft:conversation" {
		t.Errorf("the order is %+v, want it inbound in its thread at the provider", order)
	}
	if reply := storedRow(t, pt.pool, pt.mailTitled("Your quote")); reply.direction != outbound {
		t.Errorf("the reply is %+v, want it outbound", reply)
	}
	if want := []string{"", "the sent mail"}; !slices.Equal(pt.provider.listCursors, want) {
		t.Errorf("the run listed at %q, want %q", pt.provider.listCursors, want)
	}
	storedConn := storedConnection(t, pt.pool, sdk.DefaultTenantID)
	if storedConn.syncCursor != "the next round" || !storedConn.lastPolledAt.Equal(conn.readAt) ||
		storedConn.lastError != "" || storedConn.leaseToken != uuid.Nil {
		t.Errorf("the connection = %+v, want its round finished at %v and its lease given back", storedConn, conn.readAt)
	}
	wantWait(t, storedConn, time.Minute, time.Minute)
}

func TestARunMatchesTheContactsOfItsOwnWorkspace(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	acme := storeWorkspace(t, pt.pool)
	pt.knowContacts(acme)
	pt.matcher.known[sdk.DefaultTenantID] = nil
	pt.connect(acme, "hello@example.com")
	setColumns(t, pt.pool, sdk.DefaultTenantID, "next_poll_at = now() + interval '1 hour'")
	pt.setLastPage("", pt.message("lamp", lampMail()))

	pt.fetcher.poll(t.Context(), claim(t, pt.pool))

	mails := countRows(t, pt.pool, "SELECT count(*) FROM plugin_email.messages WHERE tenant_id = $1", acme)
	if mails != 1 {
		t.Errorf("the workspace holds %d mails, want the one of its own contact", mails)
	}
	for _, call := range pt.log.all() {
		if call.tenant != acme {
			t.Errorf("the run called %s in the workspace %v, want %v", call.step, call.tenant, acme)
		}
	}
	if conn := storedConnection(t, pt.pool, acme); conn.lastPolledAt.IsZero() || conn.lastError != "" {
		t.Errorf("the connection = %+v, want its round finished", conn)
	}
}

func TestARunDownloadsAMailWhoseListingNamesNoReadableAddress(t *testing.T) {
	t.Parallel()

	for name, addresses := range map[string][]string{
		"no address":                    nil,
		"an empty address":              {"", "info@example.com"},
		"an address inside Exchange":    {"/O=EXCHANGELABS/OU=EXCHANGE ADMINISTRATIVE GROUP/CN=RECIPIENTS/CN=MARIA"},
		"two addresses in one":          {"stranger@example.com, other@example.com"},
		"an unreadable one with others": {"stranger@example.com", "not an address"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			pt := newPollTest(t)
			withAddresses := func(message *provider.Message) { message.Addresses = addresses }
			pt.setLastPage("", pt.message("lamp", lampMail(), withAddresses),
				pt.message("offer", strangerMail(), withAddresses))

			conn := pt.poll()

			pt.wantFetched("lamp", "offer")
			pt.wantFailedRefs()
			if mails := pt.mails(); mails != 1 {
				t.Errorf("the workspace holds %d mails, want the one of the known contact", mails)
			}
			if conn.listedMails != 2 || conn.matchedMails != 0 {
				t.Errorf("the run counts %d mails and %d of a contact, want 2 and none that the listing names",
					conn.listedMails, conn.matchedMails)
			}
		})
	}
}

func TestARunFoldsTwoSentCopiesThatDifferInTheirTransportHeaders(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.setLastPage("", pt.message("outbox", infoMail(receivedLine), asSentCopy),
		pt.message("sent", infoMail(), asSentCopy))

	pt.poll()

	pt.wantFetched("outbox", "sent")
	pt.wantFailedRefs()
	mail := pt.mailTitled("Your quote")
	if refs := countRows(t, pt.pool, "SELECT count(*) FROM plugin_email.provider_refs WHERE message_id = $1",
		mail); refs != 2 {
		t.Errorf("the mail keeps %d references, want the one of each copy", refs)
	}
	if direction := storedRow(t, pt.pool, mail).direction; direction != outbound {
		t.Errorf("the mail is %s, want it outbound", direction)
	}
}

func TestARunPassesOverMailOlderThanTheWindowOnEveryRound(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	windowStart := pt.connectedAt.Add(-defaultSyncWindow)
	pt.setLastPage("", pt.order(1, receivedAt(windowStart.Add(time.Hour))),
		pt.order(2, receivedAt(windowStart.Add(-time.Second))))
	pt.setLastPage("the next round", pt.order(3, receivedAt(windowStart.Add(-time.Hour))), pt.order(4))

	pt.poll()
	pt.poll()

	pt.wantFetched("order-1", "order-4")
	if mails := pt.mails(); mails != 2 {
		t.Errorf("the workspace holds %d mails, want the 2 of the window", mails)
	}
}

func TestARunCountsTheWindowFromTheConnectUntilTheFirstImportIsDone(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	connectedAt := pt.connectedAt.Add(-48 * time.Hour)
	setColumns(t, pt.pool, sdk.DefaultTenantID, "backfill_before = $2", connectedAt)
	windowStart := connectedAt.Add(-defaultSyncWindow)
	timeInWindow := windowStart.Add(time.Hour)
	pt.setPageBefore("the second page", "", pt.order(1, receivedAt(timeInWindow)),
		pt.order(2, receivedAt(windowStart.Add(-time.Hour))))
	pt.setLastPage("the second page", pt.order(3, receivedAt(timeInWindow)))
	pt.setLastPage("the next round", pt.order(4, receivedAt(timeInWindow)), pt.order(5))
	pt.provider.beforeList = func(cursor string) error {
		if cursor == "the second page" && len(pt.provider.listCursors) == 2 {
			return provider.ErrUnavailable
		}
		return nil
	}

	pt.poll()
	pt.poll()
	conn := pt.poll()

	pt.wantFetched("order-1", "order-3", "order-5")
	want := []time.Time{windowStart, windowStart, windowStart, conn.lastPolledAt.Add(-defaultSyncWindow)}
	if !slices.EqualFunc(pt.provider.listStarts, want, time.Time.Equal) {
		t.Errorf("the runs listed the mail since %v, want %v", pt.provider.listStarts, want)
	}
}

func TestARunSavesTheCursorOnlyAfterAWholePage(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.setPageBefore("the second page", "", pt.orders(2)...)
	pt.setLastPage("the second page", pt.order(3))
	var cursors []string
	recordCursor := func(call string) {
		cursors = append(cursors, call+" at "+storedConnection(t, pt.pool, sdk.DefaultTenantID).syncCursor)
	}
	pt.provider.beforeList = func(string) error { recordCursor("list"); return nil }
	pt.provider.beforeFetch = func(_ context.Context, id string) error { recordCursor(id); return nil }

	pt.poll()

	want := []string{
		"list at ", "order-1 at ", "order-2 at ", "list at the second page", "order-3 at the second page",
	}
	if !slices.Equal(cursors, want) {
		t.Errorf("the place stood at %q, want %q", cursors, want)
	}
}

func TestARunMarksMailFromBeforeTheConnectAsBackfill(t *testing.T) {
	t.Parallel()

	for name, test := range map[string]struct {
		after time.Duration
		want  bool
	}{
		"the second before the connect": {-time.Second, false},
		"the second of the connect":     {0, true},
		"the second after the connect":  {time.Second, true},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			pt := newPollTest(t)
			setColumns(t, pt.pool, sdk.DefaultTenantID, "backfill_before = $2",
				pt.connectedAt.Truncate(time.Second).Add(700*time.Millisecond))
			pt.setLastPage("", pt.message("lamp", lampMail(), receivedAt(pt.connectedAt.Add(test.after))))

			pt.poll()

			if events := pt.eventSubjects(); (len(events) == 1) != test.want || pt.mails() != 1 {
				t.Errorf("the run stored %d mails and raised the events %q, want 1 and an event %t", pt.mails(), events,
					test.want)
			}
		})
	}
}

func TestARunCountsTheMailItListedAndTheMailThatNamesAContact(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	windowStart := pt.connectedAt.Add(-defaultSyncWindow)
	pt.setPageBefore("the second page", "", pt.order(1),
		pt.message("offer", strangerMail(), fromAddress("stranger@example.com")),
		pt.order(2, receivedAt(windowStart.Add(-time.Hour))))
	pt.setLastPage("the second page", pt.order(3), pt.order(1), pt.order(3))
	pt.setPageBefore("the round after", "the next round", pt.order(4))

	conn := pt.poll()

	if conn.listedMails != 6 || conn.matchedMails != 5 {
		t.Errorf("the run counts %d mails and %d of a contact, want the 6 of both pages and 5",
			conn.listedMails, conn.matchedMails)
	}
	pt.wantFetched("order-1", "order-3")
	if line := pt.logLine("email: finished the first import of a mailbox"); line["listed"] != 6.0 ||
		line["matched"] != 5.0 || line["level"] != "INFO" {
		t.Errorf("the log says %v at the end of the first import, want both counts", line)
	}
	if conn := pt.poll(); conn.listedMails != 7 || conn.matchedMails != 6 {
		t.Errorf("the next round counts %d mails and %d of a contact, want one more of each", conn.listedMails,
			conn.matchedMails)
	}
	pt.logLine("email: finished the first import of a mailbox")
}

// restartLine is the message of the line a run logs when it starts a round over.
const restartLine = "email: started the round of a mailbox over"

func TestARunStartsOverAtOnceOnAnExpiredCursorAndWaitsOnTheSecondInARow(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	polledAt := pt.connectedAt.Add(2 * time.Hour)
	setColumns(t, pt.pool, sdk.DefaultTenantID, `sync_cursor = 'an old place', last_polled_at = $2, listed_mails = 40,
		matched_mails = 20, skipped_refs = '{microsoft:order-1}'`, polledAt)
	pt.setPageBefore("the second page", "", pt.order(1, receivedAt(polledAt.Add(-time.Hour))),
		pt.order(2, receivedAt(polledAt.Add(time.Hour))))
	pt.provider.beforeList = func(cursor string) error {
		if cursor == "" {
			return nil
		}
		return fmt.Errorf("microsoft: list the mail: %w", provider.ErrCursorExpired)
	}

	conn := pt.poll()

	if want := []string{"an old place", "", "the second page"}; !slices.Equal(pt.provider.listCursors, want) {
		t.Errorf("the run listed at %q, want %q", pt.provider.listCursors, want)
	}
	pt.wantFetched("order-1", "order-2")
	if events := pt.eventSubjects(); !slices.Equal(events, []string{"Order 2"}) || pt.mails() != 2 {
		t.Errorf("the run stored %d mails and raised the events %q, want 2 and that of the new mail", pt.mails(), events)
	}
	wantFault(t, conn, "cursor_expired", 1)
	wantWait(t, conn, time.Minute, 2*time.Minute)
	if conn.syncCursor != "" || conn.restartedRounds != 2 || conn.listedMails != 0 ||
		!conn.lastPolledAt.Equal(polledAt) {
		t.Errorf("the connection = %+v, want it at the start of a second new round", conn)
	}
	want := []string{restartLine, restartLine, countsLine, faultLine}
	if messages := pt.logMessages(); !slices.Equal(messages, want) {
		t.Errorf("the run logged %q, want %q", messages, want)
	}
	pt.provider.beforeList, pt.provider.listCursors = nil, nil
	pt.logged.Reset()
	pt.setLastPage("", pt.orders(3)...)
	nextConn := pt.poll()
	pt.wantFetched("order-1", "order-2", "order-3")
	wantFault(t, nextConn, "", 0)
	if cursors := pt.provider.listCursors; nextConn.restartedRounds != 0 || !slices.Equal(cursors, []string{""}) {
		t.Errorf("the next run listed at %q and left %+v, want one whole round", cursors, nextConn)
	}
}

func TestARunThatStartsOverOnceLogsTheCauseAndNoFault(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	setColumns(t, pt.pool, sdk.DefaultTenantID, "sync_cursor = 'an old place'")
	expiredErr := fmt.Errorf("microsoft: list the mail: %w", provider.ErrCursorExpired)
	pt.provider.beforeList = func(cursor string) error {
		if cursor == "" {
			return nil
		}
		return expiredErr
	}
	pt.setLastPage("", pt.order(1))

	conn := pt.poll()

	pt.wantFetched("order-1")
	wantFault(t, conn, "", 0)
	if conn.syncCursor != "the next round" || conn.restartedRounds != 0 || !conn.backfillBefore.Equal(pt.connectedAt) {
		t.Errorf("the connection = %+v, want a whole round and the time of the connect", conn)
	}
	if line := pt.logLine(restartLine); line["level"] != "INFO" || line["error"] != expiredErr.Error() ||
		line["mailbox"] != pt.box.id.String() {
		t.Errorf("the log says %v, want the ids and the cause", line)
	}
}

func TestMailReceivedDuringTheFirstImportStaysNewWhenTheNextRoundStartsOver(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	connectedAt := pt.connectedAt.Add(-10 * 24 * time.Hour)
	setColumns(t, pt.pool, sdk.DefaultTenantID,
		"sync_cursor = 'the last page', backfill_before = $2, round_started_at = $2", connectedAt)
	pt.setLastPage("the last page")
	pt.setLastPage("", pt.order(1, receivedAt(connectedAt.Add(-time.Hour))),
		pt.order(2, receivedAt(connectedAt.Add(time.Hour))))
	pt.provider.beforeList = func(cursor string) error {
		if cursor == "the next round" {
			return provider.ErrCursorExpired
		}
		return nil
	}

	pt.poll()
	pt.poll()

	if events := pt.eventSubjects(); !slices.Equal(events, []string{"Order 2"}) || pt.mails() != 2 {
		t.Errorf("the runs stored %d mails and raised the events %q, want 2 and that of the mail since the connect",
			pt.mails(), events)
	}
}

func TestARunDropsALinkThatKeepsFailing(t *testing.T) {
	t.Parallel()

	for name, test := range map[string]struct {
		columns    string
		err        error
		wantCursor string
		wantRounds int
		wantFailed int
	}{
		"a wait not at its longest": {
			"sync_cursor = 'an old place', failed_polls = 3", provider.ErrUnavailable, "an old place", 0, 4,
		},
		"a wait at its longest": {
			"sync_cursor = 'an old place', failed_polls = 4", provider.ErrUnavailable, "", 1, 5,
		},
		"another fault": {
			"sync_cursor = 'an old place', failed_polls = 4", provider.ErrAccessDenied, "an old place", 0, 5,
		},
		"no stored link": {"failed_polls = 4", provider.ErrUnavailable, "", 0, 5},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			pt := newPollTest(t)
			setColumns(t, pt.pool, sdk.DefaultTenantID, test.columns)
			pt.provider.beforeList = func(string) error { return test.err }

			conn := pt.poll()

			if conn.syncCursor != test.wantCursor || conn.restartedRounds != test.wantRounds ||
				conn.failedPolls != test.wantFailed || len(pt.provider.listCursors) != 1 {
				t.Errorf("the run listed %d times and left %+v, want one listing and %+v", len(pt.provider.listCursors), conn,
					test)
			}
			if logsRestart := slices.Contains(pt.logMessages(), restartLine); logsRestart != (test.wantRounds == 1) {
				t.Errorf("the log says that a round starts over: %t, want it for a dropped link alone", logsRestart)
			}
		})
	}
}

func TestARunKeepsALinkThatWorkedForAPage(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	setColumns(t, pt.pool, sdk.DefaultTenantID, "sync_cursor = 'an old place', failed_polls = 6")
	pt.setPageBefore("the second page", "an old place",
		pt.message("offer", strangerMail(), fromAddress("stranger@example.com")))
	pt.provider.beforeList = func(cursor string) error {
		if cursor == "the second page" {
			return provider.ErrUnavailable
		}
		return nil
	}

	conn := pt.poll()

	wantFault(t, conn, "unavailable", 7)
	if conn.syncCursor != "the second page" || conn.restartedRounds != 0 {
		t.Errorf("the connection = %+v, want it behind the page it read", conn)
	}
}

// gapLine is the message of the line a run logs when mail from before the sync window was not read.
const gapLine = "email: the mail a mailbox received before the sync window was not read"

func TestARunWritesTheGapAfterAStopLongerThanTheWindow(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	setColumns(t, pt.pool, sdk.DefaultTenantID, "last_polled_at = now() - interval '40 days'")
	before := storedConnection(t, pt.pool, sdk.DefaultTenantID)
	pt.provider.beforeList = func(string) error { return provider.ErrUnavailable }

	firstConn, secondConn := pt.poll(), pt.poll()

	windowStart, gapStart := databaseTime(t, pt.pool).Add(-defaultSyncWindow), before.lastPolledAt
	if !firstConn.gapStart.Equal(gapStart) || !secondConn.gapStart.Equal(gapStart) ||
		!secondConn.gapEnd.After(firstConn.gapEnd) || secondConn.gapEnd.After(windowStart) ||
		windowStart.Sub(firstConn.gapEnd) > time.Minute {
		t.Errorf("the gap went from %v to %v and then %v, want it from %v to the start of the window, %v",
			firstConn.gapStart, firstConn.gapEnd, secondConn.gapEnd, gapStart, windowStart)
	}
	if line := pt.logLine(gapLine); line["level"] != "WARN" || line["mailbox"] != pt.box.id.String() {
		t.Errorf("the log says %v, want a warning with the ids", line)
	}
	pt.provider.beforeList = nil
	pt.poll()
	lastConn := pt.poll()
	if !lastConn.gapStart.Equal(gapStart) || lastConn.gapEnd.Before(secondConn.gapEnd) ||
		!lastConn.lastPolledAt.After(gapStart) || lastConn.gapEnd.After(windowStart.Add(time.Minute)) {
		t.Errorf("the connection = %+v after two whole rounds, want its gap kept", lastConn)
	}
	pt.logLine(gapLine)
}

func TestARunWritesTheGapAfterALongStopWithinARound(t *testing.T) {
	t.Parallel()

	roundStart := mailReceived.Add(time.Hour)
	for name, test := range map[string]struct {
		polledAt  *time.Time
		wantStart time.Time
	}{
		"the first import": {nil, roundStart},
		"a later round":    {new(mailReceived), mailReceived},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			pt := newPollTest(t)
			setColumns(t, pt.pool, sdk.DefaultTenantID, `sync_cursor = 'the last page', backfill_before = $2,
				round_started_at = $2, last_polled_at = $3`, roundStart, test.polledAt)
			pt.setLastPage("the last page")

			pt.poll()
			conn := pt.claim()
			pt.fetcher.poll(t.Context(), conn)
			lastConn := pt.poll()

			wantEnd := conn.readAt.Add(-defaultSyncWindow)
			if !lastConn.gapStart.Equal(test.wantStart) || !lastConn.gapEnd.Equal(wantEnd) {
				t.Errorf("the gap goes from %v to %v, want %v to %v", lastConn.gapStart, lastConn.gapEnd, test.wantStart,
					wantEnd)
			}
			pt.logLine(gapLine)
		})
	}
}

func TestALongerWindowShortensTheGapOnlyBeforeTheFirstPageAfterAStop(t *testing.T) {
	t.Parallel()

	for name, test := range map[string]struct {
		columns     string
		shortensGap bool
	}{
		"before the first page": {"last_polled_at = now() - interval '40 days'", true},
		"within the round": {`last_polled_at = now() - interval '40 days', round_started_at = now(),
			sync_cursor = 'the last page'`, false},
		"after the round": {"last_polled_at = now(), sync_cursor = 'the last page'", false},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			pt := newPollTest(t)
			setColumns(t, pt.pool, sdk.DefaultTenantID, test.columns+`, gap_start = now() - interval '40 days',
				gap_end = now() - interval '7 days'`)
			pt.setLastPage("the last page")
			conn := pt.claim()

			pt.fetcher.poll(t.Context(), conn)

			lastConn, wantEnd := storedConnection(t, pt.pool, sdk.DefaultTenantID), conn.gapEnd
			if test.shortensGap {
				wantEnd = conn.readAt.Add(-defaultSyncWindow)
			}
			if !lastConn.gapStart.Equal(conn.gapStart) || !lastConn.gapEnd.Equal(wantEnd) {
				t.Errorf("the gap goes from %v to %v, want %v to %v", lastConn.gapStart, lastConn.gapEnd, conn.gapStart,
					wantEnd)
			}
		})
	}
}

func TestARunWritesNoGapWithinTheWindow(t *testing.T) {
	t.Parallel()

	for name, columns := range map[string]string{
		"a first import":    "last_polled_at = NULL",
		"a stop of 29 days": "last_polled_at = now() - interval '29 days'",
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			pt := newPollTest(t)
			setColumns(t, pt.pool, sdk.DefaultTenantID, columns)

			conn := pt.poll()

			if !conn.gapStart.IsZero() || !conn.gapEnd.IsZero() {
				t.Errorf("the gap goes from %v to %v, want none", conn.gapStart, conn.gapEnd)
			}
		})
	}
}

func TestARunEndsPagesOfPassedOverMailWithItsBudget(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pages := 0
	pt.provider.beforeList = func(cursor string) error {
		pages++
		pt.clock = pt.clock.Add(time.Minute)
		pt.setPageBefore(fmt.Sprintf("page %d", pages), cursor,
			pt.message(fmt.Sprintf("offer-%d", pages), strangerMail(), fromAddress("stranger@example.com")))
		return nil
	}

	conn := pt.poll()

	if pt.wantFetched(); pages != 4 || conn.syncCursor != "page 4" || conn.listedMails != 4 {
		t.Errorf("the run read %d pages and stands at %+v, want it to end after the 4th", pages, conn)
	}
	wantFault(t, conn, "", 0)
	wantWait(t, conn, 0, 0)
}

func TestARunAsksForTheContactsOfAPageAtOnce(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	messages := make([]provider.Message, 0, 60)
	for range cap(messages) {
		messages = append(messages, pt.message(uuid.NewString(), strangerMail(), func(message *provider.Message) {
			message.Addresses = []string{uuid.NewString() + "@example.com", "info@example.com", "sales@example.com"}
		}))
	}
	pt.setLastPage("", messages...)

	pt.poll()

	if calls := pt.matcher.calls(); len(calls) != 1 || len(calls[0]) != cap(messages) {
		t.Errorf("the run asked for contacts %d times, want once for the %d senders of the page", len(calls), cap(messages))
	}
	pt.wantFetched()
}
