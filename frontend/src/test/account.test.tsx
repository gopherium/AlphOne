// SPDX-License-Identifier: AGPL-3.0-or-later

import { HttpResponse, adminSession, graphql, server } from '@alphone/frontend-sdk/testing'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'

import { sessionQueryKey } from '@gopherium/react-auth'
import { openAccountMenu, renderAt } from './render'

/** Signs out from the Account menu. */
async function logOut() {
	await openAccountMenu()
	await userEvent.click(await screen.findByRole('menuitem', { name: 'Log out' }))
}

test('draws the initials of the signed-in user on the Account button', async () => {
	renderAt('/')

	const initials = adminSession.name.slice(0, 2).toUpperCase()
	expect(await screen.findByRole('button', { name: 'Account' })).toHaveTextContent(initials)
})

test('offers Log out alone in the Account menu', async () => {
	renderAt('/')

	await openAccountMenu()

	const rows = within(await screen.findByRole('menu')).getAllByRole('menuitem')
	expect(rows.map((row) => row.textContent)).toEqual(['Log out'])
})

test('clears the session when logging out', async () => {
	server.use(
		graphql.mutation('Logout', () => HttpResponse.json({ data: { logout: true } })),
	)
	const queryClient = renderAt('/')

	await logOut()

	await waitFor(() =>
		expect(queryClient.getQueryData(sessionQueryKey)).toBeNull(),
	)
})

test('drops all cached data when logging out', async () => {
	server.use(
		graphql.mutation('Logout', () => HttpResponse.json({ data: { logout: true } })),
	)
	const queryClient = renderAt('/')
	queryClient.setQueryData(['dummy'], [{ id: '1', name: 'Ada Lovelace' }])

	await logOut()

	await waitFor(() =>
		expect(queryClient.getQueryData(['dummy'])).toBeUndefined(),
	)
	expect(queryClient.getQueryData(sessionQueryKey)).toBeNull()
})

test('says in a toast that logging out failed and keeps the account signed in', async () => {
	server.use(
		graphql.mutation('Logout', () =>
			HttpResponse.json({ data: null, errors: [{ message: 'internal error' }] }),
		),
	)
	const queryClient = renderAt('/')

	await logOut()

	expect(
		await screen.findByText('Logout failed, please try again.', { selector: '.godmin-toast' }),
	).toBeInTheDocument()
	expect(queryClient.getQueryData(sessionQueryKey)).toEqual(adminSession)
	expect(screen.getByRole('button', { name: 'Account' })).toBeInTheDocument()
})

test('omits the Account menu when no user is present', async () => {
	renderAt('/', null)

	expect(await screen.findByRole('navigation', { name: 'Admin' })).toBeInTheDocument()
	expect(screen.queryByRole('button', { name: 'Account' })).toBeNull()
})
