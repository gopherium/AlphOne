// SPDX-License-Identifier: AGPL-3.0-or-later

import { http, HttpResponse, server } from '@alphone/frontend-sdk/testing'
import { InvalidTokenError, RateLimitedError, UnauthorizedError } from '@gopherium/react-auth'
import { RoleNotGrantableError, RoleUnknownError, ValidationError, fieldError } from '@gopherium/react-auth/admin'
import { expect, test } from 'vitest'

import { graphAuthTransport } from '../auth/graphTransport'

const maria = {
	id: 'u1',
	email: 'maria@example.com',
	name: 'Maria Perez',
	role: 'member',
	capabilities: [],
	grantable: [],
}

/**
 * Serves one graph response for operations whose query contains marker.
 */
function graphResponds(marker: string, body: object) {
	server.use(
		http.post('/api/graphql', async ({ request }) => {
			const posted = (await request.json()) as { query: string }
			if (!posted.query.includes(marker)) {
				return HttpResponse.json({ errors: [{ message: `unexpected operation: ${posted.query}` }] })
			}
			return HttpResponse.json(body)
		}),
	)
}

/**
 * Builds a single error response carrying an extensions code, reason and meta.
 */
function graphError(code: string, reason?: string, message = 'rejected', meta?: Record<string, unknown>) {
	return { data: null, errors: [{ message, extensions: { code, reason, meta } }] }
}

test('invite answers the delivered report', async () => {
	graphResponds('mutation Invite', {
		data: { invite: { delivered: true, activationLink: null } },
	})

	await expect(
		graphAuthTransport.invite({ email: 'maria@example.com', name: 'Maria Perez' }),
	).resolves.toEqual({ delivered: true })
})

test('invite answers the activation link when nothing mailed it', async () => {
	graphResponds('mutation Invite', {
		data: { invite: { delivered: false, activationLink: '/activate?token=t-1' } },
	})

	await expect(
		graphAuthTransport.invite({ email: 'maria@example.com', name: 'Maria Perez' }),
	).resolves.toEqual({ delivered: false, activation_link: '/activate?token=t-1' })
})

test('invite maps the failures it can meet', async () => {
	graphResponds('mutation Invite', graphError('UNAUTHENTICATED'))
	await expect(
		graphAuthTransport.invite({ email: 'maria@example.com', name: 'Maria Perez' }),
	).rejects.toBeInstanceOf(UnauthorizedError)

	graphResponds('mutation Invite', graphError('VALIDATION', 'name_required', 'a name is required'))
	const refused = await graphAuthTransport
		.invite({ email: 'maria@example.com', name: '' })
		.then(() => undefined, (error: unknown) => error)
	expect(Object.getPrototypeOf(refused)).toBe(ValidationError.prototype)

	graphResponds('mutation Invite', graphError('RATE_LIMITED'))
	await expect(
		graphAuthTransport.invite({ email: 'maria@example.com', name: 'Maria Perez' }),
	).rejects.toBeInstanceOf(RateLimitedError)
})

test.each([
	{
		operation: 'mutation Invite',
		write: () => graphAuthTransport.invite({ email: 'maria@example.com', name: 'Maria Perez' }),
	},
	{ operation: 'mutation ResendInvite', write: () => graphAuthTransport.resendInvite('maria@example.com') },
])('$operation past the invitation limit throws RateLimitedError carrying the reason as its code', async ({
	operation,
	write,
}) => {
	graphResponds(
		operation,
		graphError('RATE_LIMITED', 'invitation_limit_reached', 'the invitation limit is reached, try again later'),
	)

	const rejection = await write().then(() => undefined, (error: unknown) => error)

	expect(rejection).toBeInstanceOf(RateLimitedError)
	expect(rejection).toHaveProperty('code', 'invitation_limit_reached')
})

/**
 * Returns what an invitation throws once the graph refuses it with one error.
 */
async function refusedInvitation(code: string, reason: string, message: string): Promise<unknown> {
	graphResponds('mutation Invite', graphError(code, reason, message))
	return graphAuthTransport
		.invite({ email: 'maria@example.com', name: 'Maria Perez', role: 'admin' })
		.then(() => undefined, (error: unknown) => error)
}

test('invite throws the typed error each role reason names', async () => {
	expect(await refusedInvitation('VALIDATION', 'role_unknown', 'unknown role')).toBeInstanceOf(RoleUnknownError)
	expect(
		await refusedInvitation('VALIDATION', 'role_not_grantable', 'you are not allowed to give users that role'),
	).toBeInstanceOf(RoleNotGrantableError)
})

test.each([
	{ code: 'VALIDATION', reason: 'email_invalid', field: 'email', message: 'The email address is not correct.' },
	{
		code: 'CONFLICT',
		reason: 'email_taken',
		field: 'email',
		message: 'This email is already registered. Please choose another one.',
	},
	{ code: 'VALIDATION', reason: 'name_required', field: 'name', message: 'Please provide a name.' },
	{ code: 'VALIDATION', reason: 'name_too_long', field: 'name', message: 'This name is too long.' },
])('invite carries the reason $reason, so fieldError names the $field field', async (answer) => {
	const { code, reason, field, message } = answer

	expect(fieldError(await refusedInvitation(code, reason, 'rejected'))).toEqual({ field, message })
})

test('invite carries no field when the reason is about none', async () => {
	expect(fieldError(await refusedInvitation('VALIDATION', 'role_unknown', 'unknown role'))).toBeUndefined()
})

test('acceptInvite answers the activated identity', async () => {
	graphResponds('mutation AcceptInvite', { data: { acceptInvite: { me: maria } } })

	await expect(graphAuthTransport.acceptInvite('t-1', 'correct horse battery')).resolves.toEqual(
		maria,
	)
})

test('acceptInvite maps a dead link onto InvalidTokenError', async () => {
	graphResponds('mutation AcceptInvite', graphError('VALIDATION', 'token_invalid'))

	await expect(
		graphAuthTransport.acceptInvite('t-1', 'correct horse battery'),
	).rejects.toBeInstanceOf(InvalidTokenError)
})

test('acceptInvite maps a refused password onto ValidationError', async () => {
	graphResponds(
		'mutation AcceptInvite',
		graphError('VALIDATION', 'password_too_short', 'that password is too short'),
	)

	const attempt = graphAuthTransport.acceptInvite('t-1', 'short')
	await expect(attempt).rejects.toBeInstanceOf(ValidationError)
	await expect(attempt).rejects.toThrow('that password is too short')
})

test('acceptInvite maps throttling', async () => {
	graphResponds('mutation AcceptInvite', graphError('RATE_LIMITED'))

	await expect(
		graphAuthTransport.acceptInvite('t-1', 'correct horse battery'),
	).rejects.toBeInstanceOf(RateLimitedError)
})

test('acceptInvite fails with the graph message for an error that carries no code', async () => {
	graphResponds('mutation AcceptInvite', { data: null, errors: [{ message: 'the graph failed' }] })

	await expect(graphAuthTransport.acceptInvite('t-1', 'correct horse battery')).rejects.toThrow(
		'the graph failed',
	)
})

test('requestPasswordReset resolves on the neutral answer', async () => {
	graphResponds('mutation RequestPasswordReset', { data: { requestPasswordReset: true } })

	await expect(graphAuthTransport.requestPasswordReset('maria@example.com')).resolves.toBeUndefined()
})

test('requestPasswordReset maps throttling', async () => {
	graphResponds('mutation RequestPasswordReset', graphError('RATE_LIMITED'))

	await expect(
		graphAuthTransport.requestPasswordReset('maria@example.com'),
	).rejects.toBeInstanceOf(RateLimitedError)
})

test('resetPassword resolves when the link is spent', async () => {
	graphResponds('mutation ResetPassword', { data: { resetPassword: true } })

	await expect(
		graphAuthTransport.resetPassword('t-1', 'brand new password'),
	).resolves.toBeUndefined()
})

test('resetPassword maps a dead link onto InvalidTokenError', async () => {
	graphResponds('mutation ResetPassword', graphError('VALIDATION', 'token_invalid'))

	await expect(graphAuthTransport.resetPassword('t-1', 'brand new password')).rejects.toBeInstanceOf(
		InvalidTokenError,
	)
})

test.each([
	{ operation: 'AcceptInvite', submitPassword: () => graphAuthTransport.acceptInvite('t-1', 'short') },
	{ operation: 'ResetPassword', submitPassword: () => graphAuthTransport.resetPassword('t-2', 'short') },
])(
	'$operation rejects a short password with its reason and the minimum length',
	async ({ operation, submitPassword }) => {
		graphResponds(
			`mutation ${operation}`,
			graphError('VALIDATION', 'password_too_short', 'that password is too short', { min: 12 }),
		)

		const request = submitPassword()

		await expect(request).rejects.toBeInstanceOf(ValidationError)
		await expect(request).rejects.toMatchObject({ code: 'password_too_short', meta: { min: 12 } })
	},
)

test('fetchUsers carries the confirmation of every account', async () => {
	graphResponds('query Users', {
		data: {
			users: [
				{
					id: 'u1',
					email: 'maria@example.com',
					name: 'Maria Perez',
					disabled: false,
					confirmed: false,
					createdAt: '2026-08-31T00:00:00Z',
					role: 'member',
				},
			],
		},
	})

	const [held] = await graphAuthTransport.fetchUsers()

	expect(held.confirmed).toBe(false)
})

test('fetchUsers asks the graph whether the reader may change each account', async () => {
	let asked = ''
	server.use(
		http.post('/api/graphql', async ({ request }) => {
			asked = ((await request.json()) as { query: string }).query
			return HttpResponse.json({
				data: {
					users: [
						{
							id: 'u1',
							email: 'maria@example.com',
							name: 'Maria Perez',
							disabled: false,
							confirmed: true,
							createdAt: '2026-08-31T00:00:00Z',
							role: 'member',
							withinReach: false,
						},
					],
				},
			})
		}),
	)

	await graphAuthTransport.fetchUsers()

	expect(asked).toContain('withinReach')
})

test.each([true, false])('fetchUsers answers editable as %s from the reach of the reader', async (withinReach) => {
	graphResponds('query Users', {
		data: {
			users: [
				{
					id: 'u1',
					email: 'maria@example.com',
					name: 'Maria Perez',
					disabled: false,
					confirmed: true,
					createdAt: '2026-08-31T00:00:00Z',
					role: 'member',
					withinReach,
				},
			],
		},
	})

	const [held] = await graphAuthTransport.fetchUsers()

	expect(held.editable).toBe(withinReach)
})

test('the token operations throw their fallback without a payload', async () => {
	graphResponds('mutation AcceptInvite', { data: null })
	await expect(graphAuthTransport.acceptInvite('t-1', 'correct horse battery')).rejects.toThrow(
		'activation failed',
	)

	graphResponds('mutation RequestPasswordReset', { data: null })
	await expect(graphAuthTransport.requestPasswordReset('maria@example.com')).rejects.toThrow(
		'requesting the reset failed',
	)

	graphResponds('mutation ResetPassword', { data: null })
	await expect(graphAuthTransport.resetPassword('t-1', 'brand new password')).rejects.toThrow(
		'resetting the password failed',
	)
})

test('an invitation throws its fallback without a payload', async () => {
	graphResponds('mutation Invite', { data: null })
	await expect(
		graphAuthTransport.invite({ email: 'maria@example.com', name: 'Maria Perez' }),
	).rejects.toThrow('inviting failed')
})

test('an undelivered invitation without a link is refused', async () => {
	graphResponds('mutation Invite', {
		data: { invite: { delivered: false, activationLink: null } },
	})

	await expect(
		graphAuthTransport.invite({ email: 'maria@example.com', name: 'Maria Perez' }),
	).rejects.toThrow('the invitation carries no activation link')
})
