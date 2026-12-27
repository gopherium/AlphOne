// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	HttpResponse,
	adminSession,
	graphql,
	renderPluginAt,
	server,
	setViewport,
} from '@alphone/frontend-sdk/testing'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test } from 'vitest'

import { handlers, twoNumbers } from '../handlers'
import { plugin } from '../index'

/** phoneWidth is the width of a phone in pixels. */
const phoneWidth = 390

/** noSalesLineConversations answers the list with no conversation when it asks for the Sales line alone. */
const noSalesLineConversations = graphql.query('WhatsAppConversations', ({ variables }) =>
	variables.number === '5550001' ? HttpResponse.json({ data: { whatsAppConversations: [] } }) : undefined,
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
	expect(within(page).queryByRole('link', { name: /John Doe/ })).toBeNull()
})

test('narrows the drawer to the number chosen on the page', async () => {
	setViewport({ width: phoneWidth })
	server.use(twoNumbers, noSalesLineConversations)
	renderPluginAt(plugin, '/whatsapp', { session: adminSession })
	await chooseNumberIn(await conversationsPage(), 'Sales line')

	await userEvent.click(await screen.findByRole('button', { name: 'Open navigation panel' }))

	const drawer = await screen.findByRole('dialog', { name: 'Navigation' })
	expect(await within(drawer).findByRole('combobox', { name: 'Filter by number' })).toHaveTextContent('Sales line')
	expect(within(drawer).queryByRole('link', { name: /John Doe/ })).toBeNull()
})
