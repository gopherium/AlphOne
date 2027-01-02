// SPDX-License-Identifier: AGPL-3.0-or-later

import { adminSession, renderPluginAt, server } from '@alphone/frontend-sdk/testing'
import { createRootRoute, createRouter } from '@tanstack/react-router'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, beforeEach, expect, test } from 'vitest'

import { handlers, quoteThreadId } from '../handlers'
import { plugin } from '../index'

beforeAll(() => Promise.all([import('../EmailInboxScreen'), import('../EmailThreadScreen')]))

beforeEach(() => server.use(...handlers))

/** settled is how long a wait lasts for the lazy inbox to load. */
const settled = { timeout: 10000 }

/**
 * Returns the router the plugin's routes build under a bare root.
 * @returns The router.
 */
function pluginRouter() {
	const rootRoute = createRootRoute()
	return createRouter({ routeTree: rootRoute.addChildren(plugin.routes(rootRoute)) })
}

test.each(['/email', '/email/threads/$threadId'])('loads %s in a chunk of its own, off the first paint', (path) => {
	const { component } = pluginRouter().routesById[path].options

	expect(typeof (component as { preload?: unknown }).preload).toBe('function')
})

test('keeps in the address only what a list view can hold', () => {
	const { validateSearch } = pluginRouter().routesById['/email'].options

	const kept = (validateSearch as (raw: Record<string, unknown>) => unknown)({
		page: 2,
		perPage: 'many',
		tab: 'other',
	})

	expect(kept).toEqual({ page: 2 })
})

test.each([
	{ searchContent: 'a mail to open', search: { mail: 'm1', tab: 'other' }, expectedSearch: { mail: 'm1' } },
	{ searchContent: 'a mail that is no text', search: { mail: 7 }, expectedSearch: {} },
	{ searchContent: 'no mail', search: {}, expectedSearch: {} },
])('keeps the mail to open in the address of a thread, given $searchContent', ({ search, expectedSearch }) => {
	const { validateSearch } = pluginRouter().routesById['/email/threads/$threadId'].options

	expect((validateSearch as (raw: Record<string, unknown>) => unknown)(search)).toEqual(expectedSearch)
})

test('serves a thread at its own address', async () => {
	renderPluginAt(plugin, `/email/threads/${quoteThreadId}`, { session: adminSession })

	expect(await screen.findByRole('heading', { level: 1, name: 'Quote for the new lamp' }, settled)).toBeInTheDocument()
})

test('serves the inbox at the address of its menu row', async () => {
	renderPluginAt(plugin, '/email', { session: adminSession })

	expect(await screen.findByRole('heading', { level: 1, name: 'Email' }, settled)).toBeInTheDocument()
	expect(await screen.findByRole('row', { name: /Delivery date/ }, settled)).toBeInTheDocument()
})

test('leads from the Email row to the inbox', async () => {
	const user = userEvent.setup()
	renderPluginAt(plugin, '/', { session: adminSession })

	const sidebar = await screen.findByRole('navigation', { name: 'Admin' })
	await user.click(await within(sidebar).findByRole('link', { name: 'Email' }))

	expect(await screen.findByRole('heading', { level: 1, name: 'Email' }, settled)).toBeInTheDocument()
})
