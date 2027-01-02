// SPDX-License-Identifier: AGPL-3.0-or-later

import { useAdminSettings, useGraphQuery, useLastAnswer, useOffsetPages } from '@alphone/frontend-sdk'
import type { ConnectionResult } from '@alphone/frontend-sdk'

import type { EmailThreadQuery, MailSummaryFragment } from './gql/graphql'
import { threadQuery } from './operations'

/** Thread is a thread as its document selects it. */
export type Thread = NonNullable<EmailThreadQuery['emailThread']>

/** ThreadPages are the pages of the mail of a thread read so far, the newest first, beside their document. */
export type ThreadPages = ConnectionResult<MailSummaryFragment, EmailThreadQuery>

/** ThreadRead is a thread as far as it is read. */
export interface ThreadRead {
	/** thread is absent until it is read and when there is none. */
	thread: Thread | undefined
	/** mails are the mails read so far, the oldest first, starting with the first mail of the thread. */
	mails: MailSummaryFragment[]
	pages: ThreadPages
	/** isPending tells that the thread or its first mail is still on its way. */
	isPending: boolean
	/** hasFailedToLoad tells that a read failed before the thread and its first mail were there to show. */
	hasFailedToLoad: boolean
}

/** FirstMailRead is the first mail of a thread as far as it is read apart from the pages. */
interface FirstMailRead {
	/** mail is absent until it is read, and while the pages hold it. */
	mail?: MailSummaryFragment
	isPending: boolean
	hasFailedToLoad: boolean
}

/**
 * Reads a thread, its newest mails a page at a time and its first mail apart until the pages reach it.
 * @param threadId - The thread's id.
 * @returns The thread as far as it is read.
 */
export function useThread(threadId: string): ThreadRead {
	const pages = useThreadPages(threadId)
	const firstMail = useFirstMail(threadId, pages)
	const oldestFirst = [...pages.rows].reverse()
	return {
		thread: (pages.rows.length > 0 && pages.data?.emailThread) || undefined,
		mails: firstMail.mail === undefined ? oldestFirst : [firstMail.mail, ...oldestFirst],
		pages,
		isPending: pages.isPending || firstMail.isPending,
		hasFailedToLoad: firstMail.hasFailedToLoad || hasNoMailToShow(pages),
	}
}

/**
 * Reports whether the pages hold no mail because a read failed, not because the thread is gone.
 * @param pages - The pages read so far.
 * @returns Whether they do.
 */
function hasNoMailToShow(pages: ThreadPages): boolean {
	return pages.isError && pages.rows.length === 0 && pages.data?.emailThread !== null
}

/**
 * Reads the mail of a thread a page at a time, in the page size the admin settings name.
 * @param threadId - The thread's id.
 * @returns The pages, still pending while the settings are.
 */
function useThreadPages(threadId: string): ThreadPages {
	const { settings, failed } = useAdminSettings()
	const isWaitingForSettings = settings === undefined && !failed
	const pages = useOffsetPages({
		query: threadQuery,
		variables: { id: threadId, limit: settings?.listPageSize },
		select: ({ emailThread }) => emailThread && { items: emailThread.messages, total: emailThread.messageCount },
		pause: isWaitingForSettings,
	})
	return { ...pages, isPending: isWaitingForSettings || pages.isPending }
}

/**
 * Reads the first mail of a thread apart while the pages read so far have not reached it.
 * @param threadId - The thread's id.
 * @param pages - The pages read so far.
 * @returns The first mail unless the pages hold it, the last one known staying while it is read again.
 */
function useFirstMail(threadId: string, pages: ThreadPages): FirstMailRead {
	const [firstMailResult] = useGraphQuery({
		query: threadQuery,
		variables: { id: threadId, limit: 1, offset: firstMailOffset(pages) },
		pause: !pages.hasNextPage,
		requestPolicy: 'cache-and-network',
	})
	const mail = useLastAnswer(
		pages.hasNextPage
			? firstMailIn(firstMailResult.data, firstMailResult.operation?.variables.offset)
			: pages.rows.at(-1),
	)
	if (!pages.hasNextPage || pages.rows.some((row) => row.id === mail?.id)) {
		return { isPending: false, hasFailedToLoad: false }
	}
	const hasFailed = firstMailResult.error !== undefined
	return { mail, isPending: mail === undefined && !hasFailed, hasFailedToLoad: mail === undefined && hasFailed }
}

/**
 * Returns the offset the first mail of a thread is read at, the newest mail being at 0.
 * @param pages - The pages read so far.
 * @returns The offset, 0 until the thread is read.
 */
function firstMailOffset(pages: ThreadPages): number {
	return (pages.data?.emailThread?.messageCount ?? 1) - 1
}

/**
 * Returns the first mail of a thread from the data a read of its last offset brought.
 * @param data - The data, absent until it arrives.
 * @param offset - The offset the read asked for.
 * @returns The mail, or nothing when the count in the data puts another mail at that offset.
 */
function firstMailIn(data: EmailThreadQuery | undefined, offset: unknown): MailSummaryFragment | undefined {
	const thread = data?.emailThread
	return thread?.messageCount === Number(offset) + 1 ? thread.messages[0] : undefined
}
