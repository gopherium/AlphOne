// SPDX-License-Identifier: AGPL-3.0-or-later

import { HttpResponse, adminSession, graphql, server } from '@alphone/frontend-sdk/testing'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'

import { sessionQueryKey } from '@gopherium/react-auth'
import { renderAt } from './render'

test('shows the signed-in user and a logout control', async () => {
	renderAt('/')

	expect(await screen.findByText(adminSession.name)).toBeInTheDocument()
	expect(
		screen.getByRole('button', { name: 'Log out' }),
	).toBeInTheDocument()
})

test('clears the session when logging out', async () => {
	server.use(
		graphql.mutation('Logout', () => HttpResponse.json({ data: { logout: true } })),
	)
	const queryClient = renderAt('/')

	await userEvent.click(await screen.findByRole('button', { name: 'Log out' }))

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

	await userEvent.click(await screen.findByRole('button', { name: 'Log out' }))

	await waitFor(() =>
		expect(queryClient.getQueryData(['dummy'])).toBeUndefined(),
	)
	expect(queryClient.getQueryData(sessionQueryKey)).toBeNull()
})

test('shows an error when logging out fails', async () => {
	server.use(
		graphql.mutation('Logout', () =>
			HttpResponse.json({ data: null, errors: [{ message: 'internal error' }] }),
		),
	)
	renderAt('/')

	await userEvent.click(await screen.findByRole('button', { name: 'Log out' }))

	expect(await screen.findByRole('alert')).toHaveTextContent(
		'Logout failed, please try again.',
	)
	expect(screen.getByRole('button', { name: 'Log out' })).toBeInTheDocument()
})

test('omits the account section when no user is present', async () => {
	renderAt('/', null)

	expect(await screen.findByRole('heading', { level: 1, name: 'AlphOne' })).toBeInTheDocument()
	expect(screen.queryByRole('button', { name: 'Log out' })).toBeNull()
})
