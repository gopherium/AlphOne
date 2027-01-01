// SPDX-License-Identifier: Elastic-2.0

package email

import (
	"context"
	"errors"
	"log/slog"
	"slices"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/gopherium/alphone/plugins/email/message"
	"github.com/gopherium/alphone/plugins/email/microsoft"
	"github.com/gopherium/alphone/plugins/email/provider"
	"github.com/gopherium/alphone/sdk"
)

var (
	// errBudgetSpent ends a run whose time is over.
	errBudgetSpent = errors.New("email: the time to read the mailbox is over")
	// errWorkspaceClosed ends a run over the mailbox of a workspace that takes no mail.
	errWorkspaceClosed = errors.New("email: the workspace is closed and takes no mail")
)

// mailFetcher reads the new mail of claimed mailboxes into their workspaces.
type mailFetcher struct {
	// pool reaches the connections of every workspace.
	pool *pgxpool.Pool
	// ingester stores each mail on the known contacts it names.
	ingester *ingester
	// encrypter decrypts the client secret of each connection.
	encrypter sdk.Encrypter
	// openMailbox returns the provider of the mailbox of conn, signed in with its client secret.
	openMailbox func(conn connection, clientSecret string) provider.Provider
	// cfg paces the runs and bounds the waits and tries after a failure.
	cfg settings
	// now answers the time the budget of a run is measured by.
	now func() time.Time
	// afterFunc runs f once d has passed.
	afterFunc func(d time.Duration, f func()) *time.Timer
}

// newMailFetcher returns the fetcher that stores mail through ingester and reads Microsoft 365 through client.
func newMailFetcher(ingester *ingester, client *microsoft.Client, cfg settings) *mailFetcher {
	return &mailFetcher{
		pool: ingester.pool, ingester: ingester, cfg: cfg, now: time.Now, afterFunc: time.AfterFunc,
		openMailbox: func(conn connection, clientSecret string) provider.Provider {
			return client.Mailbox(conn.address, microsoft.Credentials{
				TenantID: conn.config.TenantID.String(), ClientID: conn.config.ClientID.String(),
				ClientSecret: clientSecret,
			})
		},
	}
}

// pollRun is one read of a claimed mailbox.
type pollRun struct {
	*mailFetcher
	// logger names the workspace and the mailbox on every line.
	logger *slog.Logger
	// conn is the claimed mailbox, moved past each page the run saved.
	conn connection
	// box is the mailbox with every address that reaches it.
	box mailbox
	// provider hands over the mail.
	provider provider.Provider
	// windowStart is when the oldest mail the run stores was received.
	windowStart time.Time
	// deadline is when the time of the run is over.
	deadline time.Time
	// attemptedMails counts the mails the run began to try.
	attemptedMails int
	// storedMails counts the mails stored as new.
	storedMails int
	// failedMails counts the mails that could not be stored.
	failedMails int
	// droppedMails counts the mails given up because the mailbox holds them no more.
	droppedMails int
	// madeProgress reports a run that saved a page or finished a mail.
	madeProgress bool
	// hasFinishedRound reports a run that read its round to the end.
	hasFinishedRound bool
	// suspectedFault is the fault of the whole mailbox the last failed mail may stand for, nil for none.
	suspectedFault error
}

// listedMail is one mail of a page beside what its listing says of its people.
type listedMail struct {
	// in is the mail as it goes to an ingest, with no raw mail to read.
	in Incoming
	// emails are the listed addresses that read as one email each.
	emails []string
	// isIncomplete reports a listing that names no address, or one that does not read as one email.
	isIncomplete bool
	// namesContact reports a mail one of whose emails names a known contact.
	namesContact bool
}

// claim leases the most overdue mailbox, if one is due, even while ctx ends so that no lease is left behind.
func (f *mailFetcher) claim(ctx context.Context, takesFirstImports bool) (connection, bool, error) {
	ctx, cancel := f.cleanupContext(ctx)
	defer cancel()
	return claimConnection(ctx, f.pool, f.cfg.poll.lease, f.cfg.retry.pauseMax, takesFirstImports)
}

// cleanupContext returns a context for the writes that go on after ctx ended, for a while.
func (f *mailFetcher) cleanupContext(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.WithoutCancel(ctx), f.cfg.times.cleanupTimeout)
}

// poll reads the new mail of the claimed mailbox conn and settles it, its lease left alone once it is lost.
func (f *mailFetcher) poll(ctx context.Context, conn connection) {
	ctx, cancel := context.WithCancelCause(sdk.WithTenant(ctx, conn.tenantID))
	defer cancel(nil)
	budget := f.cfg.poll.budget
	defer f.afterFunc(budget, func() { cancel(errBudgetSpent) }).Stop()
	r := &pollRun{
		mailFetcher: f, conn: conn, deadline: f.now().Add(budget),
		windowStart: conn.windowStart(f.cfg.times.syncWindow),
		logger:      f.ingester.logger.With("workspace", conn.tenantID, "mailbox", conn.mailboxID),
	}
	r.finish(ctx, r.read(ctx))
}

// windowStart returns the time syncWindow before the claim, or before the connect until the first import is done.
func (c connection) windowStart(syncWindow time.Duration) time.Time {
	if c.lastPolledAt.IsZero() {
		return c.backfillBefore.Add(-syncWindow)
	}
	return c.readAt.Add(-syncWindow)
}

// hasTime reports whether the run has the time for one more whole download.
func (r *pollRun) hasTime() bool {
	return r.deadline.Sub(r.now()) >= r.cfg.provider.downloadTimeout
}

// read stores the new mail of the mailbox, an error naming why it ended early.
func (r *pollRun) read(ctx context.Context) error {
	takesMail, err := r.ingester.askGate(ctx, r.conn.tenantID)
	if err != nil {
		return err
	}
	if !takesMail {
		return errWorkspaceClosed
	}
	r.box, err = readMailbox(ctx, r.pool, r.conn.tenantID, r.conn.mailboxID)
	if err != nil {
		return err
	}
	if err := r.recordGap(ctx); err != nil {
		return err
	}
	clientSecret, err := decryptClientSecret(ctx, r.encrypter, r.conn)
	if err != nil {
		return err
	}
	r.provider = r.openMailbox(r.conn, clientSecret)
	if err := r.readPages(ctx); err != nil {
		return err
	}
	return r.retryFailedMail(ctx)
}

// recordGap stores the time before the window whose mail nobody listed, logged once.
func (r *pollRun) recordGap(ctx context.Context) error {
	gapStart := r.conn.lastPolledAt
	if gapStart.IsZero() || !gapStart.Before(r.windowStart) {
		return nil
	}
	extendsGap := gapStart.Before(r.conn.gapEnd)
	if extendsGap {
		gapStart = r.conn.gapStart
	}
	if err := saveGap(ctx, r.pool, r.conn, gapStart, r.windowStart); err != nil {
		return err
	}
	if !extendsGap {
		r.logger.WarnContext(ctx, "email: the mail a mailbox received before the sync window was not read",
			"gap_start", gapStart, "gap_end", r.windowStart)
	}
	return nil
}

// listPage returns the page at the place of the mailbox, or the first one when that place expired.
func (r *pollRun) listPage(ctx context.Context) (provider.Page, error) {
	page, err := r.provider.List(ctx, r.conn.syncCursor, r.windowStart)
	if err == nil || !r.dropsCursor(err) {
		return page, err
	}
	restartsAtOnce := errors.Is(err, provider.ErrCursorExpired) && r.conn.restartedRounds == 0
	conn, restartErr := restartRound(ctx, r.pool, r.conn)
	if restartErr != nil {
		return provider.Page{}, restartErr
	}
	r.conn = conn
	r.logger.InfoContext(ctx, "email: started the round of a mailbox over", "error", err)
	if !restartsAtOnce {
		return provider.Page{}, err
	}
	return r.provider.List(ctx, r.conn.syncCursor, r.windowStart)
}

// dropsCursor reports whether the round starts over after err, for a place that expired or that kept failing.
func (r *pollRun) dropsCursor(err error) bool {
	keepsFailing := errors.Is(err, provider.ErrUnavailable) && r.conn.syncCursor != "" && !r.madeProgress &&
		r.cfg.reachesBackoffMax(r.conn.failedPolls+1)
	return keepsFailing || errors.Is(err, provider.ErrCursorExpired)
}

// readPages reads page after page from the place of the mailbox to the end of the round.
func (r *pollRun) readPages(ctx context.Context) error {
	for {
		page, err := r.listPage(ctx)
		if err != nil {
			return err
		}
		if err := r.readPage(ctx, page); err != nil {
			return err
		}
		if !page.HasMore {
			return nil
		}
		if !r.hasTime() {
			return errBudgetSpent
		}
	}
}

// readPage stores the mail of page that names a known contact, then saves the place after it.
func (r *pollRun) readPage(ctx context.Context, page provider.Page) error {
	mails, err := r.matchPage(ctx, page.Messages)
	if err != nil {
		return err
	}
	refs := mapEach(mails, func(mail listedMail) string { return mail.in.ProviderRef })
	knownRefs, err := readKnownRefs(ctx, r.pool, r.conn, refs)
	if err != nil {
		return err
	}
	for _, mail := range mails {
		if knownRefs[mail.in.ProviderRef] || !r.needsDownload(mail) {
			continue
		}
		if !r.hasTime() {
			return errBudgetSpent
		}
		if err := r.attemptMail(ctx, dueMail{in: mail.in}); err != nil {
			return err
		}
		knownRefs[mail.in.ProviderRef] = true
	}
	return r.savePage(ctx, listedPage{
		cursor: page.Cursor, listedMails: len(mails), matchedMails: countMatchedMails(mails), endsRound: !page.HasMore,
	})
}

// countMatchedMails counts the mails that name a known contact.
func countMatchedMails(mails []listedMail) int {
	matchedMails := 0
	for _, mail := range mails {
		if mail.namesContact {
			matchedMails++
		}
	}
	return matchedMails
}

// matchPage returns messages as mails of the mailbox, each beside whether its listing names a known contact.
func (r *pollRun) matchPage(ctx context.Context, messages []provider.Message) ([]listedMail, error) {
	mails := mapEach(messages, r.listedMailOf)
	var people []participant
	for _, mail := range mails {
		for _, email := range mail.emails {
			people = append(people, participant{Email: email})
		}
	}
	contacts, err := r.ingester.matchContacts(ctx, people, r.box)
	if err != nil {
		return nil, err
	}
	for i := range mails {
		mails[i].namesContact = slices.ContainsFunc(mails[i].emails, func(email string) bool {
			_, isContact := contacts[email]
			return isContact
		})
	}
	return mails, nil
}

// listedMailOf returns entry as a mail of the mailbox with every address of its listing that reads as one email.
func (r *pollRun) listedMailOf(entry provider.Message) listedMail {
	mail := listedMail{
		in: Incoming{
			MailboxID: r.conn.mailboxID, ProviderRef: microsoftPrefix + entry.ID, ReceivedAt: entry.ReceivedAt,
			SentCopy: entry.SentCopy, Backfill: entry.ReceivedAt.Before(r.conn.backfillBefore.Truncate(time.Second)),
		},
		isIncomplete: len(entry.Addresses) == 0,
	}
	if entry.ThreadID != "" {
		mail.in.ProviderThreadID = microsoftPrefix + entry.ThreadID
	}
	for _, text := range entry.Addresses {
		addresses := message.ParseAddresses(text)
		if len(addresses) != 1 {
			mail.isIncomplete = true
			continue
		}
		mail.emails = append(mail.emails, addresses[0].Email)
	}
	return mail
}

// needsDownload reports whether mail was received within the window and may name a known contact.
func (r *pollRun) needsDownload(mail listedMail) bool {
	return !mail.in.ReceivedAt.Before(r.windowStart) && (mail.namesContact || mail.isIncomplete)
}

// savePage moves the place of the mailbox past page, logging the end of its first import.
func (r *pollRun) savePage(ctx context.Context, page listedPage) error {
	endsImport := page.endsRound && r.conn.lastPolledAt.IsZero()
	conn, err := savePage(ctx, r.pool, r.conn, page)
	if err != nil {
		return err
	}
	r.conn, r.madeProgress, r.hasFinishedRound = conn, true, page.endsRound
	if endsImport {
		r.logger.InfoContext(ctx, "email: finished the first import of a mailbox",
			"listed", conn.listedMails, "matched", conn.matchedMails)
	}
	return nil
}
