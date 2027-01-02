// SPDX-License-Identifier: AGPL-3.0-or-later

import { formatDate } from '@alphone/frontend-sdk'
import {
	HttpResponse,
	adminSession,
	delay,
	getAnnouncement,
	graphql,
	paging,
	renderPluginAt,
	server,
} from '@alphone/frontend-sdk/testing'
import type { HostedPlugin } from '@alphone/frontend-sdk/testing'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, expect, onTestFinished, test, vi } from 'vitest'

import {
	handlers,
	inboxPage,
	inboxThread,
	mailContents,
	mailInThread,
	quoteThreadId,
	quoteThreadMails,
	threadMail,
	threadPage,
} from '../handlers'
import type { PageVariables } from '../handlers'
import { plugin } from '../index'
import { threadQuery } from '../operations'

/** pageLoadLimits is how long a wait lasts for a page to draw its first cards. */
const pageLoadLimits = { timeout: 3000 }

/** FIRST_MAIL_AT is when the first of the numbered mails came, each later one an hour after the one before. */
const FIRST_MAIL_AT = Date.parse('2026-11-18T08:00:00Z')

beforeAll(() => Promise.all([import('../EmailInboxScreen'), import('../EmailThreadScreen')]))

beforeEach(() => {
	vi.setSystemTime('2026-11-20T12:00:00Z')
	server.use(...handlers)
})

afterEach(() => {
	vi.useRealTimers()
})

/**
 * Returns the id of a numbered mail.
 * @param place - The place of the mail in its thread, the first mail being 1.
 * @returns The id.
 */
function mailIdAt(place: number) {
	return `019f6a00-0000-7000-8000-${String(place).padStart(12, '0')}`
}

/**
 * Builds the mails of a thread, each from a sender named after its place.
 * @param count - How many mails the thread holds.
 * @returns The mails, the newest first.
 */
function numberedMails(count: number) {
	return Array.from({ length: count }, (_, index) => {
		const place = count - index
		return threadMail({
			id: mailIdAt(place),
			receivedAt: new Date(FIRST_MAIL_AT + (place - 1) * 3_600_000).toISOString(),
			from: { __typename: 'EmailAddress', name: `Sender ${place}`, email: `sender.${place}@example.com` },
		})
	})
}

/** ThreadServer is a thread the server answers with beside each page asked of it so far. */
interface ThreadServer {
	mails: ReturnType<typeof numberedMails>
	pagesAsked: PageVariables[]
}

/**
 * Serves a thread and the text of each of its mails.
 * @param mails - The mails of the thread, the newest first.
 * @param fields - The fields overriding a thread about a quote.
 * @returns The mails to change what the next read answers, beside each page asked for so far.
 */
function serveThread(mails: ReturnType<typeof numberedMails>, fields: Record<string, unknown> = {}): ThreadServer {
	const threadServer: ThreadServer = { mails, pagesAsked: [] }
	server.use(
		graphql.query('EmailThread', ({ variables }) => {
			threadServer.pagesAsked.push({ limit: variables.limit, offset: variables.offset })
			return HttpResponse.json(threadPage(threadServer.mails, variables as PageVariables & { id: string }, fields))
		}),
		graphql.query('EmailMail', ({ variables }) =>
			HttpResponse.json(mailInThread(quoteThreadId, mailContents(variables.mailId as string))),
		),
	)
	return threadServer
}

/** failedThreadAnswer is what the server answers when it cannot read the mail of a thread. */
const failedThreadAnswer = {
	data: { emailThread: null },
	errors: [{ message: 'internal error', path: ['emailThread', 'messages'] }],
}

/**
 * Opens a thread for a signed-in admin.
 * @param search - What the address holds after the thread's id.
 * @returns The hosted plugin.
 */
function openThread(search = '') {
	return renderPluginAt(plugin, `/email/threads/${quoteThreadId}${search}`, { session: adminSession })
}

/**
 * Leaves the page of a thread for the home page and opens the thread again.
 * @param router - The router of the hosted plugin.
 * @param changeAnswers - Changes what the server answers while the thread is off the screen.
 * @param mailIdToOpen - The mail the address names, none by default.
 */
async function reopenThread(router: HostedPlugin['router'], changeAnswers: () => void, mailIdToOpen?: string) {
	await act(() => router.navigate({ to: '/' }))
	await screen.findByText('Test host home')
	changeAnswers()
	await act(() => router.navigate({ to: `/email/threads/${quoteThreadId}`, search: { mail: mailIdToOpen } }))
}

/**
 * Returns the buttons of the cards on screen once the first one is drawn, from the top down.
 * @returns The buttons.
 */
async function cardButtons() {
	await screen.findAllByRole('heading', { level: 2, name: / ago$/ }, pageLoadLimits)
	return screen.getAllByRole('heading', { level: 2 }).map((heading) => within(heading).getByRole('button'))
}

/**
 * Returns the senders of the cards on screen, from the top down, an open card marked.
 * @returns The senders, each open one ending in the word open.
 */
async function shownCards() {
	const buttons = await cardButtons()
	return buttons.map((button) => {
		const sender = within(button).getByText(/^(Maria Perez|Info|Sender \d+)$/).textContent
		return button.getAttribute('aria-expanded') === 'true' ? `${sender}, open` : sender
	})
}

test('reads a thread from its first mail down to its newest one, which alone is open', async () => {
	serveThread(numberedMails(2))
	openThread()

	expect(await shownCards()).toEqual(['Sender 1', 'Sender 2, open'])
	expect(screen.queryByRole('button', { name: /older message/ })).not.toBeInTheDocument()
})

test('shows a thread of one mail as one open card', async () => {
	serveThread(numberedMails(1))
	openThread()

	expect(await shownCards()).toEqual(['Sender 1, open'])
})

test('titles the page by the subject, in the tab too', async () => {
	openThread()

	expect(
		await screen.findByRole('heading', { level: 1, name: 'Quote for the new lamp' }, pageLoadLimits),
	).toBeInTheDocument()
	await waitFor(() => expect(document.title).toBe('Quote for the new lamp ‹ Test host'))
})

test('speaks the subject of a thread opened from the inbox once it arrives, never the word Thread', async () => {
	const announcements: string[] = []
	const observer = new MutationObserver(() => announcements.push(getAnnouncement('assertive')))
	observer.observe(document.body, { childList: true, characterData: true, subtree: true })
	onTestFinished(() => observer.disconnect())
	server.use(
		graphql.query('EmailThread', async () => {
			await delay(200)
			return undefined
		}),
	)
	const { router } = renderPluginAt(plugin, '/email', { session: adminSession })
	await screen.findByRole('group', { name: 'Inbox' }, pageLoadLimits)

	await act(() => router.navigate({ to: `/email/threads/${quoteThreadId}` }))

	await waitFor(() => expect(getAnnouncement('assertive')).toBe('Quote for the new lamp'), pageLoadLimits)
	expect(announcements).not.toContain('Thread')
})

test('gives the page and its column of cards the classes their sheet lays them out by', async () => {
	openThread()

	const [firstCardButton] = await cardButtons()
	expect(firstCardButton.closest('.alphone-plugin-email-thread .alphone-plugin-email-thread__cards')).not.toBeNull()
})

test.each([
	{
		sender: 'a sender who gives no name',
		from: { __typename: 'EmailAddress', name: '', email: 'maria.perez@example.com' },
		cardName: 'maria.perez@example.com 2 days ago',
	},
	{ sender: 'no sender', from: null, cardName: '(no sender) 2 days ago' },
])('titles a thread with no subject, and the card of a mail from $sender', async ({ from, cardName }) => {
	serveThread([threadMail({ id: mailIdAt(1), receivedAt: '2026-11-18T12:00:00Z', from })], { subject: '' })
	openThread()

	expect((await cardButtons())[0]).toHaveAccessibleName(cardName)
	expect(screen.getByRole('heading', { level: 1, name: '(no subject)' })).toBeInTheDocument()
})

test('says under the title who started the thread and from when to when it runs', async () => {
	openThread()

	const [newestMail, , firstMail] = quoteThreadMails
	expect(
		await screen.findByText(
			`\u2068Maria Perez\u2069 · ${formatDate(firstMail.receivedAt)} to ${formatDate(newestMail.receivedAt)}`,
			{},
			pageLoadLimits,
		),
	).toBeInTheDocument()
})

test('says one date for a thread that starts and ends on one day', async () => {
	serveThread(numberedMails(2))
	openThread()

	expect(
		await screen.findByText(`\u2068Sender 1\u2069 · ${formatDate(new Date(FIRST_MAIL_AT))}`, {}, pageLoadLimits),
	).toBeInTheDocument()
})

test('leads back to the inbox from a crumb that is never the current page', async () => {
	openThread()
	await cardButtons()

	const breadcrumbs = screen.getByRole('navigation', { name: 'Breadcrumbs' })
	const inboxLink = within(breadcrumbs).getByRole('link', { name: 'Email' })
	expect(inboxLink).toHaveAttribute('href', '/email')
	expect(inboxLink).not.toHaveAttribute('aria-current')
})

test('folds the mails between the first and the newest one, and unfolds them with the focus on the first', async () => {
	const user = userEvent.setup()
	openThread()

	expect(await shownCards()).toEqual(['Maria Perez', 'Maria Perez, open'])
	await user.click(screen.getByRole('button', { name: '1 older message' }))

	expect(await shownCards()).toEqual(['Maria Perez', 'Info', 'Maria Perez, open'])
	expect((await cardButtons())[1]).toHaveFocus()
	expect(screen.queryByRole('button', { name: /older message/ })).not.toBeInTheDocument()
})

test('reads the first mail of a thread longer than a page apart, and counts every mail it folds', async () => {
	paging([2], 2)
	const threadServer = serveThread(numberedMails(6))
	openThread()

	expect(await shownCards()).toEqual(['Sender 1', 'Sender 6, open'])
	expect(screen.getByRole('button', { name: '4 older messages' })).toBeInTheDocument()
	expect(screen.getByText(/^\u2068Sender 1\u2069 · /)).toBeInTheDocument()
	expect(threadServer.pagesAsked).toEqual([
		{ limit: 2, offset: undefined },
		{ limit: 1, offset: 5 },
	])
})

test('reads the pages between on a press each, the focus on the button and then on the oldest mail', async () => {
	paging([2], 2)
	const user = userEvent.setup()
	serveThread(numberedMails(6))
	openThread()
	await user.click(await screen.findByRole('button', { name: '4 older messages' }, pageLoadLimits))

	const readMoreButton = screen.getByRole('button', { name: 'Show older messages' })
	expect(await shownCards()).toEqual(['Sender 1', 'Sender 5', 'Sender 6, open'])
	expect(readMoreButton).toHaveFocus()

	await user.click(readMoreButton)
	await waitFor(async () =>
		expect(await shownCards()).toEqual(['Sender 1', 'Sender 3', 'Sender 4', 'Sender 5', 'Sender 6, open']),
	)
	expect(readMoreButton).toHaveFocus()

	await user.click(readMoreButton)
	await waitFor(async () =>
		expect(await shownCards()).toEqual([
			'Sender 1',
			'Sender 2',
			'Sender 3',
			'Sender 4',
			'Sender 5',
			'Sender 6, open',
		]),
	)
	expect(readMoreButton).not.toBeInTheDocument()
	expect((await cardButtons())[1]).toHaveFocus()
})

test('offers no older mail when only the first one is unread, since the page shows it already', async () => {
	paging([2], 2)
	const user = userEvent.setup()
	serveThread(numberedMails(3))
	openThread()

	await user.click(await screen.findByRole('button', { name: '1 older message' }, pageLoadLimits))

	expect(await shownCards()).toEqual(['Sender 1', 'Sender 2', 'Sender 3, open'])
	expect(screen.queryByRole('button', { name: 'Show older messages' })).not.toBeInTheDocument()
})

test('keeps the cards under a notice when older mail cannot be read, until another press reads it', async () => {
	paging([2], 2)
	const user = userEvent.setup()
	const threadServer = serveThread(numberedMails(6))
	openThread()
	await user.click(await screen.findByRole('button', { name: '4 older messages' }, pageLoadLimits))
	server.use(graphql.query('EmailThread', () => HttpResponse.json(failedThreadAnswer)))

	await user.click(screen.getByRole('button', { name: 'Show older messages' }))

	const failure = await screen.findByRole('alert')
	expect(failure).toHaveTextContent('Mail could not be loaded.')
	expect(await shownCards()).toEqual(['Sender 1', 'Sender 5', 'Sender 6, open'])
	expect(failure.compareDocumentPosition((await cardButtons())[0])).toBe(Node.DOCUMENT_POSITION_FOLLOWING)

	await user.click(screen.getByRole('button', { name: 'Show older messages' }))

	await waitFor(() => expect(failure).not.toBeInTheDocument())
	expect(await screen.findByRole('alert')).toHaveTextContent('Mail could not be loaded.')

	serveThread(threadServer.mails)
	await user.click(screen.getByRole('button', { name: 'Show older messages' }))

	await waitFor(async () =>
		expect(await shownCards()).toEqual(['Sender 1', 'Sender 3', 'Sender 4', 'Sender 5', 'Sender 6, open']),
	)
	expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('keeps the cards under a notice when a refresh cannot read the thread', async () => {
	paging([2], 2)
	serveThread(numberedMails(4))
	const { graph } = openThread()
	expect(await shownCards()).toEqual(['Sender 1', 'Sender 4, open'])

	server.use(graphql.query('EmailThread', () => HttpResponse.json(failedThreadAnswer)))
	graph.refetch(['EmailThread'])

	expect(await screen.findByRole('alert')).toHaveTextContent('Mail could not be loaded.')
	expect(await shownCards()).toEqual(['Sender 1', 'Sender 4, open'])
})

test('says that a thread is gone once a refresh finds it deleted', async () => {
	serveThread(numberedMails(2))
	const { graph } = openThread()
	expect(await shownCards()).toEqual(['Sender 1', 'Sender 2, open'])

	server.use(graphql.query('EmailThread', () => HttpResponse.json({ data: { emailThread: null } })))
	graph.refetch(['EmailThread'])

	expect(await screen.findByRole('heading', { level: 2, name: 'This thread could not be found' })).toBeInTheDocument()
	expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('says that a thread is gone when a press for older mail finds it deleted', async () => {
	paging([2], 2)
	const user = userEvent.setup()
	serveThread(numberedMails(6))
	openThread()
	await user.click(await screen.findByRole('button', { name: '4 older messages' }, pageLoadLimits))
	server.use(graphql.query('EmailThread', () => HttpResponse.json({ data: { emailThread: null } })))

	await user.click(screen.getByRole('button', { name: 'Show older messages' }))

	expect(await screen.findByRole('heading', { level: 2, name: 'This thread could not be found' })).toBeInTheDocument()
	expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('shows the one mail left when a press for older mail finds the others deleted', async () => {
	paging([2], 2)
	const user = userEvent.setup()
	const threadServer = serveThread(numberedMails(6))
	openThread()
	await user.click(await screen.findByRole('button', { name: '4 older messages' }, pageLoadLimits))
	threadServer.mails = numberedMails(6).slice(0, 1)

	await user.click(screen.getByRole('button', { name: 'Show older messages' }))

	await waitFor(async () => expect(await shownCards()).toEqual(['Sender 6, open']))
	expect((await cardButtons())[0]).toHaveFocus()
})

test('keeps the page while the first mail is read again after a new one came', async () => {
	paging([2], 2)
	const user = userEvent.setup()
	const threadServer = serveThread(numberedMails(5))
	openThread()
	await user.click(await screen.findByRole('button', { name: '3 older messages' }, pageLoadLimits))

	threadServer.mails = numberedMails(6)
	server.use(
		graphql.query('EmailThread', ({ variables }) =>
			variables.offset === 5
				? delay('infinite')
				: HttpResponse.json(threadPage(threadServer.mails, variables as PageVariables & { id: string })),
		),
	)
	await user.click(screen.getByRole('button', { name: 'Show older messages' }))

	await waitFor(async () => expect((await shownCards()).at(-1)).toBe('Sender 6, open'))
	expect((await shownCards()).at(0)).toBe('Sender 1')
	expect(screen.queryByText('Loading thread…')).not.toBeInTheDocument()
})

test('keeps the first card when a refresh answers the place of the first mail with another one', async () => {
	paging([2], 2)
	const threadServer = serveThread(numberedMails(4))
	const { graph } = openThread()
	expect(await shownCards()).toEqual(['Sender 1', 'Sender 4, open'])

	threadServer.mails = numberedMails(5)
	const firstCards: string[] = []
	const observer = new MutationObserver(() => {
		firstCards.push(screen.queryAllByRole('heading', { level: 2 }).at(0)?.textContent ?? '')
	})
	observer.observe(document.body, { childList: true, subtree: true, characterData: true })
	onTestFinished(() => observer.disconnect())
	graph.refetch(['EmailThread'])

	expect(await screen.findByRole('button', { name: '3 older messages' })).toBeInTheDocument()
	await waitFor(() => expect(threadServer.pagesAsked).toContainEqual({ limit: 1, offset: 4 }))
	expect(firstCards.filter((card) => !card.includes('Sender 1'))).toEqual([])
})

test.each([
	{ change: 'arrives', countAfterFirstRead: 6 },
	{ change: 'is deleted', countAfterFirstRead: 4 },
])('opens a long thread on its first mail when a mail $change between its first two reads', async ({
	countAfterFirstRead,
}) => {
	paging([2], 2)
	let mails = numberedMails(5)
	server.use(
		graphql.query('EmailThread', ({ variables }) => {
			const answer = threadPage(mails, variables as PageVariables & { id: string })
			mails = numberedMails(countAfterFirstRead)
			return HttpResponse.json(answer)
		}),
	)
	openThread()

	expect((await shownCards()).at(0)).toBe('Sender 1')
})

test('waits for the settings with the page chrome on screen, asking for no mail before they answer', async () => {
	server.use(graphql.query('AdminSettings', () => delay('infinite')))
	const threadServer = serveThread(numberedMails(2))
	openThread()

	const status = await screen.findByText('Loading thread…', {}, pageLoadLimits)
	expect(status.closest('.godmin-loading-screen')).not.toBeNull()
	expect(screen.getByRole('heading', { level: 1, name: 'Thread' })).toBeInTheDocument()
	expect(screen.getByRole('navigation', { name: 'Breadcrumbs' })).toBeInTheDocument()
	expect(threadServer.pagesAsked).toEqual([])
})

test.each([
	{ unansweredRead: 'the thread', limitNeverAnswered: 2 },
	{ unansweredRead: 'the first mail of a thread longer than a page', limitNeverAnswered: 1 },
])('shows no card while it waits for $unansweredRead', async ({ limitNeverAnswered }) => {
	paging([2], 2)
	const askedLimits: unknown[] = []
	server.use(
		graphql.query('EmailThread', ({ variables }) => {
			askedLimits.push(variables.limit)
			return variables.limit === limitNeverAnswered
				? delay('infinite')
				: HttpResponse.json(threadPage(numberedMails(5), variables as PageVariables & { id: string }))
		}),
	)
	openThread()

	await waitFor(() => expect(askedLimits).toContain(limitNeverAnswered), pageLoadLimits)
	expect(screen.getByText('Loading thread…')).toBeInTheDocument()
	expect(screen.queryAllByRole('heading', { level: 2 })).toEqual([])
})

test('sends no limit when the settings cannot be read', async () => {
	server.use(
		graphql.query('AdminSettings', () => HttpResponse.json({ data: null, errors: [{ message: 'no settings' }] })),
	)
	const threadServer = serveThread(numberedMails(2))
	openThread()

	expect(await shownCards()).toEqual(['Sender 1', 'Sender 2, open'])
	expect(threadServer.pagesAsked).toEqual([{ limit: undefined, offset: undefined }])
})

test('says when a thread is not there, under a title that names the kind of page', async () => {
	server.use(graphql.query('EmailThread', () => HttpResponse.json({ data: { emailThread: null } })))
	openThread()

	expect(
		await screen.findByRole('heading', { level: 2, name: 'This thread could not be found' }, pageLoadLimits),
	).toBeInTheDocument()
	expect(screen.getByText('It was deleted, or it joined another thread.')).toBeInTheDocument()
	expect(screen.getByRole('heading', { level: 1, name: 'Thread' })).toBeInTheDocument()
	expect(
		within(screen.getByRole('navigation', { name: 'Breadcrumbs' })).getByRole('link', { name: 'Email' }),
	).toBeInTheDocument()
})

test('says when a thread could not be read, never that it is not there', async () => {
	server.use(graphql.query('EmailThread', () => HttpResponse.json(failedThreadAnswer)))
	openThread()

	expect(await screen.findByRole('alert', {}, pageLoadLimits)).toHaveTextContent('Mail could not be loaded.')
	expect(screen.queryByText('This thread could not be found')).not.toBeInTheDocument()
})

test('says when the first mail of a long thread could not be read', async () => {
	paging([2], 2)
	const threadServer = serveThread(numberedMails(5))
	server.use(
		graphql.query('EmailThread', ({ variables }) =>
			variables.limit === 1
				? HttpResponse.json(failedThreadAnswer)
				: HttpResponse.json(threadPage(threadServer.mails, variables as PageVariables & { id: string })),
		),
	)
	openThread()

	expect(await screen.findByRole('alert', {}, pageLoadLimits)).toHaveTextContent('Mail could not be loaded.')
	expect(screen.queryByText('Loading thread…')).not.toBeInTheDocument()
})

test('opens on the mail the address names, unfolding the mails around it and leaving the newest one open', async () => {
	serveThread(numberedMails(4))
	openThread(`?mail=${mailIdAt(3)}`)

	expect(await shownCards()).toEqual(['Sender 1', 'Sender 2', 'Sender 3, open', 'Sender 4, open'])
	expect((await cardButtons())[2]).toHaveFocus()
})

test('keeps the fold when the address names the first mail, which stands outside it', async () => {
	serveThread(numberedMails(4))
	openThread(`?mail=${mailIdAt(1)}`)

	expect(await shownCards()).toEqual(['Sender 1, open', 'Sender 4, open'])
	expect((await cardButtons())[0]).toHaveFocus()
})

test.each([
	{ namedMail: 'a mail that came since', place: 3 },
	{ namedMail: 'the mail that was the newest then', place: 2 },
])('opens a thread read before on $namedMail, whatever the last visit left folded', async ({ place }) => {
	const threadServer = serveThread(numberedMails(2))
	const { router } = openThread()
	expect(await shownCards()).toEqual(['Sender 1', 'Sender 2, open'])

	await reopenThread(router, () => (threadServer.mails = numberedMails(4)), mailIdAt(place))

	await waitFor(async () => expect((await shownCards()).at(-1)).toBe('Sender 4, open'))
	const cards = await shownCards()
	expect(cards).toHaveLength(4)
	expect(cards[place - 1]).toBe(`Sender ${place}, open`)
	expect((await cardButtons())[place - 1]).toHaveFocus()
})

test('shows the first mail once when it is read apart before the page of a thread read before is', async () => {
	serveThread(numberedMails(3))
	const { graph, router } = openThread()
	await cardButtons()
	const grownThread = numberedMails(4)
	server.use(
		graphql.query('EmailInbox', () =>
			HttpResponse.json(inboxPage([inboxThread(quoteThreadId, 'Quote for the new lamp', { messageCount: 4 })], {})),
		),
		graphql.query('EmailThread', ({ variables }) =>
			variables.limit === 1
				? HttpResponse.json(threadPage(grownThread, variables as PageVariables & { id: string }))
				: delay('infinite'),
		),
	)
	await act(() => router.navigate({ to: '/email' }))
	await screen.findByRole('cell', { name: '4' }, pageLoadLimits)

	await act(() =>
		router.navigate({ to: `/email/threads/${quoteThreadId}`, search: { mail: mailIdAt(2) } }),
	)
	const firstMailVariables = { id: quoteThreadId, limit: 1, offset: 3 }
	await waitFor(() => {
		const cachedResult = graph.client.readQuery(threadQuery, firstMailVariables, { requestPolicy: 'cache-only' })
		expect(cachedResult?.data?.emailThread?.messages).toHaveLength(1)
	})
	await act(async () => {})

	expect(await shownCards()).toEqual(['Sender 1', 'Sender 2, open', 'Sender 3, open'])
})

test.each([
	{ firstMailRead: 'is on its way', isAnswered: false },
	{ firstMailRead: 'could not be read', isAnswered: true },
])('keeps the cards of a thread that outgrew its page while its first mail $firstMailRead', async ({ isAnswered }) => {
	paging([2], 2)
	serveThread(numberedMails(2))
	const { graph, router } = openThread()
	expect(await shownCards()).toEqual(['Sender 1', 'Sender 2, open'])

	await reopenThread(router, () =>
		server.use(
			graphql.query('EmailThread', ({ variables }) => {
				if (variables.limit !== 1) {
					return HttpResponse.json(threadPage(numberedMails(3), variables as PageVariables & { id: string }))
				}
				return isAnswered ? HttpResponse.json(failedThreadAnswer) : delay('infinite')
			}),
		),
	)

	expect(await screen.findByRole('button', { name: '1 older message' }, pageLoadLimits)).toBeInTheDocument()
	if (isAnswered) {
		const firstMailVariables = { id: quoteThreadId, limit: 1, offset: 2 }
		const answer = await act(() =>
			graph.client.query(threadQuery, firstMailVariables, { requestPolicy: 'network-only' }).toPromise(),
		)
		expect(answer.error).toBeDefined()
	}
	expect(await shownCards()).toEqual(['Sender 1', 'Sender 3, open'])
	expect(screen.queryByText('Loading thread…')).not.toBeInTheDocument()
	expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('keeps the focus on the button when its press reads the mail the address names', async () => {
	paging([2], 2)
	const user = userEvent.setup()
	serveThread(numberedMails(10))
	openThread(`?mail=${mailIdAt(7)}`)
	await user.click(await screen.findByRole('button', { name: '8 older messages' }, pageLoadLimits))
	const readMoreButton = screen.getByRole('button', { name: 'Show older messages' })

	await user.click(readMoreButton)

	await waitFor(async () =>
		expect(await shownCards()).toEqual(['Sender 1', 'Sender 7, open', 'Sender 8', 'Sender 9', 'Sender 10, open']),
	)
	expect(readMoreButton).toHaveFocus()
})

test('opens a thread as from the inbox when the address names a mail it has not read', async () => {
	paging([2], 2)
	serveThread(numberedMails(6))
	openThread(`?mail=${mailIdAt(3)}`)

	expect(await shownCards()).toEqual(['Sender 1', 'Sender 6, open'])
	expect(screen.getByRole('button', { name: '4 older messages' })).toBeInTheDocument()
})
