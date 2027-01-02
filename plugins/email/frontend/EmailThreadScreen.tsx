// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	ListEmpty,
	LoadMore,
	LoadingScreen,
	MoreItemsSeparator,
	PageBreadcrumb,
	PageBreadcrumbs,
	PageScreen,
	Stack,
	__,
	_n,
	_x,
	envelope,
	formatDate,
	formatNumber,
	sprintf,
} from '@alphone/frontend-sdk'
import { Link, useParams, useSearch } from '@tanstack/react-router'
import { Fragment, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import './email.css'
import type { MailSummaryFragment } from './gql/graphql'
import { MailCard } from './MailCard'
import { MailLoadFailure } from './MailLoadFailure'
import { useThread } from './useThread'
import type { Thread, ThreadPages } from './useThread'
import { senderOf, subjectOf } from './words'

/**
 * Renders the thread named in the route path, open on the mail the address names.
 * @returns The thread screen.
 */
export function EmailThreadRouteScreen() {
	const { threadId } = useParams({ from: '/email/threads/$threadId' })
	const { mail } = useSearch({ from: '/email/threads/$threadId' })
	return <EmailThreadScreen key={threadId} threadId={threadId} mailIdToOpen={mail} />
}

/**
 * Renders the link back to the inbox.
 * @returns The breadcrumbs of a thread page.
 */
function ThreadBreadcrumbs() {
	return (
		<PageBreadcrumbs label={__('Breadcrumbs', 'alphone-email')}>
			<PageBreadcrumb render={<Link to="/email" activeOptions={{ exact: true }} />}>
				{_x('Email', 'admin section', 'alphone-email')}
			</PageBreadcrumb>
		</PageBreadcrumbs>
	)
}

/**
 * Renders the page of a thread nothing is known of, titled by the kind of page.
 * @param props - What the page shows.
 * @returns The page.
 */
function UnloadedThread({ children }: { children: ReactNode }) {
	return (
		<PageScreen title={__('Thread', 'alphone-email')} breadcrumbs={<ThreadBreadcrumbs />}>
			{children}
		</PageScreen>
	)
}

/**
 * Returns a text to put in a sentence, its writing direction kept from the words around it.
 * @param text - The text.
 * @returns The text between the two marks that isolate it.
 */
function isolatedText(text: string): string {
	return `\u2068${text}\u2069`
}

/**
 * Returns the line under the title of a thread: who started it and the days it runs over.
 * @param senderName - The name of the sender of its first mail.
 * @param thread - The thread.
 * @returns The line, with one date for a thread that starts and ends on one day.
 */
function senderAndDates(senderName: string, thread: Thread): string {
	const sender = isolatedText(senderName)
	const firstDate = formatDate(thread.firstMessageAt)
	const lastDate = formatDate(thread.lastMessageAt)
	if (firstDate === lastDate) {
		return sprintf(__('%(sender)s · %(date)s', 'alphone-email'), { sender, date: firstDate })
	}
	return sprintf(__('%(sender)s · %(firstDate)s to %(lastDate)s', 'alphone-email'), { sender, firstDate, lastDate })
}

/** MiddleMailsControlProps holds what stands for the mails between the first and the newest one. */
interface MiddleMailsControlProps {
	/** mailCount is how many mails stand between the first and the newest one. */
	mailCount: number
	/** isUnfolded tells whether the page shows the ones read so far. */
	isUnfolded: boolean
	/** hasMailToLoad tells whether some of them are not loaded yet. */
	hasMailToLoad: boolean
	pages: ThreadPages
	onUnfold: () => void
}

/**
 * Renders the button that shows the mails between the first and the newest one, then the one that reads more of them.
 * @param props - The mails between, whether they show, and the pages read so far.
 * @returns The button, or nothing when every mail shows.
 */
function MiddleMailsControl({ mailCount, isUnfolded, hasMailToLoad, pages, onUnfold }: MiddleMailsControlProps) {
	if (mailCount < 1) {
		return null
	}
	if (!isUnfolded) {
		return (
			<MoreItemsSeparator onClick={onUnfold}>
				{sprintf(
					_n('%s older message', '%s older messages', mailCount, 'alphone-email'),
					formatNumber(mailCount),
				)}
			</MoreItemsSeparator>
		)
	}
	if (!hasMailToLoad) {
		return null
	}
	return (
		<Stack direction="row" justify="center">
			<LoadMore query={pages}>{__('Show older messages', 'alphone-email')}</LoadMore>
		</Stack>
	)
}

/** ThreadCardsProps holds the mails a thread page draws as cards. */
interface ThreadCardsProps {
	thread: Thread
	/** mails are the mails read so far, the oldest first. */
	mails: MailSummaryFragment[]
	pages: ThreadPages
	/** mailIdToOpen names a mail that starts open with the focus on it, none for the newest one alone. */
	mailIdToOpen: string | undefined
}

/**
 * Moves the focus to what follows the first mail, or to that mail when it is alone, once the button pressed is gone.
 * @param isUnfolded - Whether the page shows the mails between the first and the newest one.
 * @param hasMailToLoad - Whether some of them are not loaded yet.
 * @returns The ref of the column of cards.
 */
function useFocusOnMiddleMails(isUnfolded: boolean, hasMailToLoad: boolean) {
	const cardsRef = useRef<HTMLDivElement>(null)
	useEffect(() => {
		if (isUnfolded && document.activeElement === document.body) {
			const columnChildren = cardsRef.current?.children
			const childToFocus = columnChildren?.[1] ?? columnChildren?.[0]
			childToFocus?.querySelector<HTMLElement>('button, [role="button"]')?.focus()
		}
	}, [isUnfolded, hasMailToLoad])
	return cardsRef
}

/**
 * Renders the mails of a thread as cards, the oldest at the top, those between the first and the newest one folded.
 * @param props - The thread, its mails and the mail to open.
 * @returns The column of cards.
 */
function ThreadCards({ thread, mails, pages, mailIdToOpen }: ThreadCardsProps) {
	const newestMailId = mails[mails.length - 1].id
	const [hasReaderUnfolded, setHasReaderUnfolded] = useState(false)
	const isUnfolded = hasReaderUnfolded || mails.slice(1, -1).some((mail) => mail.id === mailIdToOpen)
	const hasMailToLoad = pages.hasNextPage && mails.length < thread.messageCount
	const cardsRef = useFocusOnMiddleMails(isUnfolded, hasMailToLoad)
	const shownMails = isUnfolded ? mails : [...new Set([mails[0], mails[mails.length - 1]])]
	return (
		<Stack ref={cardsRef} direction="column" gap="lg" className="alphone-plugin-email-thread__cards">
			{shownMails.map((mail, index) => (
				<Fragment key={mail.id}>
					<MailCard
						threadId={thread.id}
						mail={mail}
						isOpenAtFirst={mail.id === newestMailId || mail.id === mailIdToOpen}
						isFocusedAtFirst={mail.id === mailIdToOpen && !hasReaderUnfolded}
					/>
					{index === 0 ? (
						<MiddleMailsControl
							mailCount={thread.messageCount - 2}
							isUnfolded={isUnfolded}
							hasMailToLoad={hasMailToLoad}
							pages={pages}
							onUnfold={() => setHasReaderUnfolded(true)}
						/>
					) : null}
				</Fragment>
			))}
		</Stack>
	)
}

/** EmailThreadScreenProps names the thread a page shows. */
interface EmailThreadScreenProps {
	threadId: string
	/** mailIdToOpen names a mail that starts open with the focus on it, none for the newest one alone. */
	mailIdToOpen?: string
}

/**
 * Renders one thread as a page: its subject, who started it and when, and its mails from the first to the newest.
 * @param props - The thread and the mail to open.
 * @returns The thread's page, or what stands in for it while it loads, after it failed to load or when it is gone.
 */
export function EmailThreadScreen({ threadId, mailIdToOpen }: EmailThreadScreenProps) {
	const { thread, mails, pages, isPending, hasFailedToLoad } = useThread(threadId)
	if (isPending) {
		return (
			<UnloadedThread>
				<LoadingScreen label={__('Loading thread…', 'alphone-email')} />
			</UnloadedThread>
		)
	}
	if (hasFailedToLoad) {
		return (
			<UnloadedThread>
				<MailLoadFailure />
			</UnloadedThread>
		)
	}
	if (thread === undefined) {
		return (
			<UnloadedThread>
				<ListEmpty
					icon={envelope}
					title={__('This thread could not be found', 'alphone-email')}
					description={__('It was deleted, or it joined another thread.', 'alphone-email')}
				/>
			</UnloadedThread>
		)
	}
	return (
		<PageScreen
			className="alphone-plugin-email-thread"
			title={subjectOf(thread)}
			subtitle={senderAndDates(senderOf(mails[0]), thread)}
			breadcrumbs={<ThreadBreadcrumbs />}
		>
			{pages.isError ? <MailLoadFailure /> : null}
			<ThreadCards thread={thread} mails={mails} pages={pages} mailIdToOpen={mailIdToOpen} />
		</PageScreen>
	)
}
