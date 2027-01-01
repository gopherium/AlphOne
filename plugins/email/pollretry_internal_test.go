// SPDX-License-Identifier: Elastic-2.0

package email

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/gopherium/alphone/plugins/email/provider"
)

func TestARunTriesFailedMailOnlyAfterTheRoundAndStopsAtTheFirstTimeout(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	now := databaseTime(t, pt.pool)
	for i, message := range pt.orders(3) {
		pt.storeFailure(message, providerError, func(mail *dueMail) {
			mail.failure.nextAttemptAt = now.Add(time.Duration(i-10) * time.Minute)
		})
	}
	pt.setPageBefore("the second page", "", pt.order(4))
	pt.setLastPage("the second page", pt.order(5))
	pt.failDownloads(errDownloadTooSlow, "order-2")

	conn := pt.poll()

	pt.wantFetched("order-4", "order-5", "order-1", "order-2")
	pt.wantFailedRefs("order-2", "order-3")
	pt.wantRetry("order-2", providerError, time.Minute, 2*time.Minute)
	pt.wantRetryUntouched("order-3")
	if conn.lastError != "" || conn.failedPolls != 0 {
		t.Errorf("the connection = %+v, want no error after one download out of time", conn)
	}
	wantWait(t, conn, time.Minute, time.Minute)
}

func TestARunTriesNoMoreFailedMailThanOnePageHolds(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t, func(s *settings) { s.poll.batch = 2 })
	for _, message := range pt.orders(3) {
		pt.storeFailure(message, providerError)
	}

	pt.poll()

	pt.wantFetched("order-1", "order-2")
}

// withUnfinishedTries returns an option that gives a failed mail a count of tries that never ended.
func withUnfinishedTries(tries int) func(*dueMail) {
	return func(mail *dueMail) { mail.failure.unfinishedAttempts = tries }
}

// withFirstFailure returns an option that gives a failed mail its reason and the age of its first failure.
func withFirstFailure(age time.Duration, reason string) func(*dueMail) {
	return func(mail *dueMail) {
		mail.failure.reason, mail.failure.firstFailedAt = reason, mail.failure.nextAttemptAt.Add(-age)
	}
}

func TestARunSetsAFailedMailAsideByItsReason(t *testing.T) {
	t.Parallel()

	const day = 24 * time.Hour
	rejectWith := func(code string) func(pt *pollTest) { return func(pt *pollTest) { pt.refuseNewMail(code) } }
	failSave := func(pt *pollTest) {
		pt.store.hook = func(context.Context, uuid.UUID) error { return errStoreDown }
	}
	failDownload := func(pt *pollTest) { pt.failDownloads(errDownloadFailed, "order-1") }
	deleteRaw := func(pt *pollTest) { delete(pt.provider.rawMails, "order-1") }
	spendBudget := func(pt *pollTest) {
		pt.provider.beforeFetch = func(ctx context.Context, _ string) error { pt.spendBudget(); return context.Cause(ctx) }
	}
	panicOnSave := func(pt *pollTest) {
		pt.store.hook = func(context.Context, uuid.UUID) error { panic("a mail nobody can read") }
	}
	for name, test := range map[string]struct {
		age        time.Duration
		before     func(*dueMail)
		fail       func(pt *pollTest)
		reason     string
		isSetAside bool
	}{
		"a mail the database rejects for good": {
			day, withFirstFailure(time.Hour, providerError), rejectWith("22023"), permanentDatabaseError, true,
		},
		"a rejected mail nobody set aside": {
			day, withFirstFailure(time.Hour, permanentDatabaseError), rejectWith("22023"), permanentDatabaseError, true,
		},
		"a database error for 5 hours": {
			day, withFirstFailure(5*time.Hour, temporaryDatabaseError), rejectWith("40001"), temporaryDatabaseError, false,
		},
		"a database error for 7 hours": {
			day, withFirstFailure(7*time.Hour, temporaryDatabaseError), rejectWith("40001"), temporaryDatabaseError, true,
		},
		"a first database error after 7 hours of failed downloads": {
			day, withFirstFailure(7*time.Hour, providerError), rejectWith("40001"), temporaryDatabaseError, false,
		},
		"a file nobody stores of a mail of 29 days": {
			29 * day, withFirstFailure(20*day, fileStoreError), failSave, fileStoreError, false,
		},
		"a file nobody stores of a mail of 31 days": {
			31 * day, withFirstFailure(20*day, fileStoreError), failSave, fileStoreError, true,
		},
		"a failed download of a mail of 29 days": {
			29 * day, withFirstFailure(20*day, providerError), failDownload, providerError, false,
		},
		"a failed download of a mail of 31 days": {
			31 * day, withFirstFailure(20*day, providerError), failDownload, providerError, true,
		},
		"a mail that is gone for the first time": {
			day, withFirstFailure(day, providerError), deleteRaw, mailNotFound, false,
		},
		"a second budget used up": {day, withUnfinishedTries(1), spendBudget, attemptTooSlow, false},
		"a third budget used up":  {day, withUnfinishedTries(2), spendBudget, attemptTooSlow, true},
		"a second panic":          {day, withUnfinishedTries(1), panicOnSave, attemptPanicked, false},
		"a third panic":           {day, withUnfinishedTries(2), panicOnSave, attemptPanicked, true},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			pt := newPollTest(t)
			message := pt.order(1, receivedAt(databaseTime(t, pt.pool).Add(-test.age)))
			pt.storeFailure(message, attemptInterrupted, test.before)
			test.fail(pt)

			pt.poll()

			pt.wantFetched("order-1")
			if test.isSetAside {
				pt.wantSetAside("order-1", test.reason)
				return
			}
			pt.wantRetry("order-1", test.reason, time.Minute, 2*time.Minute)
		})
	}
}

func TestARunSetsAMailAsideWhoseTriesNeverEnded(t *testing.T) {
	t.Parallel()

	for tries, wantTry := range map[int]bool{2: true, 3: false} {
		t.Run(fmt.Sprintf("%d tries", tries), func(t *testing.T) {
			t.Parallel()
			pt := newPollTest(t)
			pt.storeFailure(pt.order(1), attemptInterrupted, func(mail *dueMail) {
				mail.failure.attempts, mail.failure.unfinishedAttempts = tries, tries
			})
			pt.storeFailure(pt.order(2), providerError)

			pt.poll()

			if wantTry {
				pt.wantFetched("order-1", "order-2")
				pt.wantFailedRefs()
				return
			}
			pt.wantFetched("order-2")
			pt.wantSetAside("order-1", attemptInterrupted)
			if line := pt.logLine(countsLine); line["failed"] != 1.0 {
				t.Errorf("the log says %v, want one failed mail", line)
			}
		})
	}
}

func TestARunWaitsLongerBeforeEachTryOfAMail(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.storeFailure(pt.order(1), providerError, func(mail *dueMail) { mail.failure.attempts = 3 })
	pt.storeFailure(pt.order(2), providerError, func(mail *dueMail) { mail.failure.attempts = 40 })
	pt.failDownloads(errDownloadFailed, "order-1", "order-2")

	pt.poll()

	pt.wantRetry("order-1", providerError, 4*time.Minute, 8*time.Minute)
	pt.wantRetry("order-2", providerError, 15*time.Minute, 30*time.Minute)
}

func TestAMailThatKeepsFailingSlowsNoOtherMailDown(t *testing.T) {
	t.Parallel()

	failDownload := func(err error) func(pt *pollTest) {
		return func(pt *pollTest) { pt.failDownloads(err, "order-1", "order-2") }
	}
	for name, test := range map[string]struct {
		fail             func(pt *pollTest)
		lastError        string
		minWait, maxWait time.Duration
	}{
		"mail the app may not read": {
			failDownload(provider.ErrAccessDenied), "access_denied", time.Minute, 2 * time.Minute,
		},
		"mail with no answer": {failDownload(provider.ErrUnavailable), "unavailable", time.Minute, 2 * time.Minute},
		"mail with a pause": {
			failDownload(provider.ThrottledError{RetryAfter: 5 * time.Minute}), "throttled", 5 * time.Minute, 5 * time.Minute,
		},
		"mail whose files nobody stores": {
			func(pt *pollTest) {
				fetchedID := ""
				pt.provider.beforeFetch = func(_ context.Context, id string) error { fetchedID = id; return nil }
				pt.store.hook = func(context.Context, uuid.UUID) error {
					if fetchedID == "order-1" || fetchedID == "order-2" {
						return errStoreDown
					}
					return nil
				}
			}, "storage_error", time.Minute, 2 * time.Minute,
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			pt := newPollTest(t)
			for _, message := range pt.orders(2) {
				pt.storeFailure(message, providerError)
			}
			test.fail(pt)
			cursor := ""
			for n := range 5 {
				pt.setLastPage(cursor, pt.order(10+n))
				pt.makeFailuresDue()

				conn := pt.poll()

				pt.mailTitled(fmt.Sprintf("Order %d", 10+n))
				wantFault(t, conn, test.lastError, 1)
				wantWait(t, conn, test.minWait, test.maxWait)
				cursor = conn.syncCursor
			}
		})
	}
}

func TestAnImportThatStoresMailWaitsNoLongerAfterEachFault(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.failDownloads(provider.ErrUnavailable, "order-2", "order-4", "order-6", "order-8")
	pt.setLastPage("", pt.orders(8)...)
	for n := range 4 {
		conn := pt.poll()

		pt.mailTitled(fmt.Sprintf("Order %d", 2*n+1))
		wantFault(t, conn, "unavailable", 1)
		wantWait(t, conn, time.Minute, 2*time.Minute)
	}
}

func TestARunDropsAMailThatIsGoneAtTheSecondTryOnly(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.setLastPage("", pt.orders(2)...)
	delete(pt.provider.rawMails, "order-1")
	pt.poll()
	pt.wantRetry("order-1", mailNotFound, time.Minute, time.Minute)
	pt.logged.Reset()
	pt.makeFailuresDue()

	conn := pt.poll()

	pt.wantFetched("order-1", "order-2", "order-1")
	pt.wantFailedRefs()
	if conn.lastError != "" {
		t.Errorf("the connection names %q, want no error", conn.lastError)
	}
	if line := pt.logLine(countsLine); line["dropped"] != 1.0 || line["failed"] != 0.0 {
		t.Errorf("the log says %v, want one dropped mail", line)
	}
}

func TestARunTriesAMailWhoseFailureARunOfAnOldConnectionStored(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	record(t, pt.pool, pt.box, microsoftPrefix+"order-1", temporaryDatabaseError, ingestNow)
	pt.setLastPage("", pt.order(1))
	pt.failDownloads(errDownloadFailed, "order-1")
	pt.poll()
	pt.wantFetched("order-1")
	pt.provider.beforeFetch = nil
	pt.makeFailuresDue()

	pt.poll()

	pt.wantFetched("order-1", "order-1")
	pt.mailTitled("Order 1")
	pt.wantFailedRefs()
}

func TestARunForgetsAFailedMailItHasNoMoreToDoWith(t *testing.T) {
	t.Parallel()

	pt := newPollTest(t)
	pt.setLastPage("", pt.order(1))
	pt.poll()
	pt.storeFailure(pt.order(1), attemptInterrupted)
	pt.storeFailure(pt.message("offer", strangerMail()), attemptInterrupted)

	conn := pt.poll()

	pt.wantFetched("order-1", "offer")
	pt.wantFailedRefs()
	wantFault(t, conn, "", 0)
	if pt.mails() != 1 {
		t.Errorf("the workspace holds %d mails, want the one stored before", pt.mails())
	}
}
