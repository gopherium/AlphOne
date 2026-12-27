// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	HttpResponse,
	adminSession,
	graphql,
	renderPluginAt,
	server,
	setViewport,
} from '@alphone/frontend-sdk/testing'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test } from 'vitest'

import { conversationID, handlers, twoNumbers } from '../handlers'
import { plugin } from '../index'

/** phoneWidth is the width of a phone in pixels. */
const phoneWidth = 390

/** desktopWidth is the width of a desktop screen in pixels. */
const desktopWidth = 1280

/** noConversations answers the list with no conversation. */
const noConversations = graphql.query('WhatsAppConversations', () =>
	HttpResponse.json({ data: { whatsAppConversations: [] } }),
)

/** noSalesLineConversations answers the list with no conversation when it asks for the Sales line alone. */
const noSalesLineConversations = graphql.query('WhatsAppConversations', ({ variables }) =>
	variables.number === '5550001' ? HttpResponse.json({ data: { whatsAppConversations: [] } }) : undefined,
)

/** conversationsFailure answers the list with an error. */
const conversationsFailure = graphql.query('WhatsAppConversations', () =>
	HttpResponse.json({ errors: [{ message: 'database down' }] }),
)

beforeEach(() => {
	sessionStorage.clear()
	server.use(...handlers)
})

/**
 * Returns the conversations page once its title shows.
 * @returns The main landmark.
 */
async function conversationsPage(): Promise<HTMLElement> {
	const page = await screen.findByRole('main')
	await within(page).findByRole('heading', { name: 'Conversations' })
	return page
}

/**
 * Chooses one option of the number filter inside an element.
 * @param container - The element holding the filter.
 * @param optionName - The name of the option to choose.
 */
async function chooseNumberIn(container: HTMLElement, optionName: string) {
	await userEvent.click(await within(container).findByRole('combobox', { name: 'Filter by number' }))
	await userEvent.click(await screen.findByRole('option', { name: optionName }))
}

test.each([
	[phoneWidth, 'on the page'],
	[781, 'on the page'],
	[782, 'on the page'],
	[1023, 'on the page'],
	[1024, 'in the sidebar'],
	[desktopWidth, 'in the sidebar'],
])('lists each conversation once at %i pixels, %s', async (width, expectedPlace) => {
	setViewport({ width })
	renderPluginAt(plugin, '/whatsapp', { session: adminSession })
	const page = await conversationsPage()

	const conversationLinks = await screen.findAllByRole('link', { name: /John Doe/ })

	expect(conversationLinks.map((link) => (page.contains(link) ? 'on the page' : 'in the sidebar'))).toEqual([
		expectedPlace,
	])
})

test('swaps the prompt for the conversations once the screen turns too narrow for the sidebar', async () => {
	setViewport({ width: desktopWidth })
	renderPluginAt(plugin, '/whatsapp', { session: adminSession })
	const page = await conversationsPage()
	await within(page).findByText('No conversation selected')

	act(() => setViewport({ width: phoneWidth }))

	expect(await within(page).findByRole('link', { name: /John Doe/ })).toBeInTheDocument()
	expect(screen.queryByText('No conversation selected')).toBeNull()
})

test('lists a conversation that arrives while the page is open', async () => {
	setViewport({ width: phoneWidth })
	server.use(noConversations)
	const { emit } = renderPluginAt(plugin, '/whatsapp', { session: adminSession })
	const page = await conversationsPage()
	await within(page).findByRole('heading', { name: 'No conversations yet' })

	server.use(...handlers)
	emit({ whatsAppConversationEvent: conversationID })

	expect(await within(page).findByRole('link', { name: /John Doe/ })).toBeInTheDocument()
})

test('narrows the page to the number chosen in the drawer', async () => {
	setViewport({ width: phoneWidth })
	server.use(twoNumbers, noSalesLineConversations)
	renderPluginAt(plugin, '/whatsapp', { session: adminSession })
	const page = await conversationsPage()
	await within(page).findByRole('link', { name: /John Doe/ })
	await userEvent.click(await screen.findByRole('button', { name: 'Open navigation panel' }))
	await chooseNumberIn(await screen.findByRole('dialog', { name: 'Navigation' }), 'Sales line')

	await userEvent.keyboard('{Escape}')
	await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

	expect(await within(page).findByRole('combobox', { name: 'Filter by number' })).toHaveTextContent('Sales line')
	expect(await within(page).findByRole('heading', { name: 'No results found' })).toBeInTheDocument()
})

test('narrows the drawer to the number chosen on the page', async () => {
	setViewport({ width: phoneWidth })
	server.use(twoNumbers, noSalesLineConversations)
	renderPluginAt(plugin, '/whatsapp', { session: adminSession })
	await chooseNumberIn(await conversationsPage(), 'Sales line')

	await userEvent.click(await screen.findByRole('button', { name: 'Open navigation panel' }))

	const drawer = await screen.findByRole('dialog', { name: 'Navigation' })
	expect(await within(drawer).findByRole('combobox', { name: 'Filter by number' })).toHaveTextContent('Sales line')
	expect(await within(drawer).findByText('No conversations on this number.')).toBeInTheDocument()
})

test('says that no conversation exists in the empty state every list page has', async () => {
	setViewport({ width: phoneWidth })
	server.use(noConversations)
	renderPluginAt(plugin, '/whatsapp', { session: adminSession })
	const page = await conversationsPage()

	expect(await within(page).findByRole('heading', { name: 'No conversations yet' })).toBeInTheDocument()
})

test('shows the no results state every list page has once the chosen number has no conversations', async () => {
	setViewport({ width: phoneWidth })
	server.use(twoNumbers, noConversations)
	renderPluginAt(plugin, '/whatsapp', { session: adminSession })
	const page = await conversationsPage()
	await chooseNumberIn(page, 'Sales line')

	expect(await within(page).findByRole('heading', { name: 'No results found' })).toBeInTheDocument()
})

test('reports a failed load in the notice every list page has', async () => {
	setViewport({ width: phoneWidth })
	server.use(conversationsFailure)
	renderPluginAt(plugin, '/whatsapp', { session: adminSession })
	const page = await conversationsPage()

	const failureMessage = await within(page).findByText('Conversations could not be loaded.')
	expect(failureMessage).not.toHaveAttribute('role')
	expect(failureMessage.closest('[role="alert"]')).not.toBeNull()
})

test('reports a failed load as one line in the sidebar', async () => {
	setViewport({ width: desktopWidth })
	server.use(conversationsFailure)
	renderPluginAt(plugin, '/whatsapp', { session: adminSession })

	expect(await screen.findByText('Conversations could not be loaded.')).toHaveAttribute('role', 'alert')
})
