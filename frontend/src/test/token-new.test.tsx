// SPDX-License-Identifier: AGPL-3.0-or-later

import type { FrontendPlugin } from '@alphone/frontend-sdk'
import { HttpResponse, graphql, server } from '@alphone/frontend-sdk/testing'
import { getAnnouncement } from '@gopherium/godmin/testing'
import { resetLocale } from '@gopherium/gottext/testing'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest'

import { configureAppErrorText } from '../i18n/errors'
import { startAppLocale } from '../i18n/start'
import { plugins } from '../plugins'
import { gate } from './gate'
import { compactClasses, renderAt, renderWithRouterAt } from './render'

const secret = 'a1_dGVzdHNlY3JldHZhbHVlZm9ydGhlbWludGZvcm0'

/**
 * Serves an empty token listing so the new token screen stands alone.
 */
function serveEmptyTokenList() {
	server.use(graphql.query('ApiTokens', () => HttpResponse.json({ data: { apiTokens: [] } })))
}

/**
 * Serves a successful token create answering the fixed secret.
 * @returns The variables the token create was asked with.
 */
function serveTokenCreate(): { variables: Record<string, unknown> | null } {
	const createRequest: { variables: Record<string, unknown> | null } = { variables: null }
	server.use(
		graphql.mutation('ApiTokenCreate', ({ variables }) => {
			createRequest.variables = variables
			return HttpResponse.json({
				data: {
					apiTokenCreate: {
						__typename: 'ApiTokenSecret',
						secret,
						token: {
							__typename: 'ApiToken',
							id: '0198b2f0-0000-7000-8000-0000000004b2',
							name: String(variables.name),
							scopes: variables.scopes,
							createdAt: '2026-08-17T10:00:00Z',
							lastUsedAt: null,
							expiresAt: '2026-09-16T10:00:00Z',
						},
					},
				},
			})
		}),
	)
	return createRequest
}

/**
 * Fills the token form with a name and one granted area.
 */
async function fillTokenForm() {
	await userEvent.type(await screen.findByLabelText('Name (Required)'), 'automation')
	await userEvent.click(screen.getByRole('checkbox', { name: 'Read tasks' }))
}

/**
 * Returns the breadcrumb that leads to the token list.
 * @returns The link.
 */
async function tokensBreadcrumb() {
	const breadcrumbs = await screen.findByRole('navigation', { name: 'Breadcrumbs' })
	return within(breadcrumbs).getByRole('link', { name: 'API tokens' })
}

/** ENGLISH_AREAS names each core area in English, keyed by its value. */
const ENGLISH_AREAS = {
	contacts: 'contacts',
	events: 'events',
	meta: 'meta',
	tasks: 'tasks',
	users: 'users',
	webhooks: 'webhooks',
}

/** SPANISH_AREAS names each core area in Spanish, keyed by its value. */
const SPANISH_AREAS = {
	contacts: 'contactos',
	events: 'eventos',
	meta: 'metadatos',
	tasks: 'tareas',
	users: 'usuarios',
	webhooks: 'webhooks',
}

/** boxLabels returns the read and write box labels of the core areas and every area the plugins grant, by value. */
function boxLabels(
	core: Record<string, string>,
	granting: readonly Pick<FrontendPlugin, 'tokenAreas'>[],
	[read, write]: [string, string],
): string[] {
	return [
		...Object.entries(core).map(([value, label]) => ({ value, label })),
		...granting.flatMap((plugin) => plugin.tokenAreas ?? []),
	]
		.sort((left, right) => (left.value < right.value ? -1 : 1))
		.flatMap((area) => [`${read} ${area.label}`, `${write} ${area.label}`])
}

/** expectBoxNames checks that the checkboxes on the screen carry the given accessible names, in order. */
function expectBoxNames(names: string[]) {
	const boxes = screen.getAllByRole('checkbox')
	expect(boxes).toHaveLength(names.length)
	boxes.forEach((box, index) => expect(box).toHaveAccessibleName(names[index]))
}

beforeEach(serveEmptyTokenList)

test('the expected boxes hold the core areas and every area a plugin grants, by value', () => {
	const granting = [{ tokenAreas: [{ value: 'notes', label: 'Notes' }] }, {}]

	expect(boxLabels({ tasks: 'tasks', contacts: 'contacts' }, granting, ['Read', 'Write'])).toEqual([
		'Read contacts',
		'Write contacts',
		'Read Notes',
		'Write Notes',
		'Read tasks',
		'Write tasks',
	])
})

test('serves the new token screen at /users/tokens/new', async () => {
	renderAt('/users/tokens/new')

	expect(await screen.findByRole('heading', { level: 1, name: 'Add Token' })).toBeInTheDocument()
})

test('sets Create token last in the title box of the bar, compact, naming the form of the token fields', async () => {
	renderAt('/users/tokens/new')
	await screen.findByRole('heading', { level: 1, name: 'Add Token' })

	const createButton = screen.getByRole('button', { name: 'Create token' })
	const titleBox = createButton.closest('.godmin-bar__box') as HTMLElement
	expect(titleBox).not.toBeNull()
	expect(within(titleBox).getAllByRole('button').at(-1)).toBe(createButton)
	expect([...createButton.classList]).toEqual(expect.arrayContaining(compactClasses()))
	const tokenForm = screen.getByLabelText('Name (Required)').closest('form') as HTMLFormElement
	expect(createButton).toHaveAttribute('type', 'submit')
	expect(createButton).toHaveAttribute('form', tokenForm.id)
	expect(tokenForm).toContainElement(screen.getByRole('group', { name: 'Areas' }))
	expect(tokenForm).toContainElement(screen.getByRole('checkbox', { name: 'Read tasks' }))
	expect(tokenForm).toContainElement(screen.getByLabelText('Expires'))
})

test('leads the breadcrumb back to the token list', async () => {
	const { router } = renderWithRouterAt('/users/tokens/new')
	const tokensLink = await tokensBreadcrumb()

	expect(tokensLink).toHaveAttribute('href', '/users/tokens')
	expect(tokensLink).not.toHaveAttribute('aria-current')
	await userEvent.click(tokensLink)

	await waitFor(() => expect(router.state.location.pathname).toBe('/users/tokens'))
})

test('keeps the breadcrumb beside the secret once the token is minted', async () => {
	serveTokenCreate()
	renderAt('/users/tokens/new')

	await fillTokenForm()
	await userEvent.click(screen.getByRole('button', { name: 'Create token' }))
	await screen.findByText(secret)

	expect(await tokensBreadcrumb()).toHaveAttribute('href', '/users/tokens')
})

test('names each core area and every wired plugin area in its read and write boxes', async () => {
	renderAt('/users/tokens/new')

	await screen.findByRole('checkbox', { name: 'Read contacts' })
	expectBoxNames(boxLabels(ENGLISH_AREAS, plugins, ['Read', 'Write']))
})

test('names each area in Spanish inside the Spanish read and write boxes', async () => {
	server.use(graphql.query('AppLocale', () => HttpResponse.json({ data: { locale: 'es-ES' } })))
	await startAppLocale()
	onTestFinished(() => resetLocale())
	renderAt('/users/tokens/new')

	await screen.findByRole('checkbox', { name: 'Leer contactos' })
	expectBoxNames(boxLabels(SPANISH_AREAS, plugins, ['Leer', 'Escribir']))
})

test('says in Spanish under the Write email box what writing the email area does', async () => {
	server.use(graphql.query('AppLocale', () => HttpResponse.json({ data: { locale: 'es-ES' } })))
	await startAppLocale()
	onTestFinished(() => resetLocale())
	renderAt('/users/tokens/new')

	expect(await screen.findByRole('checkbox', { name: 'Escribir correo electrónico' })).toHaveAccessibleDescription(
		'Lee el correo. Con el token de un administrador, también borra correos y sus archivos. No envía correo.',
	)
})

test('gives the Write box of an area without a description none', async () => {
	renderAt('/users/tokens/new')

	expect(await screen.findByRole('checkbox', { name: 'Write tasks' })).toHaveAccessibleDescription('')
})

/** missingAreaMessage is the words the page shows under Areas once Create token is pressed with no area ticked. */
const missingAreaMessage = 'Choose at least one area the token reaches.'

test('leaves Create token on before a name and an area are given', async () => {
	renderAt('/users/tokens/new')

	expect(await screen.findByRole('button', { name: 'Create token' })).not.toHaveAttribute('aria-disabled', 'true')
})

test('marks Name as required in its label', async () => {
	renderAt('/users/tokens/new')

	expect(await screen.findByLabelText('Name (Required)')).toBeRequired()
})

test('shows the words under an empty Name once Create token is pressed, and sends nothing', async () => {
	const createRequest = serveTokenCreate()
	renderAt('/users/tokens/new')

	await userEvent.click(await screen.findByRole('checkbox', { name: 'Read tasks' }))
	await userEvent.click(screen.getByRole('button', { name: 'Create token' }))

	const nameField = screen.getByLabelText('Name (Required)')
	await waitFor(() => expect(nameField).toHaveAccessibleDescription('A token needs a name.'))
	expect(nameField).toHaveFocus()
	expect(createRequest.variables).toBeNull()
})

test('says to choose an area once Create token is pressed with no area ticked, and sends nothing', async () => {
	const createRequest = serveTokenCreate()
	renderAt('/users/tokens/new')

	await userEvent.type(await screen.findByLabelText('Name (Required)'), 'automation')
	await userEvent.click(screen.getByRole('button', { name: 'Create token' }))

	expect(await screen.findByText(missingAreaMessage)).toBeInTheDocument()
	await waitFor(() =>
		expect(screen.getByRole('group', { name: 'Areas' })).toHaveAccessibleDescription(missingAreaMessage),
	)
	expect(createRequest.variables).toBeNull()
})

test('draws the words about a missing area as it draws the words under an empty Name', async () => {
	serveTokenCreate()
	renderAt('/users/tokens/new')

	const createButton = await screen.findByRole('button', { name: 'Create token' })
	await userEvent.click(createButton)
	const missingNameClasses = [...(await screen.findByText('A token needs a name.')).classList]

	await userEvent.type(screen.getByLabelText('Name (Required)'), 'automation')
	await userEvent.click(createButton)

	expect(await screen.findByText(missingAreaMessage)).toHaveClass(...missingNameClasses)
})

test('moves the focus to the first area box when Create token is pressed with no area ticked', async () => {
	serveTokenCreate()
	renderAt('/users/tokens/new')

	await userEvent.type(await screen.findByLabelText('Name (Required)'), 'automation')
	await userEvent.click(screen.getByRole('button', { name: 'Create token' }))

	const areaBoxes = within(screen.getByRole('group', { name: 'Areas' })).getAllByRole('checkbox')
	await waitFor(() => expect(areaBoxes[0]).toHaveFocus())
})

test('takes the words about a missing area away once an area is ticked', async () => {
	serveTokenCreate()
	renderAt('/users/tokens/new')
	await userEvent.type(await screen.findByLabelText('Name (Required)'), 'automation')
	await userEvent.click(screen.getByRole('button', { name: 'Create token' }))
	await screen.findByText(missingAreaMessage)

	await userEvent.click(screen.getByRole('checkbox', { name: 'Read tasks' }))

	expect(screen.queryByText(missingAreaMessage)).not.toBeInTheDocument()
	await waitFor(() => expect(screen.getByRole('group', { name: 'Areas' })).toHaveAccessibleDescription(''))
})

test('gives an area back when its box is unticked', async () => {
	const createRequest = serveTokenCreate()
	renderAt('/users/tokens/new')

	await userEvent.type(await screen.findByLabelText('Name (Required)'), 'automation')
	const readTasksBox = screen.getByRole('checkbox', { name: 'Read tasks' })
	await userEvent.click(readTasksBox)
	const createButton = screen.getByRole('button', { name: 'Create token' })

	await userEvent.click(readTasksBox)
	await userEvent.click(createButton)

	expect(readTasksBox).not.toBeChecked()
	expect(await screen.findByText(missingAreaMessage)).toBeInTheDocument()
	expect(createRequest.variables).toBeNull()
})

test('mints the token with the areas ticked and the lifetime chosen', async () => {
	const createRequest = serveTokenCreate()
	renderAt('/users/tokens/new')

	await fillTokenForm()
	await userEvent.click(screen.getByRole('button', { name: 'Create token' }))

	await screen.findByText(secret)
	expect(createRequest.variables).toEqual({ name: 'automation', scopes: ['tasks:read'], ttlDays: 90 })
})

test('grants writing without ticking reading, because writing implies it', async () => {
	const createRequest = serveTokenCreate()
	renderAt('/users/tokens/new')

	await userEvent.type(await screen.findByLabelText('Name (Required)'), 'automation')
	await userEvent.click(screen.getByRole('checkbox', { name: 'Write tasks' }))
	await userEvent.click(screen.getByRole('button', { name: 'Create token' }))

	await screen.findByText(secret)
	expect(createRequest.variables?.scopes).toEqual(['tasks:write'])
})

test('asks for a plugin area and a core one in order of their names, whatever order they were ticked in', async () => {
	const createRequest = serveTokenCreate()
	renderAt('/users/tokens/new')

	await userEvent.type(await screen.findByLabelText('Name (Required)'), 'automation')
	await userEvent.click(screen.getByRole('checkbox', { name: 'Write WhatsApp' }))
	await userEvent.click(screen.getByRole('checkbox', { name: 'Read contacts' }))
	await userEvent.click(screen.getByRole('button', { name: 'Create token' }))

	await screen.findByText(secret)
	expect(createRequest.variables?.scopes).toEqual(['contacts:read', 'whatsapp:write'])
})

test('mints a token that never expires when asked', async () => {
	const createRequest = serveTokenCreate()
	renderAt('/users/tokens/new')

	await fillTokenForm()
	await userEvent.selectOptions(screen.getByLabelText('Expires'), 'never')
	await userEvent.click(screen.getByRole('button', { name: 'Create token' }))

	await screen.findByText(secret)
	expect(createRequest.variables?.ttlDays).toBeNull()
})

test('shows the secret once and warns it is never shown again', async () => {
	serveTokenCreate()
	renderAt('/users/tokens/new')

	await fillTokenForm()
	await userEvent.click(screen.getByRole('button', { name: 'Create token' }))

	expect(await screen.findByText(secret)).toBeInTheDocument()
	expect(screen.getByText(/never shown again/)).toBeInTheDocument()
	expect(screen.queryByRole('button', { name: 'Create token' })).not.toBeInTheDocument()
	expect(screen.getByRole('heading', { level: 1, name: 'Add Token' })).toBeInTheDocument()
})

test('copies the secret to the clipboard', async () => {
	const writeText = vi.fn().mockResolvedValue(undefined)
	vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
	serveTokenCreate()
	renderAt('/users/tokens/new')

	await fillTokenForm()
	await userEvent.click(screen.getByRole('button', { name: 'Create token' }))
	await userEvent.click(await screen.findByRole('button', { name: 'Copy secret' }))

	expect(writeText).toHaveBeenCalledWith(secret)
	expect(await screen.findByText('Copied.')).toBeInTheDocument()
	vi.unstubAllGlobals()
})

test('says so when the clipboard refuses the secret', async () => {
	const writeText = vi.fn().mockRejectedValue(new Error('denied'))
	vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
	serveTokenCreate()
	renderAt('/users/tokens/new')

	await fillTokenForm()
	await userEvent.click(screen.getByRole('button', { name: 'Create token' }))
	await userEvent.click(await screen.findByRole('button', { name: 'Copy secret' }))

	expect(await screen.findByText('Copy it by hand.')).toBeInTheDocument()
	vi.unstubAllGlobals()
})

/** emptyNameAnswer is the answer the server gives a mint with no name. */
const emptyNameAnswer = {
	data: null,
	errors: [{ message: 'apitoken: empty name', extensions: { code: 'VALIDATION', reason: 'token_name_required' } }],
}

test('says under the name what the server said about it, and takes it away as the reader edits', async () => {
	configureAppErrorText()
	server.use(graphql.mutation('ApiTokenCreate', () => HttpResponse.json(emptyNameAnswer)))
	renderAt('/users/tokens/new')

	await fillTokenForm()
	await userEvent.click(screen.getByRole('button', { name: 'Create token' }))

	await screen.findByText('A token needs a name.')
	const nameField = screen.getByLabelText('Name (Required)')
	expect(nameField).toHaveAccessibleDescription('A token needs a name.')
	expect(nameField).toHaveFocus()
	expect(document.querySelector('.godmin-toast')).toBeNull()

	await userEvent.type(nameField, 's')

	await waitFor(() => expect(screen.queryByText('A token needs a name.')).not.toBeInTheDocument())
})

test('says aloud what the server said about the name as the focus moves there', async () => {
	configureAppErrorText()
	server.use(graphql.mutation('ApiTokenCreate', () => HttpResponse.json(emptyNameAnswer)))
	renderAt('/users/tokens/new')

	await fillTokenForm()
	await userEvent.click(screen.getByRole('button', { name: 'Create token' }))

	await waitFor(() => expect(getAnnouncement('assertive')).toContain('A token needs a name.'))
	expect(screen.getByLabelText('Name (Required)')).toHaveFocus()
})

test('says in a toast what the server said about a name the reader changed while the mint was on its way', async () => {
	configureAppErrorText()
	const createAnswerGate = gate()
	server.use(
		graphql.mutation('ApiTokenCreate', async () => {
			await createAnswerGate.held
			return HttpResponse.json(emptyNameAnswer)
		}),
	)
	renderAt('/users/tokens/new')

	await fillTokenForm()
	await userEvent.click(screen.getByRole('button', { name: 'Create token' }))
	const nameField = screen.getByLabelText('Name (Required)')
	await userEvent.type(nameField, 's')
	createAnswerGate.release()

	expect(
		await screen.findByText('Could not create the token. A token needs a name.', { selector: '.godmin-toast' }),
	).toBeInTheDocument()
	expect(nameField).toBeValid()
	expect(nameField).toHaveValue('automations')
})

test('says in a toast what the server said when it is about no field', async () => {
	server.use(
		graphql.mutation('ApiTokenCreate', () =>
			HttpResponse.json({
				data: null,
				errors: [{ message: 'apitoken: malformed scope', extensions: { code: 'VALIDATION' } }],
			}),
		),
	)
	renderAt('/users/tokens/new')

	await fillTokenForm()
	await userEvent.click(screen.getByRole('button', { name: 'Create token' }))

	expect(
		await screen.findByText('Could not create the token. apitoken: malformed scope', { selector: '.godmin-toast' }),
	).toBeInTheDocument()
	expect(screen.queryByRole('alert')).not.toBeInTheDocument()
	expect(screen.getByLabelText('Name (Required)')).toBeValid()
})

test('says in a toast that the token could not be created when the failure is about no field', async () => {
	server.use(
		graphql.mutation('ApiTokenCreate', () =>
			HttpResponse.json({ data: null, errors: [{ message: 'internal error' }] }),
		),
	)
	renderAt('/users/tokens/new')

	await fillTokenForm()
	await userEvent.click(screen.getByRole('button', { name: 'Create token' }))

	expect(await screen.findByText('Could not create the token.', { selector: '.godmin-toast' })).toBeInTheDocument()
	expect(screen.queryByRole('alert')).not.toBeInTheDocument()
	expect(screen.getByLabelText('Name (Required)')).toHaveValue('automation')
	expect(screen.getByRole('checkbox', { name: 'Read tasks' })).toBeChecked()
	await waitFor(() =>
		expect(screen.getByRole('button', { name: 'Create token' })).not.toHaveAttribute('aria-disabled', 'true'),
	)
})
