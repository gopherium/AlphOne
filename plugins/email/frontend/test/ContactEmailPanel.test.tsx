// SPDX-License-Identifier: AGPL-3.0-or-later

import type { FrontendPlugin } from '@alphone/frontend-sdk'
import {
	HttpResponse,
	adminSession,
	delay,
	graphql,
	paging,
	renderPluginAt,
	server,
} from '@alphone/frontend-sdk/testing'
import { createRoute } from '@tanstack/react-router'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, beforeEach, expect, test } from 'vitest'

import { ContactEmailPanel } from '../ContactEmailPanel'
import { contactMail, contactMailPage, handlers, quoteThreadId, quoteThreadMails } from '../handlers'
import type { PageVariables } from '../handlers'
import { plugin } from '../index'
import { dateAndTimeOf } from '../words'

const contactId = '019f4a00-0000-7000-8000-0000000000a1'

/** pageLoadLimits is how long a wait lasts for the panel to draw its first rows. */
const pageLoadLimits = { timeout: 3000 }

/** contactPagePlugin is a page that holds the panel alone, beside the addresses of the email plugin. */
const contactPagePlugin: FrontendPlugin = {
	id: 'contact-page',
	nav: [],
	graphKeys: plugin.graphKeys,
	routes: (parent) => [
		createRoute({
			getParentRoute: () => parent,
			path: '/contact',
			component: function ContactPage() {
				return <ContactEmailPanel contactId={contactId} />
			},
		}),
		...plugin.routes(parent),
	],
}

beforeAll(() => import('../EmailThreadScreen'))

beforeEach(() => server.use(...handlers))

/**
 * Opens a page that holds the panel for a signed-in admin.
 * @returns The hosted plugin.
 */
function openContactPage() {
	return renderPluginAt(contactPagePlugin, '/contact', { session: adminSession })
}

/**
 * Builds the mails of a contact, each with a subject named after its place.
 * @param count - How many mails the contact has.
 * @returns The mails, the newest first.
 */
function numberedMails(count: number) {
	return Array.from({ length: count }, (_, index) =>
		contactMail({
			id: `019f6a00-0000-7000-8000-${String(count - index).padStart(12, '0')}`,
			threadId: quoteThreadId,
			receivedAt: new Date(Date.parse('2026-11-18T08:00:00Z') - index * 3_600_000).toISOString(),
			subject: `Mail ${count - index}`,
		}),
	)
}

/**
 * Serves the mail of a contact, recording the page each read asks for.
 * @param mails - The mails of the contact, the newest first.
 * @returns The pages asked for so far.
 */
function serveContactMail(mails: ReturnType<typeof numberedMails>) {
	const pagesAsked: Record<string, unknown>[] = []
	server.use(
		graphql.query('EmailContactMail', ({ variables }) => {
			pagesAsked.push(variables)
			return HttpResponse.json(contactMailPage(mails, variables as PageVariables))
		}),
	)
	return pagesAsked
}

/**
 * Returns the rows of the panel once the first one is drawn.
 * @returns The rows, the newest mail first.
 */
async function mailRows() {
	const list = await screen.findByRole('list', { name: 'Email' }, pageLoadLimits)
	return within(list).getAllByRole('listitem')
}

/**
 * Returns the subjects the panel lists, from the top down.
 * @returns The subjects.
 */
async function shownSubjects() {
	const rows = await mailRows()
	return rows.map((row) => within(row).getByRole('link').textContent)
}

test('lists the mail of a contact under a heading, each with its subject, its sender and when it came', async () => {
	openContactPage()

	const rows = await mailRows()
	expect(screen.getByRole('heading', { level: 2, name: 'Email' })).toBeInTheDocument()
	expect(await shownSubjects()).toEqual([
		'Order confirmed',
		'Re: Quote for the new lamp',
		'Re: Quote for the new lamp',
		'Quote for the new lamp',
	])
	const oldestRow = within(rows[3])
	expect(oldestRow.getByText('Maria Perez')).toBeInTheDocument()
	expect(oldestRow.getByText(dateAndTimeOf(quoteThreadMails[2].receivedAt))).toHaveAttribute(
		'datetime',
		quoteThreadMails[2].receivedAt,
	)
})

test('marks the mail the workspace sent, and only that', async () => {
	openContactPage()

	const rows = await mailRows()
	expect(rows.map((row) => within(row).queryByText('Sent') !== null)).toEqual([false, false, true, false])
	expect(within(rows[2]).getByText('Info')).toBeInTheDocument()
})

test('opens the thread of a mail on that mail', async () => {
	const user = userEvent.setup()
	const { router } = openContactPage()

	const rows = await mailRows()
	await user.click(within(rows[2]).getByRole('link', { name: 'Re: Quote for the new lamp' }))

	await waitFor(() => expect(router.state.location.pathname).toBe(`/email/threads/${quoteThreadId}`))
	expect(router.state.location.search).toEqual({ mail: quoteThreadMails[1].id })
	const openedCard = await screen.findByRole('button', { name: /^Info/ }, pageLoadLimits)
	expect(openedCard).toHaveAttribute('aria-expanded', 'true')
	expect(openedCard).toHaveFocus()
})

test('names a mail with no subject and a mail with no sender', async () => {
	serveContactMail([
		contactMail({
			id: '019f6a00-0000-7000-8000-000000000001',
			threadId: quoteThreadId,
			receivedAt: '2026-11-18T08:00:00Z',
			subject: '',
			from: null,
		}),
	])
	openContactPage()

	const [row] = await mailRows()
	expect(within(row).getByRole('link', { name: '(no subject)' })).toBeInTheDocument()
	expect(within(row).getByText('(no sender)')).toBeInTheDocument()
})

test('reads the mail of a contact a page at a time, in the size the settings name', async () => {
	paging([2], 2)
	const user = userEvent.setup()
	const pagesAsked = serveContactMail(numberedMails(3))
	openContactPage()

	expect(await shownSubjects()).toEqual(['Mail 3', 'Mail 2'])
	expect(pagesAsked).toEqual([{ contactId, limit: 2 }])

	await user.click(screen.getByRole('button', { name: 'Load more mail' }))
	await waitFor(async () => expect(await shownSubjects()).toEqual(['Mail 3', 'Mail 2', 'Mail 1']))
	expect(screen.queryByRole('button', { name: 'Load more mail' })).not.toBeInTheDocument()
})

test('says when a contact has no mail yet', async () => {
	serveContactMail([])
	openContactPage()

	expect(await screen.findByText('No email with this contact yet.', {}, pageLoadLimits)).toHaveRole('status')
	expect(screen.queryByRole('list', { name: 'Email' })).not.toBeInTheDocument()
})

test.each([
	{ unansweredRead: 'the settings', operation: 'AdminSettings' },
	{ unansweredRead: 'the mail', operation: 'EmailContactMail' },
])('says that the mail is on its way while it waits for $unansweredRead', async ({ operation }) => {
	server.use(graphql.query(operation, () => delay('infinite')))
	openContactPage()

	expect(await screen.findByText('Loading mail…', {}, pageLoadLimits)).toBeInTheDocument()
	expect(screen.getByRole('heading', { level: 2, name: 'Email' })).toBeInTheDocument()
	expect(screen.queryByText('No email with this contact yet.')).not.toBeInTheDocument()
})

test('reads with no limit when the settings cannot be read', async () => {
	server.use(
		graphql.query('AdminSettings', () => HttpResponse.json({ data: null, errors: [{ message: 'no settings' }] })),
	)
	const pagesAsked = serveContactMail(numberedMails(1))
	openContactPage()

	expect(await shownSubjects()).toEqual(['Mail 1'])
	expect(pagesAsked).toEqual([{ contactId }])
})

test('says when the mail could not be read, never that there is none', async () => {
	server.use(
		graphql.query('EmailContactMail', () =>
			HttpResponse.json({ data: null, errors: [{ message: 'internal error' }] }),
		),
	)
	openContactPage()

	expect(await screen.findByRole('alert', {}, pageLoadLimits)).toHaveTextContent('Mail could not be loaded.')
	expect(screen.queryByText('No email with this contact yet.')).not.toBeInTheDocument()
})

test('keeps the rows over the failure when more mail cannot be read', async () => {
	paging([2], 2)
	const user = userEvent.setup()
	serveContactMail(numberedMails(3))
	openContactPage()
	const rows = await mailRows()
	server.use(
		graphql.query('EmailContactMail', () =>
			HttpResponse.json({ data: null, errors: [{ message: 'internal error' }] }),
		),
	)

	await user.click(screen.getByRole('button', { name: 'Load more mail' }))

	const failure = await screen.findByRole('alert')
	expect(failure).toHaveTextContent('Mail could not be loaded.')
	expect(await shownSubjects()).toEqual(['Mail 3', 'Mail 2'])
	expect(rows[1].compareDocumentPosition(failure)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
})
