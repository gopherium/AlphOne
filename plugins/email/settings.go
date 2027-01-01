// SPDX-License-Identifier: Elastic-2.0

package email

import (
	"cmp"
	"fmt"
	"net/url"
	"time"

	"github.com/gopherium/alphone/plugins/email/message"
	"github.com/gopherium/alphone/plugins/email/microsoft"
	"github.com/gopherium/alphone/sdk"
)

const (
	// defaultMessageMaxBytes is the largest raw mail read when ALPHONE_EMAIL_MESSAGE_MAX_BYTES is unset, 35 MiB.
	defaultMessageMaxBytes = 35 << 20
	// defaultMessageMaxParts is the most parts one mail holds when ALPHONE_EMAIL_MESSAGE_MAX_PARTS is unset.
	defaultMessageMaxParts = 200
	// defaultMessageMaxContainers is the most containers a mail holds when ALPHONE_EMAIL_MESSAGE_MAX_CONTAINERS is unset.
	defaultMessageMaxContainers = 16
	// defaultMessageMaxFieldBytes is the longest media field read when ALPHONE_EMAIL_MESSAGE_MAX_FIELD_BYTES is unset.
	defaultMessageMaxFieldBytes = 4096
	// defaultHeaderMaxBytes is the largest top header block read when ALPHONE_EMAIL_HEADER_MAX_BYTES is unset, 256 KiB.
	defaultHeaderMaxBytes = 256 << 10
	// defaultBodyMaxBytes is the body cap when ALPHONE_EMAIL_BODY_MAX_BYTES is unset, 4 MiB.
	defaultBodyMaxBytes = 4 << 20
	// defaultSubjectMaxBytes is the most of a subject kept when ALPHONE_EMAIL_SUBJECT_MAX_BYTES is unset.
	defaultSubjectMaxBytes = 2048
	// defaultNameMaxBytes is the most of a name or content id kept when ALPHONE_EMAIL_NAME_MAX_BYTES is unset.
	defaultNameMaxBytes = 512
	// defaultRecipientsMax is the most addresses of one mail matched and kept when ALPHONE_EMAIL_RECIPIENTS_MAX is unset.
	defaultRecipientsMax = 500
	// defaultMailsInMemoryMax is the most mails held at once when ALPHONE_EMAIL_MAILS_IN_MEMORY_MAX is unset.
	defaultMailsInMemoryMax = 1
	// defaultSnippetLetters is the length of a mail's preview when ALPHONE_EMAIL_SNIPPET_LETTERS is unset.
	defaultSnippetLetters = 200
	// defaultAttachmentMaxBytes is the largest attachment kept when ALPHONE_EMAIL_ATTACHMENT_MAX_BYTES is unset, 25 MiB.
	defaultAttachmentMaxBytes = 25 << 20
	// defaultWorkspaceMaxBytes is the limit of a workspace when ALPHONE_EMAIL_WORKSPACE_MAX_BYTES is unset, 5 GiB.
	defaultWorkspaceMaxBytes = 5 << 30
	// defaultEventTextMaxBytes is the most text an event carries when ALPHONE_EMAIL_EVENT_TEXT_MAX_BYTES is unset, 16 KiB.
	defaultEventTextMaxBytes = 16 << 10
	// defaultThreadWindow is the subject and provider id window of a thread when ALPHONE_EMAIL_THREAD_WINDOW is unset.
	defaultThreadWindow = 14 * 24 * time.Hour
	// defaultThreadReferencesMax is the most reply ids kept when ALPHONE_EMAIL_THREAD_REFERENCES_MAX is unset.
	defaultThreadReferencesMax = 64
	// defaultRetryWindow is how long a mail may keep failing when ALPHONE_EMAIL_RETRY_WINDOW is unset.
	defaultRetryWindow = 6 * time.Hour
	// defaultCleanupTimeout bounds the clean up of a failed run when ALPHONE_EMAIL_CLEANUP_TIMEOUT is unset.
	defaultCleanupTimeout = 10 * time.Second
	// defaultSweepInterval is the pause between two sweeps when ALPHONE_EMAIL_SWEEP_INTERVAL is unset.
	defaultSweepInterval = time.Hour
	// defaultSweepBatch is the most rows of one workspace a sweep statement takes when ALPHONE_EMAIL_SWEEP_BATCH is unset.
	defaultSweepBatch = 100
	// defaultSweepBudget is how long one sweep may run when ALPHONE_EMAIL_SWEEP_BUDGET is unset.
	defaultSweepBudget = 10 * time.Minute
	// defaultOrphanAge is how long a file of a stopped run waits for the sweep when ALPHONE_EMAIL_ORPHAN_AGE is unset.
	defaultOrphanAge = 24 * time.Hour
	// defaultSyncWindow is how old a synced mail must be before a whole delete when ALPHONE_EMAIL_SYNC_WINDOW is unset.
	defaultSyncWindow = 30 * 24 * time.Hour
	// maxSyncWindow is the longest sync window ALPHONE_EMAIL_SYNC_WINDOW takes, 30 days.
	maxSyncWindow = 30 * 24 * time.Hour
	// defaultBodiesPerRequest is the most bodies one graph request reads when ALPHONE_EMAIL_BODIES_PER_REQUEST is unset.
	defaultBodiesPerRequest = 2
	// defaultListsPerRequest is the most lists one graph request reads when ALPHONE_EMAIL_LISTS_PER_REQUEST is unset.
	defaultListsPerRequest = 50
	// defaultPollInterval is the pause between two reads of a mailbox when ALPHONE_EMAIL_POLL_INTERVAL is unset.
	defaultPollInterval = time.Minute
	// defaultPollClaimInterval is the pause of a free worker when ALPHONE_EMAIL_POLL_CLAIM_INTERVAL is unset.
	defaultPollClaimInterval = 5 * time.Second
	// defaultPollWorkers is the most mailboxes a process reads at once when ALPHONE_EMAIL_POLL_WORKERS is unset.
	defaultPollWorkers = 2
	// defaultPollBatch is the most mails on one page of a listing when ALPHONE_EMAIL_POLL_BATCH is unset.
	defaultPollBatch = 100
	// maxPollBatch is the most mails on one page ALPHONE_EMAIL_POLL_BATCH takes, the largest page Microsoft answers.
	maxPollBatch = 1000
	// defaultPollBudget is how long one read of a mailbox may run when ALPHONE_EMAIL_POLL_BUDGET is unset.
	defaultPollBudget = 5 * time.Minute
	// defaultPollLease is how long a mailbox stays with its worker when ALPHONE_EMAIL_POLL_LEASE is unset.
	defaultPollLease = 6 * time.Minute
	// defaultPollBackoffMax is the longest wait after failures when ALPHONE_EMAIL_POLL_BACKOFF_MAX is unset.
	defaultPollBackoffMax = 30 * time.Minute
	// defaultPollPauseMax is the longest pause a provider gets when ALPHONE_EMAIL_POLL_PAUSE_MAX is unset.
	defaultPollPauseMax = 24 * time.Hour
	// defaultPollAttemptsMax is the most unfinished tries of one mail when ALPHONE_EMAIL_POLL_ATTEMPTS_MAX is unset.
	defaultPollAttemptsMax = 3
	// defaultProviderTimeout bounds one call to a mail provider when ALPHONE_EMAIL_PROVIDER_TIMEOUT is unset.
	defaultProviderTimeout = 30 * time.Second
	// defaultDownloadTimeout bounds the download of one raw mail when ALPHONE_EMAIL_DOWNLOAD_TIMEOUT is unset.
	defaultDownloadTimeout = 2 * time.Minute
)

var (
	// defaultMicrosoftGraphURL is where Microsoft Graph answers when ALPHONE_EMAIL_MICROSOFT_GRAPH_URL is unset.
	defaultMicrosoftGraphURL = &url.URL{Scheme: "https", Host: "graph.microsoft.com", Path: "/v1.0"}
	// defaultMicrosoftLoginURL is where Microsoft hands out tokens when ALPHONE_EMAIL_MICROSOFT_LOGIN_URL is unset.
	defaultMicrosoftLoginURL = &url.URL{Scheme: "https", Host: "login.microsoftonline.com", Path: "/"}
)

// settings holds every limit and interval the email plugin reads from the environment.
type settings struct {
	// parse bounds what Parse and ReadHeaders read of one raw mail.
	parse message.Limits
	// caps bound how many mails a process holds and how much of each one it keeps and publishes.
	caps mailCaps
	// files bound the bytes one attachment and one workspace keep as files.
	files fileCaps
	// times bound the thread window, how long a mail keeps failing, how long a clean up runs and the sync window.
	times timeLimits
	// sweep paces the loop that deletes the files no stored mail holds.
	sweep sweepSettings
	// graph bounds what one graph request reads of the stored mail.
	graph graphCaps
	// poll paces the loop that reads the connected mailboxes.
	poll pollSettings
	// retry bounds the waits after a failed read and the tries of one mail.
	retry retrySettings
	// provider bounds the calls to a mail provider and says where Microsoft answers them.
	provider providerSettings
}

// mailCaps bound how many mails a process holds and how much of each one it keeps and publishes.
type mailCaps struct {
	// mailsInMemoryMax is the most mails one process holds in memory at once.
	mailsInMemoryMax int
	// subjectMaxBytes is the most bytes of a subject a mail and its thread keep.
	subjectMaxBytes int
	// nameMaxBytes is the most bytes of one display name, file name or content id a mail keeps.
	nameMaxBytes int
	// recipientsMax is the most addresses of one mail matched to contacts and kept.
	recipientsMax int
	// snippetLetters is the most letters the preview of one mail holds.
	snippetLetters int
	// threadReferencesMax is the most reply ids of one mail kept and used for threading.
	threadReferencesMax int
	// eventTextMaxBytes is the most bytes of a mail's text its event carries.
	eventTextMaxBytes int
}

// fileCaps bound the bytes one attachment and one workspace keep as files.
type fileCaps struct {
	// attachmentMaxBytes is the most bytes one attachment kept as a file holds.
	attachmentMaxBytes int
	// workspaceMaxBytes is the most bytes of mail one workspace keeps, zero for no limit.
	workspaceMaxBytes int
}

// timeLimits bound the thread window, how long a mail keeps failing, how long a clean up runs and the sync window.
type timeLimits struct {
	// threadWindow is how near a thread a mail must be to join it by its subject or its provider thread id.
	threadWindow time.Duration
	// retryWindow is how long a mail that keeps failing is tried again before it is set aside.
	retryWindow time.Duration
	// cleanupTimeout bounds each step that outlives its caller, such as the record of a failure or the event of a mail.
	cleanupTimeout time.Duration
	// syncWindow is how far back a connected mailbox is read and how old its mail must be before a delete takes it whole.
	syncWindow time.Duration
}

// sweepSettings pace the loop that deletes the files no stored mail holds.
type sweepSettings struct {
	// interval is the pause before each sweep.
	interval time.Duration
	// batch is the most rows of one workspace one sweep statement takes.
	batch int
	// budget is how long one sweep may run.
	budget time.Duration
	// orphanAge is how long a file a stopped run left waits before the sweep deletes it.
	orphanAge time.Duration
}

// graphCaps bound what one graph request reads of the stored mail.
type graphCaps struct {
	// bodiesPerRequest is the most mail bodies one graph request reads.
	bodiesPerRequest int
	// listsPerRequest is the most people and file lists one graph request reads.
	listsPerRequest int
}

// pollSettings pace the loop that reads the connected mailboxes.
type pollSettings struct {
	// interval is the pause between two reads of one mailbox.
	interval time.Duration
	// claimInterval is the pause of a free worker before it looks for a due mailbox again.
	claimInterval time.Duration
	// workers is the most mailboxes one process reads at once.
	workers int
	// batch is the most mails on one page of a listing and the most failed mails one read tries again.
	batch int
	// budget is how long one read of a mailbox may run.
	budget time.Duration
	// lease is how long a mailbox stays with the worker that took it.
	lease time.Duration
}

// retrySettings bound the waits after a failed read of a mailbox and the tries of one mail.
type retrySettings struct {
	// backoffMax is the longest wait after failures in a row.
	backoffMax time.Duration
	// pauseMax is the longest pause a provider that asks for one gets.
	pauseMax time.Duration
	// attemptsMax is the most tries in a row of a mail that ends the process, runs out of time or panics.
	attemptsMax int
}

// providerSettings bound the calls to a mail provider and say where Microsoft answers them.
type providerSettings struct {
	// timeout bounds one listing, one token and the wait for the first byte of a download.
	timeout time.Duration
	// downloadTimeout bounds the whole download of one raw mail.
	downloadTimeout time.Duration
	// microsoftGraphURL is the address Microsoft Graph answers under.
	microsoftGraphURL *url.URL
	// microsoftLoginURL is the address Microsoft hands out tokens under.
	microsoftLoginURL *url.URL
}

// readSettings returns every email setting from the environment, an error naming the first that does not read or fit.
func readSettings(deps sdk.Deps) (settings, error) {
	parse, parseErr := readParseLimits(deps)
	caps, capsErr := readMailCaps(deps)
	files, filesErr := readFileCaps(deps)
	times, timesErr := readTimeLimits(deps)
	sweep, sweepErr := readSweepSettings(deps)
	graph, graphErr := readGraphCaps(deps)
	poll, pollErr := readPollSettings(deps)
	retry, retryErr := readRetrySettings(deps)
	provider, providerErr := readProviderSettings(deps)
	if err := cmp.Or(
		parseErr, capsErr, filesErr, timesErr, sweepErr, graphErr, pollErr, retryErr, providerErr,
	); err != nil {
		return settings{}, err
	}
	s := settings{
		parse: parse, caps: caps, files: files, times: times, sweep: sweep, graph: graph,
		poll: poll, retry: retry, provider: provider,
	}
	if err := checkPollTimes(deps, s); err != nil {
		return settings{}, err
	}
	return s, nil
}

// readParseLimits returns the limits Parse and ReadHeaders read one raw mail within.
func readParseLimits(deps sdk.Deps) (message.Limits, error) {
	env := deps.Env.Within("EMAIL_")
	maxBytes, err := env.Count("MESSAGE_MAX_BYTES", defaultMessageMaxBytes)
	if err != nil {
		return message.Limits{}, err
	}
	maxParts, err := env.Count("MESSAGE_MAX_PARTS", defaultMessageMaxParts)
	if err != nil {
		return message.Limits{}, err
	}
	maxContainers, err := env.Count("MESSAGE_MAX_CONTAINERS", defaultMessageMaxContainers)
	if err != nil {
		return message.Limits{}, err
	}
	maxFieldBytes, err := env.Count("MESSAGE_MAX_FIELD_BYTES", defaultMessageMaxFieldBytes)
	if err != nil {
		return message.Limits{}, err
	}
	maxHeaderBytes, err := env.Count("HEADER_MAX_BYTES", defaultHeaderMaxBytes)
	if err != nil {
		return message.Limits{}, err
	}
	maxBodyBytes, err := env.Count("BODY_MAX_BYTES", defaultBodyMaxBytes)
	if err != nil {
		return message.Limits{}, err
	}
	return message.Limits{
		MaxBytes: int64(maxBytes), MaxParts: maxParts, MaxContainers: maxContainers,
		MaxFieldBytes: maxFieldBytes, MaxHeaderBytes: maxHeaderBytes, MaxBodyBytes: maxBodyBytes,
	}, nil
}

// readMailCaps returns how many mails a process holds and how much of each one it keeps and publishes.
func readMailCaps(deps sdk.Deps) (mailCaps, error) {
	env := deps.Env.Within("EMAIL_")
	mailsInMemoryMax, err := env.Count("MAILS_IN_MEMORY_MAX", defaultMailsInMemoryMax)
	if err != nil {
		return mailCaps{}, err
	}
	subjectMaxBytes, err := env.Count("SUBJECT_MAX_BYTES", defaultSubjectMaxBytes)
	if err != nil {
		return mailCaps{}, err
	}
	nameMaxBytes, err := env.Count("NAME_MAX_BYTES", defaultNameMaxBytes)
	if err != nil {
		return mailCaps{}, err
	}
	recipientsMax, err := env.Count("RECIPIENTS_MAX", defaultRecipientsMax)
	if err != nil {
		return mailCaps{}, err
	}
	snippetLetters, err := env.Count("SNIPPET_LETTERS", defaultSnippetLetters)
	if err != nil {
		return mailCaps{}, err
	}
	threadReferencesMax, err := env.Count("THREAD_REFERENCES_MAX", defaultThreadReferencesMax)
	if err != nil {
		return mailCaps{}, err
	}
	eventTextMaxBytes, err := env.Count("EVENT_TEXT_MAX_BYTES", defaultEventTextMaxBytes)
	if err != nil {
		return mailCaps{}, err
	}
	return mailCaps{
		mailsInMemoryMax: mailsInMemoryMax, subjectMaxBytes: subjectMaxBytes, nameMaxBytes: nameMaxBytes,
		recipientsMax: recipientsMax, snippetLetters: snippetLetters, threadReferencesMax: threadReferencesMax,
		eventTextMaxBytes: eventTextMaxBytes,
	}, nil
}

// readFileCaps returns the bytes one attachment and one workspace keep as files, a workspace limit of zero for none.
func readFileCaps(deps sdk.Deps) (fileCaps, error) {
	env := deps.Env.Within("EMAIL_")
	attachmentMaxBytes, err := env.Count("ATTACHMENT_MAX_BYTES", defaultAttachmentMaxBytes)
	if err != nil {
		return fileCaps{}, err
	}
	workspaceMaxBytes, err := env.Count("WORKSPACE_MAX_BYTES", defaultWorkspaceMaxBytes, sdk.AllowZero())
	if err != nil {
		return fileCaps{}, err
	}
	return fileCaps{attachmentMaxBytes: attachmentMaxBytes, workspaceMaxBytes: workspaceMaxBytes}, nil
}

// readTimeLimits returns the thread window, how long a mail keeps failing or a clean up runs, and the sync window.
func readTimeLimits(deps sdk.Deps) (timeLimits, error) {
	env := deps.Env.Within("EMAIL_")
	threadWindow, err := env.Duration("THREAD_WINDOW", defaultThreadWindow)
	if err != nil {
		return timeLimits{}, err
	}
	retryWindow, err := env.Duration("RETRY_WINDOW", defaultRetryWindow)
	if err != nil {
		return timeLimits{}, err
	}
	cleanupTimeout, err := env.Duration("CLEANUP_TIMEOUT", defaultCleanupTimeout)
	if err != nil {
		return timeLimits{}, err
	}
	syncWindow, err := env.Duration("SYNC_WINDOW", defaultSyncWindow, sdk.AtMost(int64(maxSyncWindow)))
	if err != nil {
		return timeLimits{}, err
	}
	return timeLimits{
		threadWindow: threadWindow, retryWindow: retryWindow, cleanupTimeout: cleanupTimeout, syncWindow: syncWindow,
	}, nil
}

// readSweepSettings returns the pace of the loop that deletes the files no stored mail holds.
func readSweepSettings(deps sdk.Deps) (sweepSettings, error) {
	env := deps.Env.Within("EMAIL_")
	interval, err := env.Duration("SWEEP_INTERVAL", defaultSweepInterval)
	if err != nil {
		return sweepSettings{}, err
	}
	batch, err := env.Count("SWEEP_BATCH", defaultSweepBatch)
	if err != nil {
		return sweepSettings{}, err
	}
	budget, err := env.Duration("SWEEP_BUDGET", defaultSweepBudget)
	if err != nil {
		return sweepSettings{}, err
	}
	orphanAge, err := env.Duration("ORPHAN_AGE", defaultOrphanAge)
	if err != nil {
		return sweepSettings{}, err
	}
	return sweepSettings{interval: interval, batch: batch, budget: budget, orphanAge: orphanAge}, nil
}

// readGraphCaps returns what one graph request reads of the stored mail.
func readGraphCaps(deps sdk.Deps) (graphCaps, error) {
	env := deps.Env.Within("EMAIL_")
	bodiesPerRequest, err := env.Count("BODIES_PER_REQUEST", defaultBodiesPerRequest)
	if err != nil {
		return graphCaps{}, err
	}
	listsPerRequest, err := env.Count("LISTS_PER_REQUEST", defaultListsPerRequest)
	if err != nil {
		return graphCaps{}, err
	}
	return graphCaps{bodiesPerRequest: bodiesPerRequest, listsPerRequest: listsPerRequest}, nil
}

// readPollSettings returns the pace of the loop that reads the connected mailboxes.
func readPollSettings(deps sdk.Deps) (pollSettings, error) {
	env := deps.Env.Within("EMAIL_")
	interval, intervalErr := env.Duration("POLL_INTERVAL", defaultPollInterval)
	claimInterval, claimIntervalErr := env.Duration("POLL_CLAIM_INTERVAL", defaultPollClaimInterval)
	workers, workersErr := env.Count("POLL_WORKERS", defaultPollWorkers)
	batch, batchErr := env.Count("POLL_BATCH", defaultPollBatch, sdk.AtMost(maxPollBatch))
	budget, budgetErr := env.Duration("POLL_BUDGET", defaultPollBudget)
	lease, leaseErr := env.Duration("POLL_LEASE", defaultPollLease)
	if err := cmp.Or(intervalErr, claimIntervalErr, workersErr, batchErr, budgetErr, leaseErr); err != nil {
		return pollSettings{}, err
	}
	return pollSettings{
		interval: interval, claimInterval: claimInterval, workers: workers, batch: batch, budget: budget, lease: lease,
	}, nil
}

// readRetrySettings returns the longest waits after a failed read of a mailbox and the most tries of one mail.
func readRetrySettings(deps sdk.Deps) (retrySettings, error) {
	env := deps.Env.Within("EMAIL_")
	backoffMax, err := env.Duration("POLL_BACKOFF_MAX", defaultPollBackoffMax)
	if err != nil {
		return retrySettings{}, err
	}
	pauseMax, err := env.Duration("POLL_PAUSE_MAX", defaultPollPauseMax)
	if err != nil {
		return retrySettings{}, err
	}
	attemptsMax, err := env.Count("POLL_ATTEMPTS_MAX", defaultPollAttemptsMax)
	if err != nil {
		return retrySettings{}, err
	}
	return retrySettings{backoffMax: backoffMax, pauseMax: pauseMax, attemptsMax: attemptsMax}, nil
}

// readProviderSettings returns the timeouts of the calls to a mail provider and the addresses of Microsoft.
func readProviderSettings(deps sdk.Deps) (providerSettings, error) {
	env := deps.Env.Within("EMAIL_")
	timeout, err := env.Duration("PROVIDER_TIMEOUT", defaultProviderTimeout)
	if err != nil {
		return providerSettings{}, err
	}
	downloadTimeout, err := env.Duration("DOWNLOAD_TIMEOUT", defaultDownloadTimeout)
	if err != nil {
		return providerSettings{}, err
	}
	graphURL, err := sdk.Parse(env, "MICROSOFT_GRAPH_URL", defaultMicrosoftGraphURL, microsoft.ParseBaseURL)
	if err != nil {
		return providerSettings{}, err
	}
	loginURL, err := sdk.Parse(env, "MICROSOFT_LOGIN_URL", defaultMicrosoftLoginURL, microsoft.ParseBaseURL)
	if err != nil {
		return providerSettings{}, err
	}
	return providerSettings{
		timeout: timeout, downloadTimeout: downloadTimeout, microsoftGraphURL: graphURL, microsoftLoginURL: loginURL,
	}, nil
}

// checkPollTimes returns an error naming the first time of s that does not fit the others.
func checkPollTimes(deps sdk.Deps, s settings) error {
	key := deps.Env.Within("EMAIL_").Key
	switch {
	case s.provider.timeout > s.provider.downloadTimeout:
		return fmt.Errorf("%s: must not exceed %s %v, got %v",
			key("PROVIDER_TIMEOUT"), key("DOWNLOAD_TIMEOUT"), s.provider.downloadTimeout, s.provider.timeout)
	case s.poll.budget/2-s.provider.timeout < s.provider.downloadTimeout:
		return fmt.Errorf("%s: must be at least twice %s %v and %s %v together, got %v", key("POLL_BUDGET"),
			key("DOWNLOAD_TIMEOUT"), s.provider.downloadTimeout, key("PROVIDER_TIMEOUT"), s.provider.timeout,
			s.poll.budget)
	case s.poll.lease-s.poll.budget <= s.times.cleanupTimeout:
		return fmt.Errorf("%s: must stand above %s %v and %s %v together, got %v", key("POLL_LEASE"),
			key("POLL_BUDGET"), s.poll.budget, key("CLEANUP_TIMEOUT"), s.times.cleanupTimeout, s.poll.lease)
	case s.retry.backoffMax < s.poll.interval:
		return fmt.Errorf("%s: must be at least %s %v, got %v",
			key("POLL_BACKOFF_MAX"), key("POLL_INTERVAL"), s.poll.interval, s.retry.backoffMax)
	case s.retry.pauseMax < s.retry.backoffMax:
		return fmt.Errorf("%s: must be at least %s %v, got %v",
			key("POLL_PAUSE_MAX"), key("POLL_BACKOFF_MAX"), s.retry.backoffMax, s.retry.pauseMax)
	}
	return nil
}
