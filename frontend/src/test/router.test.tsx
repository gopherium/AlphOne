// SPDX-License-Identifier: AGPL-3.0-or-later

import { getAnnouncement } from '@alphone/frontend-sdk/testing'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'

import { createAppRouter } from '../router'
import { everyMenuItem, fullAccessSession } from './navSession'
import { renderAt, renderWithRouterAt } from './render'

test('sends the root path to the day of tasks', async () => {
	const { router } = renderWithRouterAt('/')

	expect(await screen.findByRole('heading', { level: 1, name: 'Tasks' })).toBeInTheDocument()
	expect(router.state.location.pathname).toBe('/tasks')
})

test('names the app in plain text at the head of the menu, neither a heading nor a link', async () => {
	renderAt('/')

	const nav = await screen.findByRole('navigation', { name: 'Admin' })
	expect(within(nav).getByText('AlphOne')).toBeInTheDocument()
	expect(screen.queryByRole('heading', { name: 'AlphOne' })).toBeNull()
	expect(screen.queryByRole('link', { name: 'AlphOne' })).toBeNull()
})

test('renders a navigation entry for every core and plugin section', async () => {
	renderAt('/', fullAccessSession)

	const nav = await screen.findByRole('navigation', { name: 'Admin' })
	expect(within(within(nav).getByRole('list')).getAllByRole('link')).toHaveLength(everyMenuItem.length)
})

test('marks only entries that drill into a sidebar section with a chevron', async () => {
	renderAt('/')

	const nav = await screen.findByRole('navigation', { name: 'Admin' })
	const users = within(nav).getByRole('link', { name: 'Users' })
	const whatsapp = within(nav).getByRole('link', { name: 'WhatsApp' })
	expect(users.querySelector('.godmin-navigation-item__drilldown-indicator')).toBeNull()
	expect(whatsapp.querySelector('.godmin-navigation-item__drilldown-indicator')).not.toBeNull()
})

test('frames the active route in a canvas named after the screen, the menu outside it', async () => {
	renderAt('/')

	const canvas = await screen.findByRole('region', { name: 'Tasks' })
	expect(await within(canvas).findByRole('heading', { name: 'Nothing due today' })).toBeInTheDocument()
	expect(within(canvas).queryByRole('navigation', { name: 'Admin' })).toBeNull()
})

test('names the browser tab after the screen and the app', async () => {
	renderAt('/contacts/new')

	await waitFor(() => expect(document.title).toBe('Add Contact ‹ AlphOne'))
})

test('speaks the title of the screen a link opens and moves the focus the link lost to the canvas', async () => {
	renderAt('/tasks/new')
	const breadcrumbs = await screen.findByRole('navigation', { name: 'Breadcrumbs' })

	await userEvent.click(within(breadcrumbs).getByRole('link', { name: 'Tasks' }))

	await waitFor(() => expect(getAnnouncement('assertive')).toBe('Tasks'))
	expect(await screen.findByRole('region', { name: 'Tasks' })).toHaveFocus()
})

test('sets the router to preload a screen on intent, as the new WordPress admin does', () => {
	expect(createAppRouter().options.defaultPreload).toBe('intent')
})

test('sets no pending screen on the router or on any route', () => {
	const router = createAppRouter()

	expect(router.options.defaultPendingComponent).toBeUndefined()
	expect(Object.values(router.routesById).filter((route) => route.options.pendingComponent)).toEqual([])
})
