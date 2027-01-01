// SPDX-License-Identifier: Elastic-2.0

package email

import (
	"cmp"
	"context"
	"flag"
	"fmt"
	"io"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/gopherium/alphone/sdk"
)

// limitFlag names the most mails set aside that email:status lists.
const limitFlag = "limit"

// defaultStatusLimit is the most mails set aside email:status lists on a line with no -limit.
const defaultStatusLimit = 20

const (
	// stateNotConnected is a workspace with no connected mailbox.
	stateNotConnected = "not connected"
	// stateWorkspaceClosed is a workspace that takes no mail any more.
	stateWorkspaceClosed = "workspace closed"
	// stateImporting is a mailbox whose first round has not ended.
	stateImporting = "importing"
	// stateConnected is a mailbox whose last round went well.
	stateConnected = "connected"
	// stateWaiting is a mailbox that could not be read and that nobody has to repair.
	stateWaiting = "waiting"
	// stateNeedsAttention is a mailbox that a person has to repair.
	stateNeedsAttention = "needs attention"
)

// mailboxStatus is how the mailbox of a workspace is read.
type mailboxStatus struct {
	// state is one of the six states.
	state string
	// problem says what went wrong and what to do, empty when all is well.
	problem string
}

// problemStatuses are the statuses by the fixed word for what went wrong.
var problemStatuses = map[string]mailboxStatus{
	lastErrorThrottled:   {stateWaiting, "Microsoft asks for a pause. AlphOne tries again by itself"},
	lastErrorUnavailable: {stateWaiting, "Microsoft does not answer. AlphOne tries again by itself"},
	lastErrorStorage: {stateWaiting, "AlphOne could not use its database or its file store. " +
		"Check both, then look at the log. AlphOne tries again by itself"},
	lastErrorCursorExpired: {stateWaiting, "Microsoft lost the place AlphOne had read up to. " +
		"AlphOne starts again by itself"},
	lastErrorAccessDenied: {stateNeedsAttention, "Microsoft no longer lets the app read the mailbox. " +
		"Give the app its rights back, then run " + connectCommandName + " again to check at once"},
	lastErrorInvalidCredentials: {stateNeedsAttention, "Microsoft rejects the client secret or the app. " +
		"Check both in Microsoft Entra, then run " + connectCommandName + " again"},
	lastErrorMailboxNotFound: {stateNeedsAttention, "Microsoft knows no mailbox at this address. " +
		"Check the address and run " + connectCommandName + " again"},
	lastErrorSecretUnreadable: {stateNeedsAttention, "AlphOne cannot read the client secret it saved. " +
		"Set ALPHONE_ENCRYPTION_KEY to the key it was saved with and restart AlphOne, " +
		"or run " + connectCommandName + " again"},
	lastErrorUnexpectedLink: {stateNeedsAttention, "An answer of Microsoft points to another server. " +
		"Check ALPHONE_EMAIL_MICROSOFT_GRAPH_URL"},
	lastErrorStalled: {stateNeedsAttention, "AlphOne read nothing for a while. " +
		"Check that AlphOne is running, then look at its log"},
}

// deniedImportStatus is the status of a mailbox the app may not read before its first round ended.
var deniedImportStatus = mailboxStatus{stateWaiting, "Microsoft does not let the app read the mailbox yet. " +
	"New rights can take up to 2 hours. AlphOne tries again by itself"}

// statusReport is everything email:status says about a workspace.
type statusReport struct {
	// box is the mailbox of the workspace, empty when there is none.
	box mailbox
	// conn is the connection of the mailbox, empty when there is none.
	conn connection
	// isConnected reports a workspace that has a connection.
	isConnected bool
	// takesMail reports a workspace that still takes mail.
	takesMail bool
	// mailsToRetry counts the failed mails that are tried again.
	mailsToRetry int
	// setAside is the newest mail set aside.
	setAside setAsidePage
}

// stallTimeout returns how long a mailbox may go without progress before it counts as stalled.
func (s settings) stallTimeout() time.Duration {
	return s.poll.interval + s.poll.lease + s.retry.backoffMax
}

// statusCommand returns email:status, which prints how the mailbox of a workspace is read.
func (p *Plugin) statusCommand() sdk.Command {
	return sdk.Command{
		Name:    statusCommandName,
		Summary: "say how the mailbox of a workspace is read and what went wrong",
		Args:    []string{"workspace"},
		Flags: func(fs *flag.FlagSet) {
			fs.Int(limitFlag, defaultStatusLimit, "the most mails set aside to list, a `number`")
		},
		Run: p.printStatus,
	}
}

// printStatus prints how the mailbox of the workspace the call names is read.
func (p *Plugin) printStatus(ctx context.Context, call sdk.Call) error {
	tenant, err := parseWorkspace(statusCommandName, call.Args[0])
	if err != nil {
		return err
	}
	limit, err := parseStatusLimit(call.Flags)
	if err != nil {
		return err
	}
	report, err := p.readStatusReport(ctx, tenant, limit)
	if err != nil {
		return err
	}
	_, err = io.WriteString(call.Stdout, report.text(p.stallTimeout))
	return err
}

// parseStatusLimit returns the most mails set aside to list, an error for a number below one.
func parseStatusLimit(flags map[string]string) (int, error) {
	text, isSet := flags[limitFlag]
	if !isSet {
		return defaultStatusLimit, nil
	}
	limit, _ := strconv.Atoi(text)
	if limit < 1 {
		return 0, sdk.Misuse(fmt.Errorf("%s: -%s must be 1 or more, got %s", statusCommandName, limitFlag, text))
	}
	return limit, nil
}

// readStatusReport returns the report of the workspace tenant with at most limit mails set aside.
func (p *Plugin) readStatusReport(ctx context.Context, tenant uuid.UUID, limit int) (statusReport, error) {
	takesMail, err := p.ingester.askCommandGate(ctx, statusCommandName, tenant)
	if err != nil {
		return statusReport{}, err
	}
	box, _, err := readWorkspaceMailbox(ctx, p.pool, tenant)
	if err != nil {
		return statusReport{}, err
	}
	conn, isConnected, err := readConnection(ctx, p.pool, tenant)
	if err != nil {
		return statusReport{}, err
	}
	setAside, err := readSetAsideMails(ctx, p.pool, tenant, limit)
	if err != nil {
		return statusReport{}, err
	}
	mailsToRetry, err := countMailsToRetry(ctx, p.pool, tenant, p.fetcher.cfg.poll.lease)
	if err != nil {
		return statusReport{}, err
	}
	return statusReport{
		box: box, conn: conn, isConnected: isConnected, takesMail: takesMail, mailsToRetry: mailsToRetry,
		setAside: setAside,
	}, nil
}

// status returns the state of the workspace's mailbox, stalled after stallTimeout without progress.
func (r statusReport) status(stallTimeout time.Duration) mailboxStatus {
	switch {
	case !r.isConnected:
		return mailboxStatus{state: stateNotConnected}
	case !r.takesMail:
		return mailboxStatus{state: stateWorkspaceClosed}
	}
	return r.conn.status(stallTimeout)
}

// isStalled reports a mailbox without progress for longer than timeout and with no error that says why.
func (c connection) isStalled(timeout time.Duration) bool {
	return c.lastError == "" && c.readAt.Sub(c.lastProgressAt) > timeout
}

// status returns the state of the connected mailbox, stalled after stallTimeout without progress.
func (c connection) status(stallTimeout time.Duration) mailboxStatus {
	lastError := c.lastError
	if c.isStalled(stallTimeout) {
		lastError = lastErrorStalled
	}
	switch {
	case lastError == lastErrorAccessDenied && c.lastPolledAt.IsZero():
		return deniedImportStatus
	case lastError != "":
		return problemStatuses[lastError]
	case c.lastPolledAt.IsZero():
		return mailboxStatus{state: stateImporting}
	}
	return mailboxStatus{state: stateConnected}
}

// text returns the report as email:status prints it, one line for each fact.
func (r statusReport) text(stallTimeout time.Duration) string {
	status := r.status(stallTimeout)
	text := statusLine("mailbox", cmp.Or(r.box.address, "none")) +
		statusLine("aliases", aliasesText(r.box.aliases))
	if !r.isConnected {
		return text + statusLine("state", status.state)
	}
	text += statusLine("provider", r.conn.provider) + statusLine("state", status.state)
	if status.problem != "" {
		text += statusLine("problem", status.problem)
	}
	text += statusLine("last good read", r.conn.lastPollText()) + statusLine("next read", r.conn.nextPollText()) +
		statusLine("listed", r.conn.listedText())
	if !r.conn.gapStart.IsZero() {
		text += statusLine("not read", fmt.Sprintf("mail received between %s and %s, bring one in with %s",
			r.conn.gapStart.Format(time.DateOnly), r.conn.gapEnd.Format(time.DateOnly), ingestCommandName))
	}
	if r.mailsToRetry > 0 {
		text += statusLine("to try again", mailCountText(r.mailsToRetry))
	}
	return text + r.setAside.text()
}

// statusLine returns one line of email:status, value under label.
func statusLine(label, value string) string {
	return fmt.Sprintf("%-16s%s\n", label, value)
}

// aliasesText returns aliases as a person reads them, none for an empty list.
func aliasesText(aliases []string) string {
	return cmp.Or(strings.Join(aliases, ", "), "none")
}

// mailCountText returns count mails as a person reads them.
func mailCountText(count int) string {
	if count == 1 {
		return "1 mail"
	}
	return fmt.Sprintf("%d mails", count)
}

// lastPollText returns when the last round that went well started, never before the first one ended.
func (c connection) lastPollText() string {
	if c.lastPolledAt.IsZero() {
		return "never"
	}
	return c.lastPolledAt.Format(time.RFC3339)
}

// nextPollText returns when the mailbox is read next, now when its time has come.
func (c connection) nextPollText() string {
	if !c.nextPollAt.After(c.readAt) {
		return "now"
	}
	return c.nextPollAt.Format(time.RFC3339)
}

// listedText returns how many mails were listed and how many of them name a known contact.
func (c connection) listedText() string {
	listed := mailCountText(c.listedMails)
	switch {
	case c.listedMails == 0:
		return listed
	case c.matchedMails == 0:
		return listed + ", none names a known contact. Add the email addresses of your contacts first"
	case c.matchedMails == 1:
		return listed + ", 1 names a known contact"
	}
	return fmt.Sprintf("%s, %d name a known contact", listed, c.matchedMails)
}

// text returns how many mails are set aside, then a line for each mail of the page.
func (p setAsidePage) text() string {
	count := mailCountText(p.total)
	if p.total > len(p.items) {
		count += fmt.Sprintf(", the newest %d below", len(p.items))
	}
	text := statusLine("set aside", count)
	for _, mail := range p.items {
		text += fmt.Sprintf("  received %s  %s\n", mail.receivedAt.Format(time.RFC3339), mail.reason)
	}
	return text
}
