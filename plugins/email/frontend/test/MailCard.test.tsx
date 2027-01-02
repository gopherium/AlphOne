// SPDX-License-Identifier: AGPL-3.0-or-later

import { GraphProvider } from '@alphone/frontend-sdk'
import type { GraphClient } from '@alphone/frontend-sdk'
import { HttpResponse, delay, fakeGraphClient, graphql, server } from '@alphone/frontend-sdk/testing'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import type { MailSummaryFragment } from '../gql/graphql'
import { handlers, mailContents, mailFile, mailInThread, quoteThreadId, threadMail } from '../handlers'
import { plugin } from '../index'
import { MailCard } from '../MailCard'
import { mailQuery } from '../operations'

/** MAIL_ID is the id of the mail the tests render. */
const MAIL_ID = '019f6a00-0000-7000-8000-000000000205'

/** MAIL_TEXT is the text of the mail the tests render. */
const MAIL_TEXT = 'Could you send me a quote for the new wicker lamp?'

beforeEach(() => {
	vi.setSystemTime('2026-11-20T12:00:00Z')
})

afterEach(() => {
	vi.useRealTimers()
})

/**
 * Serves one mail to every card that asks for it.
 * @param fields - The fields overriding a whole mail with no file.
 * @returns The ids of the mails asked for so far.
 */
function serveMail(fields: Record<string, unknown> = {}) {
	const mailIds: unknown[] = []
	server.use(
		graphql.query('EmailMail', ({ variables }) => {
			mailIds.push(variables.mailId)
			return HttpResponse.json(mailInThread(quoteThreadId, mailContents(MAIL_ID, fields)))
		}),
	)
	return mailIds
}

/** CardOptions are what a test changes about the card it renders. */
interface CardOptions {
	/** fields override a whole inbound mail from Maria Perez received two days ago. */
	fields?: Record<string, unknown>
	isOpenAtFirst?: boolean
	isFocusedAtFirst?: boolean
	/** graph is the client the card reads with, a new one when absent. */
	graph?: GraphClient
}

/**
 * Renders the card of one mail.
 * @param options - What the test changes about it.
 * @returns The rendered view beside the button of the card.
 */
function renderCard({ fields, isOpenAtFirst = true, isFocusedAtFirst, graph }: CardOptions = {}) {
	const mail = threadMail({
		id: MAIL_ID,
		receivedAt: '2026-11-18T12:00:00Z',
		...fields,
	}) as unknown as MailSummaryFragment
	const view = render(
		<GraphProvider graph={graph ?? fakeGraphClient([plugin]).graph}>
			<MailCard threadId={quoteThreadId} mail={mail} isOpenAtFirst={isOpenAtFirst} isFocusedAtFirst={isFocusedAtFirst} />
		</GraphProvider>,
	)
	return { ...view, cardButton: within(screen.getByRole('heading', { level: 2 })).getByRole('button') }
}

test('names a card by who wrote the mail and how long ago it came', () => {
	serveMail()

	const { cardButton } = renderCard()

	expect(cardButton).toHaveAccessibleName('Maria Perez 2 days ago')
	expect(within(cardButton).getByText('2 days ago')).toHaveAttribute('datetime', '2026-11-18T12:00:00Z')
	expect(within(cardButton).queryAllByRole('link')).toEqual([])
})

test('describes a closed card by its badges and the start of its text, an open one by its badges alone', async () => {
	const user = userEvent.setup()
	serveMail()

	const { cardButton } = renderCard({
		fields: { direction: 'outbound', signed: true, snippet: 'The quote is attached.' },
		isOpenAtFirst: false,
	})

	await waitFor(() => expect(cardButton).toHaveAccessibleDescription('Sent Signed The quote is attached.'))
	await user.click(cardButton)
	await waitFor(() => expect(cardButton).toHaveAccessibleDescription('Sent Signed'))
})

test('describes a closed card with no badge and no text by nothing', () => {
	serveMail()

	const { cardButton } = renderCard({ fields: { snippet: '' }, isOpenAtFirst: false })

	expect(cardButton).not.toHaveAttribute('aria-describedby')
})

test('reads a mail once its card opens and holds nothing before', async () => {
	const user = userEvent.setup()
	const mailIds = serveMail()

	const { cardButton } = renderCard({ isOpenAtFirst: false })

	expect(cardButton).toHaveAttribute('aria-expanded', 'false')
	expect(screen.queryByText('Loading mail…')).not.toBeInTheDocument()
	expect(mailIds).toEqual([])

	await user.click(cardButton)

	expect(await screen.findByText(MAIL_TEXT)).toBeVisible()
	expect(mailIds).toEqual([MAIL_ID])
})

test('says that a mail is on its way while an open card waits for it', () => {
	server.use(graphql.query('EmailMail', () => delay('infinite')))
	renderCard()

	expect(screen.getByText('Loading mail…')).toBeInTheDocument()
})

test('hides a mail when its card closes again, and shows it at once when the card opens once more', async () => {
	const user = userEvent.setup()
	const mailIds = serveMail()
	const { cardButton } = renderCard()
	const mailText = await screen.findByText(MAIL_TEXT)

	await user.click(cardButton)
	await waitFor(() => expect(mailText).not.toBeVisible())

	await user.click(cardButton)
	expect(screen.getByText(MAIL_TEXT)).toBeVisible()
	await waitFor(() => expect(mailIds).toEqual([MAIL_ID, MAIL_ID]))
	expect(screen.getByText(MAIL_TEXT)).toBeVisible()
})

test('asks for a mail that failed to load again when its card opens again', async () => {
	const user = userEvent.setup()
	server.use(
		graphql.query('EmailMail', () => HttpResponse.json({ data: null, errors: [{ message: 'internal error' }] })),
	)
	const { cardButton } = renderCard()
	expect(await screen.findByText('Mail could not be loaded.')).toBeVisible()

	let answerMail = () => {}
	const mailAnswer = new Promise<void>((resolve) => {
		answerMail = resolve
	})
	server.use(
		graphql.query('EmailMail', async () => {
			await mailAnswer
			return HttpResponse.json(mailInThread(quoteThreadId, mailContents(MAIL_ID)))
		}),
	)
	await user.click(cardButton)
	await user.click(cardButton)

	expect(await screen.findByText('Loading mail…')).toBeInTheDocument()
	answerMail()
	expect(await screen.findByText(MAIL_TEXT)).toBeVisible()
	expect(screen.queryByText('Mail could not be loaded.')).not.toBeInTheDocument()
})

test('shows the headers of a mail, then its text, then its files', async () => {
	serveMail({ attachments: [mailFile('019f6a00-0000-7000-8000-000000000301', 'quote.pdf')] })
	renderCard()

	const mailText = await screen.findByText(MAIL_TEXT)
	const headers = screen.getByRole('table')
	const files = screen.getByRole('list', { name: 'Attachments' })

	expect(within(headers).getByRole('link', { name: 'maria.perez@example.com' })).toBeInTheDocument()
	expect(headers.compareDocumentPosition(mailText)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
	expect(mailText.compareDocumentPosition(files)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
})

test('gives each part of a card the class its sheet lays it out by', async () => {
	const user = userEvent.setup()
	const text = 'Dear Info,\n\nCould you send me a quote?'
	serveMail({ body: { __typename: 'EmailBody', text } })
	const { cardButton } = renderCard({ fields: { signed: true, snippet: 'Dear Info,' }, isOpenAtFirst: false })

	expect(cardButton.closest('.alphone-plugin-email-thread__card')).not.toBeNull()
	expect(within(cardButton).getByText('2 days ago').parentElement).toHaveClass('alphone-plugin-email-thread__byline')
	expect(within(cardButton).getByText('Dear Info,')).toHaveClass('alphone-plugin-email-thread__preview')

	await user.click(cardButton)

	const mailText = await screen.findByText(/Could you send me a quote\?$/)
	expect(mailText.textContent).toBe(text)
	expect(mailText).toHaveClass('alphone-plugin-email-thread__text')
	expect(screen.getByRole('table')).toHaveClass('alphone-plugin-email-thread__headers')
	expect(screen.getByText(/^This email carries a signature/)).toHaveClass('alphone-plugin-email-thread__weak')
})

test('says that nothing checked the signature of a signed mail', async () => {
	serveMail()
	renderCard({ fields: { signed: true } })

	expect(await screen.findByText('This email carries a signature. AlphOne does not check it.')).toBeInTheDocument()
})

test('says nothing about a signature a mail does not carry', async () => {
	serveMail()
	renderCard()

	await screen.findByText(MAIL_TEXT)
	expect(screen.queryByText(/signature/)).not.toBeInTheDocument()
})

test('shows an encrypted mail by a note alone, never by the block it arrived as', async () => {
	serveMail({ body: { __typename: 'EmailBody', text: '-----BEGIN PGP MESSAGE-----' } })
	renderCard({ fields: { encrypted: true } })

	expect(await screen.findByText(/^This email is encrypted/)).toBeInTheDocument()
	expect(screen.queryByText(/BEGIN PGP MESSAGE/)).not.toBeInTheDocument()
	expect(screen.queryByText('This email has no text.')).not.toBeInTheDocument()
})

test('shows a mail read by its headers alone by a note, with a link to its original', async () => {
	serveMail({ body: { __typename: 'EmailBody', text: '' } })
	renderCard({ fields: { bodyState: 'headers_only' } })

	expect(await screen.findByText(/^AlphOne could read only the headers/)).toBeInTheDocument()
	expect(screen.getByRole('link', { name: 'Download the original' })).toBeInTheDocument()
	expect(screen.queryByText('This email has no text.')).not.toBeInTheDocument()
})

test('says a mail has no text when it holds blank lines alone, whatever it says about the original', async () => {
	serveMail({ body: { __typename: 'EmailBody', text: ' \n\n ' }, rawState: 'over_limit', originalPath: null })
	renderCard()

	expect(await screen.findByText('This email has no text.')).toHaveClass('alphone-plugin-email-thread__weak')
	expect(screen.getByText('The original was not kept, because the workspace was full.')).toBeInTheDocument()
})

test('says no text could be read in a signed mail that brings none, with a link to its original', async () => {
	serveMail({ body: { __typename: 'EmailBody', text: '' } })
	renderCard({ fields: { signed: true } })

	expect(await screen.findByText('No text could be read')).toBeInTheDocument()
	expect(screen.getByText(/^AlphOne found no text in this signed email/)).toBeInTheDocument()
	expect(screen.getByRole('link', { name: 'Download the original' })).toBeInTheDocument()
})

test('says when a mail could not be loaded', async () => {
	server.use(
		graphql.query('EmailMail', () =>
			HttpResponse.json({ data: { emailThread: null }, errors: [{ message: 'the database is away' }] }),
		),
	)
	renderCard()

	expect(await screen.findByRole('alert')).toHaveTextContent('Mail could not be loaded.')
	expect(screen.queryByText('This email is no longer in this thread.')).not.toBeInTheDocument()
})

test('says when the thread no longer holds the mail', async () => {
	server.use(...handlers)
	renderCard({ fields: { id: '019f6a00-0000-7000-8000-000000000299' } })

	expect(await screen.findByText('This email is no longer in this thread.')).toBeInTheDocument()
	expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('keeps a mail read before on screen when it cannot be read again', async () => {
	const { graph } = fakeGraphClient([plugin])
	serveMail()
	const { unmount } = renderCard({ graph })
	await screen.findByText(MAIL_TEXT)
	unmount()
	server.use(
		graphql.query('EmailMail', () =>
			HttpResponse.json({ data: null, errors: [{ message: 'the database is away' }] }),
		),
	)

	renderCard({ graph })
	const mailVariables = { threadId: quoteThreadId, mailId: MAIL_ID }
	const answer = await act(() =>
		graph.client.query(mailQuery, mailVariables, { requestPolicy: 'network-only' }).toPromise(),
	)

	expect(answer.error).toBeDefined()
	await waitFor(() => expect(screen.getByText(MAIL_TEXT)).toBeVisible())
	expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('takes the focus on its button when the page opens on that mail', () => {
	serveMail()

	expect(renderCard({ isFocusedAtFirst: true }).cardButton).toHaveFocus()
})

test('leaves the focus alone otherwise', () => {
	serveMail()

	expect(renderCard().cardButton).not.toHaveFocus()
})
