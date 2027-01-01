// SPDX-License-Identifier: AGPL-3.0-or-later

import { HttpResponse, graphql, server, textClasses } from '@alphone/frontend-sdk/testing'
import { getAnnouncement } from '@gopherium/godmin/testing'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { resetLocaleData, setLocaleData } from '@wordpress/i18n'
import { afterEach, beforeEach, expect, onTestFinished, test } from 'vitest'

import { sessionQueryKey } from '@gopherium/react-auth'
import { configureAppErrorText } from '../i18n/errors'
import { createAppRouter } from '../router'
import {
	anaID,
	brunoID,
	detailFor,
	identityID1,
	identityID2,
	serveAnaGarcia,
} from './contactScreen'
import { gate } from './gate'
import { busyClasses, compactClasses, renderAt, renderWithRouterAt } from './render'
import { failureNoticeTitle } from './saveFailedNotice'

/**
 * Waits for the question the page asks before it leaves an unsaved name.
 * @returns The question.
 */
function discardQuestion() {
	return screen.findByRole('alertdialog', { name: 'Discard changes?' })
}

/**
 * Serves the contacts list empty, so a test can land on it.
 */
function serveEmptyList() {
	server.use(
		graphql.query('ContactPage', () =>
			HttpResponse.json({ data: { contactPage: { __typename: 'ContactPage', items: [], total: 0, limit: 20 } } }),
		),
	)
}

/**
 * Serves a contact named Ana García whose name a rename changes, trimmed as the server stores it.
 * @param renameAnswerGate - The gate that holds the answer of each rename, if any.
 * @returns The way to rename the contact to Maria Perez on the server.
 */
function serveRenames(renameAnswerGate?: ReturnType<typeof gate>) {
	let serverName = 'Ana García'
	server.use(
		graphql.query('ContactDetail', ({ variables }) =>
			HttpResponse.json({ data: { contact: detailFor(String(variables.id), serverName, []) } }),
		),
		graphql.mutation('RenameContact', async ({ variables }) => {
			await renameAnswerGate?.held
			serverName = String(variables.name).trim()
			return HttpResponse.json({
				data: { renameContact: { __typename: 'Contact', id: String(variables.id), name: serverName } },
			})
		}),
	)
	return () => {
		serverName = 'Maria Perez'
	}
}

/**
 * Returns the link of the page's breadcrumbs that leads to the contacts.
 * @returns The link.
 */
function contactsCrumb() {
	return within(screen.getByRole('navigation', { name: 'Breadcrumbs' })).getByRole('link', { name: 'Contacts' })
}

/** The answer of a rename the server rejects. */
const rejectedRenameAnswer = {
	data: null,
	errors: [{ message: 'invalid contact details', extensions: { code: 'VALIDATION' } }],
}

/** The answer of a rename that fails for a reason about no field. */
const badGatewayAnswer = { data: null, errors: [{ message: 'bad gateway' }] }

/**
 * Opens the contact, edits its name and presses Save changes.
 * @returns The name field.
 */
async function saveEditedName() {
	renderAt(`/contacts/${anaID}`)
	const nameField = await screen.findByLabelText('Name (Required)')
	await userEvent.type(nameField, ' Ltd')
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
	return nameField
}

afterEach(() => {
	resetLocaleData(undefined, 'alphone-whatsapp')
})

beforeEach(serveAnaGarcia)

test('loads the contact page in a chunk of its own, off the first paint', () => {
	const { component } = createAppRouter().routesById['/contacts/$contactId'].options

	expect(typeof (component as { preload?: unknown }).preload).toBe('function')
})

test('creates a contact, confirms it and opens its detail', async () => {
	const newContactID = '0198c000-0000-7000-8000-000000000009'
	server.use(
		graphql.mutation('CreateContact', () =>
			HttpResponse.json({
				data: { createContact: { __typename: 'Contact', id: newContactID, name: 'New Ltd' } },
			}),
		),
		graphql.query('ContactDetail', () =>
			HttpResponse.json({ data: { contact: detailFor(newContactID, 'New Ltd', []) } }),
		),
	)
	renderAt('/contacts/new')
	const createButton = await screen.findByRole('button', { name: 'Create contact' })

	await userEvent.type(screen.getByLabelText('Name (Required)'), 'New Ltd')
	await userEvent.click(createButton)

	expect(
		await screen.findByRole('heading', { name: 'New Ltd' }),
	).toBeInTheDocument()
	expect(screen.getByText('No identities yet.')).toBeInTheDocument()
	expect(screen.getByText('Contact added.')).toBeInTheDocument()
})

test('reports invalid contact details on create', async () => {
	server.use(
		graphql.mutation('CreateContact', () =>
			HttpResponse.json({
				data: null,
				errors: [{ message: 'name is required', extensions: { code: 'VALIDATION' } }],
			}),
		),
	)
	renderAt('/contacts/new')
	const nameField = await screen.findByLabelText('Name (Required)')

	await userEvent.type(nameField, 'X')
	await userEvent.click(screen.getByRole('button', { name: 'Create contact' }))

	await screen.findByText('name is required')
	expect(nameField).toHaveAccessibleDescription('name is required')
	expect(nameField).toHaveFocus()
	expect(document.querySelector('.godmin-toast')).toBeNull()

	await userEvent.type(nameField, 'Y')

	await waitFor(() => expect(screen.queryByText('name is required')).not.toBeInTheDocument())
})

test('says aloud what the server said about a new contact name as the focus moves there', async () => {
	server.use(
		graphql.mutation('CreateContact', () =>
			HttpResponse.json({
				data: null,
				errors: [{ message: 'name is required', extensions: { code: 'VALIDATION' } }],
			}),
		),
	)
	renderAt('/contacts/new')

	const nameField = await screen.findByLabelText('Name (Required)')
	await userEvent.type(nameField, 'Maria Perez')
	await userEvent.click(screen.getByRole('button', { name: 'Create contact' }))

	await waitFor(() => expect(getAnnouncement('assertive')).toContain('name is required'))
	expect(nameField).toHaveFocus()
})

test('says in a toast that the contact could not be created when the failure is about no field', async () => {
	server.use(
		graphql.mutation('CreateContact', () =>
			HttpResponse.json({ data: null, errors: [{ message: 'internal error' }] }),
		),
	)
	renderAt('/contacts/new')
	const nameField = await screen.findByLabelText('Name (Required)')

	await userEvent.type(nameField, 'X')
	await userEvent.click(screen.getByRole('button', { name: 'Create contact' }))

	expect(await screen.findByText('Could not create the contact.', { selector: '.godmin-toast' })).toBeInTheDocument()
	expect(screen.queryByText('Contact added.')).not.toBeInTheDocument()
	expect(nameField).toHaveValue('X')
	await waitFor(() =>
		expect(screen.getByRole('button', { name: 'Create contact' })).not.toHaveAttribute('aria-disabled', 'true'),
	)
})

test('drops the session when the create is unauthorized', async () => {
	server.use(
		graphql.mutation('CreateContact', () =>
			HttpResponse.json({
				data: null,
				errors: [{ message: 'no session', extensions: { code: 'UNAUTHENTICATED' } }],
			}),
		),
	)
	const queryClient = renderAt('/contacts/new')

	await userEvent.type(await screen.findByLabelText('Name (Required)'), 'X')
	await userEvent.click(screen.getByRole('button', { name: 'Create contact' }))

	await waitFor(() =>
		expect(queryClient.getQueryData(sessionQueryKey)).toBeNull(),
	)
})

test('sets Create contact last in the title box of the bar, compact, naming the form of the Name field', async () => {
	renderAt('/contacts/new')
	const nameForm = (await screen.findByLabelText('Name (Required)')).closest('form') as HTMLFormElement

	const createButton = screen.getByRole('button', { name: 'Create contact' })
	const titleBox = createButton.closest('.godmin-bar__box') as HTMLElement
	expect(titleBox).not.toBeNull()
	expect(within(titleBox).getAllByRole('button').at(-1)).toBe(createButton)
	expect([...createButton.classList]).toEqual(expect.arrayContaining(compactClasses()))
	expect(createButton).toHaveAttribute('type', 'submit')
	expect(nameForm.id).not.toBe('')
	expect(createButton).toHaveAttribute('form', nameForm.id)
})

test('draws the Name field of a new contact in a stacked form with no form row', async () => {
	renderAt('/contacts/new')
	const nameField = await screen.findByLabelText('Name (Required)')

	const nameForm = nameField.closest('form') as HTMLFormElement
	expect(nameForm).toHaveClass('godmin-form')
	expect(nameForm).not.toHaveClass('godmin-form--inline')
	expect(nameForm.querySelector('.godmin-form__row')).toBeNull()
	expect(nameForm).not.toContainElement(screen.getByRole('button', { name: 'Create contact' }))
})

test('leaves Create contact on before a name is typed', async () => {
	renderAt('/contacts/new')

	expect(await screen.findByRole('button', { name: 'Create contact' })).not.toHaveAttribute('aria-disabled', 'true')
})

test('marks Name as required in its label', async () => {
	renderAt('/contacts/new')

	expect(await screen.findByLabelText('Name (Required)')).toBeRequired()
})

test('shows the words under an empty Name once Create contact is pressed, and sends nothing', async () => {
	let createCount = 0
	server.use(
		graphql.mutation('CreateContact', () => {
			createCount += 1
			return HttpResponse.json({ data: { createContact: { __typename: 'Contact', id: anaID, name: '' } } })
		}),
	)
	renderAt('/contacts/new')
	const nameField = await screen.findByLabelText('Name (Required)')
	expect(nameField).toHaveAccessibleDescription('')

	await userEvent.click(screen.getByRole('button', { name: 'Create contact' }))

	await waitFor(() => expect(nameField).toHaveAccessibleDescription('A contact needs a name.'))
	expect(nameField).toHaveFocus()
	expect(createCount).toBe(0)
	expect(screen.queryByText('Contact added.')).not.toBeInTheDocument()
})

test('takes a name of spaces only for an empty one', async () => {
	let createCount = 0
	server.use(
		graphql.mutation('CreateContact', () => {
			createCount += 1
			return HttpResponse.json({ data: { createContact: { __typename: 'Contact', id: anaID, name: '   ' } } })
		}),
	)
	renderAt('/contacts/new')
	const nameField = await screen.findByLabelText('Name (Required)')

	await userEvent.type(nameField, '   ')
	await userEvent.click(screen.getByRole('button', { name: 'Create contact' }))

	await waitFor(() => expect(nameField).toHaveAccessibleDescription('A contact needs a name.'))
	expect(nameField).toHaveFocus()
	expect(createCount).toBe(0)
	expect(screen.queryByText('Contact added.')).not.toBeInTheDocument()
})

test('shows the contact detail with its identities', async () => {
	renderAt(`/contacts/${anaID}`)

	expect(
		await screen.findByRole('heading', { name: 'Ana García' }),
	).toBeInTheDocument()
	expect(screen.getByText('WhatsApp: 184467235 (Ana G)')).toBeInTheDocument()
	expect(screen.getByText('WhatsApp: 184467236')).toBeInTheDocument()
	expect(screen.getByText('Created 06/07/2026')).toBeInTheDocument()
})

test('names each identity channel by its name instead of its key', async () => {
	server.use(
		graphql.query('ContactDetail', ({ variables }) =>
			HttpResponse.json({
				data: {
					contact: detailFor(String(variables.id), 'Maria Perez', [
						{ id: identityID1, channel: 'email', identifier: 'maria.perez@example.com', display_name: 'Maria Perez' },
						{ id: identityID2, channel: 'phone', identifier: '184467235', display_name: '' },
					]),
				},
			}),
		),
	)
	renderAt(`/contacts/${anaID}`)
	await screen.findByRole('heading', { name: 'Maria Perez' })

	expect(screen.getByText('Email: maria.perez@example.com (Maria Perez)')).toBeInTheDocument()
	expect(screen.getByText('Phone: 184467235')).toBeInTheDocument()
	expect(screen.queryByText(/^(email|phone):/)).not.toBeInTheDocument()
})

test('names a plugin channel in the language the page shows', async () => {
	setLocaleData({ 'contact channel\u0004WhatsApp': ['Chat app'] }, 'alphone-whatsapp')
	renderAt(`/contacts/${anaID}`)

	expect(await screen.findByText('Chat app: 184467236')).toBeInTheDocument()
})

test('shows a channel that no one names by its key', async () => {
	server.use(
		graphql.query('ContactDetail', ({ variables }) =>
			HttpResponse.json({
				data: {
					contact: detailFor(String(variables.id), 'Maria Perez', [
						{ id: identityID1, channel: 'telegram', identifier: '184467235', display_name: '' },
					]),
				},
			}),
		),
	)
	renderAt(`/contacts/${anaID}`)
	await screen.findByRole('heading', { name: 'Maria Perez' })

	expect(screen.getByText('telegram: 184467235')).toBeInTheDocument()
})

test('sets the name, the identities and the creation date in the details and the tasks in the main work', async () => {
	renderAt(`/contacts/${anaID}`)

	const created = await screen.findByText('Created 06/07/2026')
	const details = screen.getByRole('region', { name: 'Contact details' })
	expect(details).toHaveClass('godmin-page__aside')
	expect(details).toContainElement(screen.getByLabelText('Name (Required)'))
	expect(details).toContainElement(screen.getByRole('heading', { name: 'Identities' }))
	expect(details).toContainElement(screen.getByRole('list', { name: 'Identities' }))
	expect(details).toContainElement(screen.getByRole('button', { name: 'Add identity' }))
	expect(details.lastElementChild).toBe(created)
	expect(screen.getByRole('heading', { name: 'Tasks' }).closest('.godmin-page__main')).not.toBeNull()
})

test('sets the plugin panels in the main work under the tasks', async () => {
	server.use(
		graphql.query('Fields', () =>
			HttpResponse.json({
				data: {
					fields: [{
						__typename: 'FieldDefinition',
						id: '0198c000-0000-7000-8000-000000000021',
						name: 'region',
						label: 'Region',
						kind: 'TEXT',
						subFields: [],
					}],
				},
			}),
		),
		graphql.query('ContactFieldValues', ({ variables }) =>
			HttpResponse.json({ data: { contact: { __typename: 'Contact', id: variables.id, region: null } } }),
		),
	)
	renderAt(`/contacts/${anaID}`)

	const fields = await screen.findByRole('heading', { name: 'Fields' })
	expect(fields.closest('.godmin-page__main')).not.toBeNull()
	const tasks = screen.getByRole('heading', { name: 'Tasks' })
	expect(tasks.compareDocumentPosition(fields) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

test('sets the section headings a size above the field labels', async () => {
	const largeHeadingClasses = textClasses('heading-lg')
	renderAt(`/contacts/${anaID}`)
	await screen.findByRole('heading', { level: 1, name: 'Ana García' })

	const identitiesHeading = screen.getByRole('heading', { level: 2, name: 'Identities' })
	const tasksHeading = screen.getByRole('heading', { level: 2, name: 'Tasks' })
	expect([...identitiesHeading.classList]).toEqual(expect.arrayContaining(largeHeadingClasses))
	expect([...tasksHeading.classList]).toEqual(expect.arrayContaining(largeHeadingClasses))
})

test('renames a contact', async () => {
	let serverName = 'Ana García'
	server.use(
		graphql.query('ContactDetail', ({ variables }) =>
			HttpResponse.json({
				data: { contact: detailFor(String(variables.id), serverName, []) },
			}),
		),
		graphql.mutation('RenameContact', ({ variables }) => {
			serverName = String(variables.name)
			return HttpResponse.json({
				data: {
					renameContact: {
						__typename: 'Contact',
						id: String(variables.id),
						name: serverName,
					},
				},
			})
		}),
	)
	renderAt(`/contacts/${anaID}`)
	const nameField = await screen.findByLabelText('Name (Required)')
	await userEvent.clear(nameField)
	expect(screen.getByRole('button', { name: 'Save changes' })).not.toHaveAttribute(
		'aria-disabled',
		'true',
	)

	await userEvent.type(nameField, 'Ana García Ltd')
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

	expect(await screen.findByText('Name updated.')).toBeInTheDocument()
	expect(screen.getByRole('heading', { name: 'Ana García Ltd' })).toBeInTheDocument()
	expect(nameField).toHaveValue('Ana García Ltd')
})

test('saves the name when the reader presses Enter in its field', async () => {
	serveRenames()
	renderAt(`/contacts/${anaID}`)

	await userEvent.type(await screen.findByLabelText('Name (Required)'), ' Ltd{Enter}')

	expect(await screen.findByText('Name updated.')).toBeInTheDocument()
	expect(screen.getByRole('heading', { name: 'Ana García Ltd' })).toBeInTheDocument()
})

test('sets Save changes last in the title box of the bar, compact and off while the name is clean', async () => {
	renderAt(`/contacts/${anaID}`)
	await screen.findByRole('heading', { name: 'Ana García' })

	const saveButton = screen.getByRole('button', { name: 'Save changes' })
	const titleBox = saveButton.closest('.godmin-bar__box') as HTMLElement
	expect(titleBox).not.toBeNull()
	expect(within(titleBox).getAllByRole('button').at(-1)).toBe(saveButton)
	expect([...saveButton.classList]).toEqual(expect.arrayContaining(compactClasses()))
	expect(saveButton).toHaveAttribute('aria-disabled', 'true')
})

test('reads Save changes on the page Save of a contact', async () => {
	renderAt(`/contacts/${anaID}`)
	const nameForm = (await screen.findByLabelText('Name (Required)')).closest('form') as HTMLFormElement

	expect(screen.getByRole('button', { name: 'Save changes' })).toHaveAttribute('form', nameForm.id)
})

test('says Saving changes to a screen reader while the rename runs', async () => {
	server.use(graphql.mutation('RenameContact', () => new Promise(() => {})))
	renderAt(`/contacts/${anaID}`)

	await userEvent.type(await screen.findByLabelText('Name (Required)'), ' Ltd{Enter}')

	await waitFor(() => expect(getAnnouncement()).toContain('Saving changes'))
})

test('turns Save changes on after an edit and off again when the name reads as saved', async () => {
	renderAt(`/contacts/${anaID}`)
	const nameField = await screen.findByLabelText('Name (Required)')
	const saveButton = screen.getByRole('button', { name: 'Save changes' })

	await userEvent.type(nameField, ' Ltd')
	expect(saveButton).not.toHaveAttribute('aria-disabled', 'true')

	await userEvent.type(nameField, '{Backspace}{Backspace}{Backspace}{Backspace}')
	expect(saveButton).toHaveAttribute('aria-disabled', 'true')
})

test('marks the name field as required', async () => {
	renderAt(`/contacts/${anaID}`)

	const nameField = await screen.findByLabelText('Name (Required)')

	expect(nameField).toBeRequired()
})

test('keeps Save changes on while the edited name is blank', async () => {
	renderAt(`/contacts/${anaID}`)
	const nameField = await screen.findByLabelText('Name (Required)')

	await userEvent.clear(nameField)

	expect(screen.getByRole('button', { name: 'Save changes' })).not.toHaveAttribute('aria-disabled', 'true')
})

test(
	'sends no rename and says A contact needs a name under the field when Save changes is pressed on a blank name',
	async () => {
		let renameCount = 0
		server.use(
			graphql.mutation('RenameContact', () => {
				renameCount += 1
				return HttpResponse.json({ data: { renameContact: { __typename: 'Contact', id: anaID, name: '' } } })
			}),
		)
		renderAt(`/contacts/${anaID}`)
		const nameField = await screen.findByLabelText('Name (Required)')

		await userEvent.clear(nameField)
		await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

		await waitFor(() => expect(nameField).toHaveAccessibleDescription('A contact needs a name.'))
		expect(renameCount).toBe(0)
		expect(screen.queryByText('Name updated.')).not.toBeInTheDocument()
	},
)

test('sends no rename when Save changes is pressed on a name of spaces only', async () => {
	let renameCount = 0
	server.use(
		graphql.mutation('RenameContact', () => {
			renameCount += 1
			return HttpResponse.json({ data: { renameContact: { __typename: 'Contact', id: anaID, name: '   ' } } })
		}),
	)
	renderAt(`/contacts/${anaID}`)
	const nameField = await screen.findByLabelText('Name (Required)')

	await userEvent.clear(nameField)
	await userEvent.type(nameField, '   ')
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

	await waitFor(() => expect(nameField).toHaveAccessibleDescription('A contact needs a name.'))
	expect(renameCount).toBe(0)
	expect(screen.queryByText('Name updated.')).not.toBeInTheDocument()
})

test('keeps the name field editable while the rename runs', async () => {
	server.use(graphql.mutation('RenameContact', () => new Promise(() => {})))
	renderAt(`/contacts/${anaID}`)
	const nameField = await screen.findByLabelText('Name (Required)')
	const saveButton = screen.getByRole('button', { name: 'Save changes' })

	await userEvent.type(nameField, ' Ltd')
	await userEvent.click(saveButton)
	await waitFor(() => expect([...saveButton.classList]).toEqual(expect.arrayContaining(busyClasses())))
	await userEvent.type(nameField, ' Inc')

	expect(nameField).not.toHaveAttribute('readonly')
	expect(nameField).toHaveValue('Ana García Ltd Inc')
	expect(saveButton).toHaveAttribute('aria-disabled', 'true')
})

test('keeps a name typed while the rename runs as an unsaved change once the rename lands', async () => {
	const renameAnswerGate = gate()
	serveRenames(renameAnswerGate)
	renderAt(`/contacts/${anaID}`)
	const nameField = await screen.findByLabelText('Name (Required)')
	const nameTypedDuringRename = 'Maria Perez'

	await userEvent.type(nameField, ' Ltd')
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
	await userEvent.clear(nameField)
	await userEvent.type(nameField, nameTypedDuringRename)
	renameAnswerGate.release()

	expect(await screen.findByText('Name updated.')).toBeInTheDocument()
	expect(nameField).toHaveValue(nameTypedDuringRename)
	expect(screen.getByRole('heading', { level: 1, name: nameTypedDuringRename })).toBeInTheDocument()
	expect(screen.getByRole('button', { name: 'Save changes' })).not.toHaveAttribute('aria-disabled', 'true')
})

test('keeps a name typed back to the stored name while the rename runs as an unsaved change', async () => {
	const renameAnswerGate = gate()
	serveRenames(renameAnswerGate)
	renderAt(`/contacts/${anaID}`)
	const nameField = await screen.findByLabelText('Name (Required)')
	const saveButton = screen.getByRole('button', { name: 'Save changes' })

	await userEvent.type(nameField, ' Ltd')
	await userEvent.click(saveButton)
	await userEvent.type(nameField, '{Backspace}{Backspace}{Backspace}{Backspace}')
	renameAnswerGate.release()

	expect(await screen.findByText('Name updated.')).toBeInTheDocument()
	await waitFor(() => expect(saveButton).not.toHaveAttribute('aria-disabled', 'true'))
	expect(nameField).toHaveValue('Ana García')
})

test('drops the draft once the rename lands when the name still reads as sent', async () => {
	const renameAnswerGate = gate()
	const renameElsewhere = serveRenames(renameAnswerGate)
	renderAt(`/contacts/${anaID}`)
	const nameField = await screen.findByLabelText('Name (Required)')

	await userEvent.type(nameField, ' Ltd')
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
	await userEvent.type(nameField, ' Inc')
	expect(nameField).toHaveValue('Ana García Ltd Inc')
	await userEvent.type(nameField, '{Backspace}{Backspace}{Backspace}{Backspace}')
	renameAnswerGate.release()
	await screen.findByText('Name updated.')
	renameElsewhere()

	await expectNewerNameAfterReread()
})

test('sends one rename when Enter is pressed again while the rename runs', async () => {
	let renameCount = 0
	const renameAnswerGate = gate()
	server.use(
		graphql.mutation('RenameContact', async ({ variables }) => {
			renameCount += 1
			await renameAnswerGate.held
			return HttpResponse.json({
				data: { renameContact: { __typename: 'Contact', id: anaID, name: String(variables.name) } },
			})
		}),
	)
	renderAt(`/contacts/${anaID}`)
	const nameField = await screen.findByLabelText('Name (Required)')

	await userEvent.type(nameField, ' Ltd{Enter}')
	await waitFor(() => expect(renameCount).toBe(1))
	await userEvent.type(nameField, '{Enter}')
	renameAnswerGate.release()

	expect(await screen.findByText('Name updated.')).toBeInTheDocument()
	expect(renameCount).toBe(1)
})

test('sends no rename when Enter is pressed on a name that reads as saved', async () => {
	const receivedNames: string[] = []
	server.use(
		graphql.mutation('RenameContact', ({ variables }) => {
			receivedNames.push(String(variables.name))
			return HttpResponse.json({
				data: { renameContact: { __typename: 'Contact', id: anaID, name: String(variables.name) } },
			})
		}),
	)
	renderAt(`/contacts/${anaID}`)
	const nameField = await screen.findByLabelText('Name (Required)')

	await userEvent.type(nameField, '{Enter}')
	await userEvent.type(nameField, ' Ltd{Enter}')

	expect(await screen.findByText('Name updated.')).toBeInTheDocument()
	expect(receivedNames).toEqual(['Ana García Ltd'])
})

test('shows the server words in the failure notice when the name changed while the rejected rename ran', async () => {
	const renameAnswerGate = gate()
	server.use(
		graphql.mutation('RenameContact', async () => {
			await renameAnswerGate.held
			return HttpResponse.json(rejectedRenameAnswer)
		}),
	)
	const nameField = await saveEditedName()
	await userEvent.type(nameField, ' Inc')
	renameAnswerGate.release()

	await screen.findByRole('button', { name: 'Try again' })
	expect(failureNoticeTitle()?.parentElement).toHaveTextContent('invalid contact details')
	expect(nameField).toHaveValue('Ana García Ltd Inc')
	expect(nameField).toBeValid()
	expect(document.querySelector('.godmin-toast')).toBeNull()
})

test('keeps the focus in the name field while Enter saves it', async () => {
	server.use(graphql.mutation('RenameContact', () => new Promise(() => {})))
	renderAt(`/contacts/${anaID}`)
	const nameField = await screen.findByLabelText('Name (Required)')
	const saveButton = screen.getByRole('button', { name: 'Save changes' })

	await userEvent.type(nameField, ' Ltd{Enter}')

	await waitFor(() => expect([...saveButton.classList]).toEqual(expect.arrayContaining(busyClasses())))
	expect(nameField).toBeEnabled()
	expect(nameField).toHaveFocus()
})

test('sets the name field alone in a stacked form', async () => {
	renderAt(`/contacts/${anaID}`)
	const nameField = await screen.findByLabelText('Name (Required)')

	const form = nameField.closest('form')
	expect(form).toHaveClass('godmin-form')
	expect(form).not.toHaveClass('godmin-form--inline')
	expect(nameField.closest('.godmin-form__row')).toBeNull()
	expect(form).not.toContainElement(screen.getByRole('button', { name: 'Save changes' }))
})

test('follows the name field in the title and falls back on Contact while it is empty', async () => {
	renderAt(`/contacts/${anaID}`)
	const nameField = await screen.findByLabelText('Name (Required)')

	await userEvent.type(nameField, ' Ltd')
	expect(screen.getByRole('heading', { level: 1, name: 'Ana García Ltd' })).toBeInTheDocument()

	await userEvent.clear(nameField)
	expect(screen.getByRole('heading', { level: 1, name: 'Contact' })).toBeInTheDocument()
})

test('stays on the contact with the typed name when the reader keeps editing', async () => {
	serveEmptyList()
	const { router } = renderWithRouterAt(`/contacts/${anaID}`)
	await userEvent.type(await screen.findByLabelText('Name (Required)'), ' Ltd')

	await userEvent.click(contactsCrumb())
	const question = await discardQuestion()
	expect(question).toHaveAccessibleDescription('The name is not saved.')
	expect(within(question).getByRole('button', { name: 'Discard' }).className).toMatch(/irreversible/)
	await userEvent.click(within(question).getByRole('button', { name: 'Keep editing' }))

	await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
	expect(router.state.location.pathname).toBe(`/contacts/${anaID}`)
	expect(screen.getByLabelText('Name (Required)')).toHaveValue('Ana García Ltd')
})

test('stays on the contact with the typed name when the reader presses Escape on the question', async () => {
	serveEmptyList()
	const { router } = renderWithRouterAt(`/contacts/${anaID}`)
	await userEvent.type(await screen.findByLabelText('Name (Required)'), ' Ltd')

	await userEvent.click(contactsCrumb())
	await discardQuestion()
	await userEvent.keyboard('{Escape}')

	await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
	expect(router.state.location.pathname).toBe(`/contacts/${anaID}`)
	expect(screen.getByLabelText('Name (Required)')).toHaveValue('Ana García Ltd')
})

test('leaves the contact when the reader discards an unsaved name', async () => {
	serveEmptyList()
	const { router } = renderWithRouterAt(`/contacts/${anaID}`)
	await userEvent.type(await screen.findByLabelText('Name (Required)'), ' Ltd')

	await userEvent.click(contactsCrumb())
	await userEvent.click(within(await discardQuestion()).getByRole('button', { name: 'Discard' }))

	await waitFor(() => expect(router.state.location.pathname).toBe('/contacts'))
})

test('asks before the sidebar leaves an unsaved name', async () => {
	const { router } = renderWithRouterAt(`/contacts/${anaID}`)
	await userEvent.type(await screen.findByLabelText('Name (Required)'), ' Ltd')

	await userEvent.click(within(screen.getByRole('navigation', { name: 'Admin' })).getByRole('link', { name: 'Tasks' }))

	expect(await discardQuestion()).toBeInTheDocument()
	expect(router.state.location.pathname).toBe(`/contacts/${anaID}`)
})

test('never asks before leaving a clean contact', async () => {
	serveEmptyList()
	const { router } = renderWithRouterAt(`/contacts/${anaID}`)
	await screen.findByRole('heading', { name: 'Ana García' })

	await userEvent.click(contactsCrumb())

	await waitFor(() => expect(router.state.location.pathname).toBe('/contacts'))
	expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
})

test('never asks before leaving a saved name', async () => {
	serveEmptyList()
	serveRenames()
	const { router } = renderWithRouterAt(`/contacts/${anaID}`)
	await userEvent.type(await screen.findByLabelText('Name (Required)'), ' Ltd')
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
	await screen.findByText('Name updated.')

	await userEvent.click(contactsCrumb())

	await waitFor(() => expect(router.state.location.pathname).toBe('/contacts'))
	expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
})

test('drops an unsaved name when the reader discards it to move on to another contact', async () => {
	server.use(
		graphql.query('ContactDetail', ({ variables }) =>
			HttpResponse.json({
				data: {
					contact: detailFor(String(variables.id), variables.id === anaID ? 'Ana García' : 'Maria Perez', []),
				},
			}),
		),
	)
	const { router } = renderWithRouterAt(`/contacts/${anaID}`)
	await userEvent.type(await screen.findByLabelText('Name (Required)'), ' Ltd')

	void router.navigate({ to: '/contacts/$contactId', params: { contactId: brunoID } })
	await userEvent.click(within(await discardQuestion()).getByRole('button', { name: 'Discard' }))

	expect(await screen.findByRole('heading', { level: 1, name: 'Maria Perez' })).toBeInTheDocument()
	expect(screen.getByLabelText('Name (Required)')).toHaveValue('Maria Perez')
})

/**
 * Watches the page from now on for a question drawn, however briefly.
 * @returns What tells whether a question has shown since the watch began.
 */
function watchForQuestion(): () => boolean {
	const questionSelector = '[role="alertdialog"]'
	let hasQuestionShown = false
	const questionObserver = new MutationObserver((changes) => {
		const addedElements = changes.flatMap(({ addedNodes }) => [...addedNodes]).filter((node) => node instanceof Element)
		hasQuestionShown ||= addedElements.some(
			(element) => element.matches(questionSelector) || element.querySelector(questionSelector) !== null,
		)
	})
	questionObserver.observe(document.body, { childList: true, subtree: true })
	onTestFinished(() => questionObserver.disconnect())
	return () => hasQuestionShown
}

/**
 * Opens the contact, edits its name, presses Save changes, then presses the Contacts breadcrumb while the rename runs,
 * and expects the page to stay with no question.
 * @param addedText - The text typed at the end of the name.
 * @returns The router, the name field and what tells whether a question has shown since the breadcrumb was pressed.
 */
async function pressContactsCrumbWhileRenaming(addedText = ' Ltd') {
	serveEmptyList()
	const { router } = renderWithRouterAt(`/contacts/${anaID}`)
	const nameField = await screen.findByLabelText('Name (Required)')
	const saveButton = screen.getByRole('button', { name: 'Save changes' })
	await userEvent.type(nameField, addedText)
	await userEvent.click(saveButton)
	await waitFor(() => expect([...saveButton.classList]).toEqual(expect.arrayContaining(busyClasses())))
	const hasQuestionShown = watchForQuestion()

	await userEvent.click(contactsCrumb())
	await act(() => new Promise((resolve) => setTimeout(resolve, 20)))

	expect([hasQuestionShown(), router.state.location.pathname]).toEqual([false, `/contacts/${anaID}`])
	return { router, nameField, hasQuestionShown }
}

test('waits for a running rename before the breadcrumb leaves, then leaves without asking', async () => {
	const renameAnswerGate = gate()
	serveRenames(renameAnswerGate)
	const { router } = await pressContactsCrumbWhileRenaming()

	renameAnswerGate.release()

	await waitFor(() => expect(router.state.location.pathname).toBe('/contacts'))
	expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
})

test(
	'waits for a running rename before the breadcrumb leaves, then asks once a name typed meanwhile is still unsaved',
	async () => {
		const renameAnswerGate = gate()
		serveRenames(renameAnswerGate)
		const { router, nameField } = await pressContactsCrumbWhileRenaming()
		await userEvent.type(nameField, ' Inc')

		renameAnswerGate.release()

		expect(await discardQuestion()).toBeInTheDocument()
		expect(router.state.location.pathname).toBe(`/contacts/${anaID}`)
		expect(nameField).toHaveValue('Ana García Ltd Inc')
	},
)

test('waits for a running rename before the breadcrumb leaves, then asks once the rename failed', async () => {
	const renameAnswerGate = gate()
	server.use(
		graphql.mutation('RenameContact', async () => {
			await renameAnswerGate.held
			return HttpResponse.json(badGatewayAnswer)
		}),
	)
	const { router, nameField } = await pressContactsCrumbWhileRenaming()

	renameAnswerGate.release()

	expect(await discardQuestion()).toBeInTheDocument()
	expect(router.state.location.pathname).toBe(`/contacts/${anaID}`)
	expect(nameField).toHaveValue('Ana García Ltd')
})

test('draws no question at any moment when a move held by a running rename goes on', async () => {
	const renameAnswerGate = gate()
	serveRenames(renameAnswerGate)
	const { router, hasQuestionShown } = await pressContactsCrumbWhileRenaming(' Ltd ')

	renameAnswerGate.release()

	await waitFor(() => expect(router.state.location.pathname).toBe('/contacts'))
	expect(hasQuestionShown()).toBe(false)
})

/** Adds an identity, which reads the contact again, and expects the newer name on the page with Save changes off. */
async function expectNewerNameAfterReread() {
	server.use(
		graphql.mutation('AddContactIdentity', () =>
			HttpResponse.json({
				data: {
					addContactIdentity: {
						__typename: 'ContactIdentity',
						id: identityID1,
						channel: 'email',
						identifier: 'maria@example.com',
						displayName: '',
					},
				},
			}),
		),
	)
	await userEvent.type(screen.getByLabelText('Value'), 'maria@example.com')
	await userEvent.click(screen.getByRole('button', { name: 'Add identity' }))

	expect(await screen.findByRole('heading', { level: 1, name: 'Maria Perez' })).toBeInTheDocument()
	expect(screen.getByLabelText('Name (Required)')).toHaveValue('Maria Perez')
	expect(screen.getByRole('button', { name: 'Save changes' })).toHaveAttribute('aria-disabled', 'true')
}

test('follows a newer name from the server once the rename is saved', async () => {
	const renameElsewhere = serveRenames()
	renderAt(`/contacts/${anaID}`)
	await userEvent.type(await screen.findByLabelText('Name (Required)'), ' Ltd')
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
	await screen.findByText('Name updated.')
	renameElsewhere()

	await expectNewerNameAfterReread()
})

test('follows a newer name from the server once the reader undid an edit', async () => {
	const renameElsewhere = serveRenames()
	renderAt(`/contacts/${anaID}`)
	const nameField = await screen.findByLabelText('Name (Required)')
	await userEvent.type(nameField, ' Ltd')
	await userEvent.type(nameField, '{Backspace}{Backspace}{Backspace}{Backspace}')
	renameElsewhere()

	await expectNewerNameAfterReread()
})

test('reports invalid contact details on rename', async () => {
	server.use(graphql.mutation('RenameContact', () => HttpResponse.json(rejectedRenameAnswer)))

	const nameField = await saveEditedName()

	await screen.findByText('invalid contact details')
	expect(nameField).toHaveAccessibleDescription('invalid contact details')
	expect(nameField).toHaveFocus()
	expect(document.querySelector('.godmin-toast')).toBeNull()
})

test('says aloud what the server said about a renamed contact as the focus moves there', async () => {
	server.use(graphql.mutation('RenameContact', () => HttpResponse.json(rejectedRenameAnswer)))

	const nameField = await saveEditedName()

	await waitFor(() => expect(getAnnouncement('assertive')).toContain('invalid contact details'))
	expect(nameField).toHaveFocus()
})

test('takes the message about a name away as the reader edits it', async () => {
	server.use(graphql.mutation('RenameContact', () => HttpResponse.json(rejectedRenameAnswer)))
	const nameField = await saveEditedName()
	await screen.findByText('invalid contact details')

	await userEvent.type(nameField, ' Inc')

	await waitFor(() => expect(screen.queryByText('invalid contact details')).not.toBeInTheDocument())
	expect(nameField).toBeValid()
})

test('shows nothing when a refused name is typed again after another one saved', async () => {
	server.use(
		graphql.mutation('RenameContact', ({ variables }) => {
			if (variables.name === 'Ana García Ltd') {
				return HttpResponse.json(rejectedRenameAnswer)
			}
			return HttpResponse.json({
				data: { renameContact: { __typename: 'Contact', id: anaID, name: String(variables.name) } },
			})
		}),
	)
	const nameField = await saveEditedName()
	await screen.findByText('invalid contact details')

	await userEvent.type(nameField, ' Inc')
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
	await screen.findByText('Name updated.', { selector: '.godmin-toast' })
	await userEvent.clear(nameField)
	await userEvent.type(nameField, 'Ana García Ltd')

	expect(nameField).toBeValid()
	expect(screen.queryByText('invalid contact details')).not.toBeInTheDocument()
})

test('shows a notice with Try again above the tasks when the rename fails for a reason about no field', async () => {
	let renameCount = 0
	server.use(
		graphql.mutation('RenameContact', () => {
			renameCount += 1
			return HttpResponse.json(badGatewayAnswer)
		}),
	)
	const nameField = await saveEditedName()

	const tryAgainButton = await screen.findByRole('button', { name: 'Try again' })
	const tasksHeading = screen.getByRole('heading', { level: 2, name: 'Tasks' })
	const noticeList = tasksHeading.closest('.godmin-page__main')?.firstElementChild
	expect(noticeList).toContainElement(failureNoticeTitle())
	expect(noticeList).toContainElement(tryAgainButton)
	expect(tryAgainButton.compareDocumentPosition(tasksHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
	expect(screen.queryByText('Name updated.')).not.toBeInTheDocument()
	expect(nameField).toHaveValue('Ana García Ltd')
	expect(nameField).toBeEnabled()
	expect(screen.getByRole('button', { name: 'Save changes' })).not.toHaveAttribute('aria-disabled', 'true')

	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

	await waitFor(() => expect(renameCount).toBe(2))
})

test('shows no toast when the rename fails', async () => {
	server.use(graphql.mutation('RenameContact', () => HttpResponse.json(badGatewayAnswer)))

	await saveEditedName()

	await screen.findByRole('button', { name: 'Try again' })
	expect(document.querySelector('.godmin-toast')).toBeNull()
})

test('keeps the message under the name and shows no notice when the server rejects the name on screen', async () => {
	server.use(graphql.mutation('RenameContact', () => HttpResponse.json(rejectedRenameAnswer)))

	const nameField = await saveEditedName()

	await waitFor(() => expect(nameField).toHaveAccessibleDescription('invalid contact details'))
	expect(failureNoticeTitle()).toBeNull()
	expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
})

test('sends the rename again when Try again is pressed', async () => {
	const receivedNames: string[] = []
	server.use(
		graphql.mutation('RenameContact', ({ variables }) => {
			receivedNames.push(String(variables.name))
			return HttpResponse.json(badGatewayAnswer)
		}),
	)
	await saveEditedName()

	await userEvent.click(await screen.findByRole('button', { name: 'Try again' }))

	await waitFor(() => expect(receivedNames).toEqual(['Ana García Ltd', 'Ana García Ltd']))
})

test('moves the focus to Save changes when Try again is pressed and the checks pass', async () => {
	server.use(graphql.mutation('RenameContact', () => HttpResponse.json(badGatewayAnswer)))
	await saveEditedName()

	await userEvent.click(await screen.findByRole('button', { name: 'Try again' }))

	expect(screen.getByRole('button', { name: 'Save changes' })).toHaveFocus()
})

test('leaves the focus in the name field when Try again is pressed on a blank name', async () => {
	const receivedNames: string[] = []
	server.use(
		graphql.mutation('RenameContact', ({ variables }) => {
			receivedNames.push(String(variables.name))
			return HttpResponse.json(badGatewayAnswer)
		}),
	)
	const nameField = await saveEditedName()
	const tryAgainButton = await screen.findByRole('button', { name: 'Try again' })
	await userEvent.clear(nameField)

	await userEvent.click(tryAgainButton)

	expect(nameField).toHaveFocus()
	await waitFor(() => expect(nameField).toHaveAccessibleDescription('A contact needs a name.'))
	expect(receivedNames).toEqual(['Ana García Ltd'])
})

test('takes the failure notice away when the next save starts', async () => {
	server.use(graphql.mutation('RenameContact', () => HttpResponse.json(badGatewayAnswer)))
	await saveEditedName()
	await screen.findByRole('button', { name: 'Try again' })
	server.use(graphql.mutation('RenameContact', () => new Promise(() => {})))
	const saveButton = screen.getByRole('button', { name: 'Save changes' })

	await userEvent.click(saveButton)

	expect([...saveButton.classList]).toEqual(expect.arrayContaining(busyClasses()))
	expect(failureNoticeTitle()).toBeNull()
	expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
})

test('takes the failure notice away once the name reads as stored again', async () => {
	server.use(graphql.mutation('RenameContact', () => HttpResponse.json(badGatewayAnswer)))
	const nameField = await saveEditedName()
	await screen.findByRole('button', { name: 'Try again' })

	await userEvent.type(nameField, '{Backspace}{Backspace}{Backspace}{Backspace}')

	expect(failureNoticeTitle()).toBeNull()
	expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
	expect(screen.getByRole('button', { name: 'Save changes' })).toHaveAttribute('aria-disabled', 'true')

	await userEvent.type(nameField, ' Inc')

	expect(failureNoticeTitle()).toBeNull()
})

test('shows no failure notice when a rename fails after the name was typed back to the stored name', async () => {
	const renameAnswerGate = gate()
	server.use(
		graphql.mutation('RenameContact', async () => {
			await renameAnswerGate.held
			return HttpResponse.json(badGatewayAnswer)
		}),
	)
	const busyClassNames = busyClasses()
	const nameField = await saveEditedName()
	const saveButton = screen.getByRole('button', { name: 'Save changes' })
	await userEvent.type(nameField, '{Backspace}{Backspace}{Backspace}{Backspace}')

	renameAnswerGate.release()

	await waitFor(() => expect([...saveButton.classList]).not.toEqual(expect.arrayContaining(busyClassNames)))
	expect(failureNoticeTitle()).toBeNull()
	expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
	expect(nameField).toHaveValue('Ana García')
})

test('drops the session when the rename is unauthorized', async () => {
	server.use(
		graphql.mutation('RenameContact', () =>
			HttpResponse.json({
				data: null,
				errors: [{ message: 'no session', extensions: { code: 'UNAUTHENTICATED' } }],
			}),
		),
	)
	const queryClient = renderAt(`/contacts/${anaID}`)
	const nameField = await screen.findByLabelText('Name (Required)')

	await userEvent.type(nameField, ' Ltd')
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

	await waitFor(() =>
		expect(queryClient.getQueryData(sessionQueryKey)).toBeNull(),
	)
})

test('reports when the contact cannot be loaded', async () => {
	server.use(
		graphql.query('ContactDetail', () =>
			HttpResponse.json({ data: null, errors: [{ message: 'internal error' }] }),
		),
	)

	renderAt(`/contacts/${anaID}`)

	expect(await screen.findByRole('alert')).toHaveTextContent(/could not be loaded/i)
	expect(screen.getByRole('heading', { level: 1, name: 'Contact' })).toBeInTheDocument()
	expect(contactsCrumb()).toHaveAttribute('href', '/contacts')
	expect(screen.queryByRole('region', { name: 'Contact details' })).not.toBeInTheDocument()
})

test('keeps the breadcrumb and names the kind of record while the contact loads', async () => {
	server.use(graphql.query('ContactDetail', () => new Promise(() => {})))

	renderAt(`/contacts/${anaID}`)

	expect(await screen.findByRole('heading', { level: 1, name: 'Contact' })).toBeInTheDocument()
	expect(contactsCrumb()).toHaveAttribute('href', '/contacts')
	expect(screen.queryByRole('region', { name: 'Contact details' })).not.toBeInTheDocument()
})

test('drops the session when the contact detail is unauthorized', async () => {
	server.use(
		graphql.query('ContactDetail', () =>
			HttpResponse.json({
				data: null,
				errors: [{ message: 'no session', extensions: { code: 'UNAUTHENTICATED' } }],
			}),
		),
	)

	const queryClient = renderAt(`/contacts/${anaID}`)

	await waitFor(() =>
		expect(queryClient.getQueryData(sessionQueryKey)).toBeNull(),
	)
})



test('shows the reader the sentence the reason names, not the server prose', async () => {
	configureAppErrorText()
	server.use(
		graphql.mutation('CreateContact', () =>
			HttpResponse.json({
				data: null,
				errors: [{
					message: 'contact: empty name',
					extensions: { code: 'VALIDATION', reason: 'contact_name_required' },
				}],
			})),
	)
	renderAt('/contacts/new')

	await userEvent.type(await screen.findByLabelText('Name (Required)'), 'X')
	await userEvent.click(screen.getByRole('button', { name: 'Create contact' }))

	expect(await screen.findByText('A contact needs a name.')).toBeInTheDocument()
	expect(screen.queryByText('contact: empty name')).not.toBeInTheDocument()
})
