// SPDX-License-Identifier: AGPL-3.0-or-later

import { configureErrorText, rememberFormatLocale } from '@alphone/frontend-sdk'
import {
	HttpResponse,
	fakeGraphClient,
	getAnnouncement,
	graphql,
	server,
	textClasses,
} from '@alphone/frontend-sdk/testing'
import { createRootRoute } from '@tanstack/react-router'
import { act, createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { FieldsScreen } from '../FieldsScreen'
import { plugin } from '../index'
import { routes } from '../routes'
import { capture, hold, refusal, renderHosted, speakTemplates } from './harness'

/** TOAST reads a text inside a toast. */
const TOAST = { selector: '.godmin-toast' }

/** REFUSED_WORDS are what a refused answer says while no template speaks for its reason. */
const REFUSED_WORDS = 'refused'

/** ORDER_REFUSED is the toast of an order refused because the field list changed. */
const ORDER_REFUSED = 'Could not order the fields. The field list just changed. The new order was not saved.'

/** ORDER_SAVED_MESSAGE is what a screen reader hears once the last order was saved. */
const ORDER_SAVED_MESSAGE = 'The fields order has been saved.'

/** READ_FAILED is the answer of a read the server could not run. */
const READ_FAILED = { data: null, errors: [{ message: 'internal error', extensions: { code: 'INTERNAL' } }] }

/** scrolled records every scroll into view an element asks for. */
const scrolled = vi.fn()

beforeEach(() => {
	scrolled.mockClear()
	Element.prototype.scrollIntoView = scrolled
})

afterEach(() => {
	configureErrorText({ templates: () => ({}), fallback: () => '' })
})

const RESERVED = [
	'constructor', 'createdAt', 'field', 'hasOwnProperty', 'id', 'identities', 'isPrototypeOf',
	'name', 'propertyIsEnumerable', 'tasks', 'toLocaleString', 'toString', 'valueOf', 'whatsAppConversations',
]

const birthDate = {
	__typename: 'FieldDefinition',
	id: '0198c000-0000-7000-8000-000000000501',
	name: 'birthDate',
	label: 'Birth date',
	kind: 'DATE',
	subFields: [],
}

/**
 * Renders the Fields screen inside its graph and query providers, below a toaster.
 * @param graph - The graph client the screen reads through.
 * @returns The render result.
 */
function renderScreen(graph = fakeGraphClient([plugin]).graph) {
	return renderHosted(<FieldsScreen />, graph)
}

/**
 * Answers the Fields screen catalogue with the given fields and reserved names.
 * @param live - The live fields.
 * @param archived - The archived fields.
 * @param reserved - The names the server refuses.
 */
function serveFieldCatalogue(live: unknown[], archived: unknown[] = [], reserved: string[] = RESERVED) {
	server.use(
		graphql.query('FieldCatalogue', () =>
			HttpResponse.json({ data: { fields: live, every: [...live, ...archived], reservedFieldNames: reserved } }),
		),
	)
}

/**
 * Answers every define with the given field and records the variables it was sent.
 * @param answer - The field the define answers.
 * @returns The recorder of the variables.
 */
function captureDefine(answer: unknown = birthDate) {
	const defined = vi.fn()
	server.use(
		graphql.mutation('DefineField', async ({ variables }) => {
			defined(variables)
			return HttpResponse.json({ data: { defineField: answer } })
		}),
	)
	return defined
}

/**
 * Types a label into the add form and presses Add field.
 * @param label - The label to type.
 */
async function defineLabelled(label: string) {
	await userEvent.type(await screen.findByLabelText('Label'), label)
	await userEvent.click(screen.getByRole('button', { name: 'Add field' }))
}

/**
 * Returns the name the only define sent.
 * @param defined - The recorder of the define variables.
 * @returns The name, once the define was sent.
 */
async function sentName(defined: ReturnType<typeof vi.fn>) {
	await waitFor(() => expect(defined).toHaveBeenCalledTimes(1))
	return defined.mock.calls[0][0].name
}

test('loads the fields screen in a chunk of its own, off the first paint', () => {
	const [screenRoute] = routes(createRootRoute())

	expect(typeof (screenRoute.options.component as { preload?: unknown }).preload).toBe('function')
})

test('the catalogue lists every defined field in a table', async () => {
	serveFieldCatalogue([birthDate])

	renderScreen()

	const table = await screen.findByRole('table')
	const row = within(table).getAllByRole('row')[1]
	const cells = within(row).getAllByRole('cell')
	expect(cells[0]).toHaveTextContent('Birth date')
	expect(cells[1]).toHaveTextContent(/^Date$/)
	expect(cells[2]).toHaveTextContent('birthDate')
	const headers = within(table).getAllByRole('columnheader')
	expect(headers.map((header) => header.textContent)).toEqual(['Label', 'Kind', 'API name', ''])
})

test('each body cell of a field row holds its first line in a cell box', async () => {
	serveFieldCatalogue([birthDate])

	renderScreen()

	const table = await screen.findByRole('table')
	const cells = within(within(table).getAllByRole('row')[1]).getAllByRole('cell')
	const boxed = cells.map((cell) => cell.firstElementChild?.matches('div.godmin-table__cell'))
	expect(boxed).toEqual([true, true, true, true])
	expect(cells.map((cell) => cell.childElementCount)).toEqual([1, 1, 1, 1])
	const boxes = cells.map((cell) => cell.firstElementChild as HTMLElement)
	expect(boxes[0]).toHaveTextContent(/^Birth date$/)
	expect(within(boxes[1]).getByText('Date')).toBeInTheDocument()
	expect(boxes[2].querySelector(':scope > code')).toHaveTextContent(/^birthDate$/)
	expect(within(boxes[3]).getByRole('button', { name: 'Archive Birth date' })).toBeInTheDocument()
})

test('draws the Label of a field in the title cell of its row', async () => {
	serveFieldCatalogue([birthDate])

	renderScreen()

	const table = await screen.findByRole('table')
	const cells = within(within(table).getAllByRole('row')[1]).getAllByRole('cell')
	expect(cells.map((cell) => cell.classList.contains('godmin-table__title'))).toEqual([true, false, false, false])
	expect(cells[0]).toHaveTextContent(/^Birth date$/)
})

test('an empty catalogue invites the first field', async () => {
	serveFieldCatalogue([])

	renderScreen()

	expect(await screen.findByText(/No fields yet/i)).toBeInTheDocument()
})

test('a spinner stands under the title until the catalogue answers', async () => {
	let release = () => {}
	const answered = new Promise<void>((resolve) => {
		release = resolve
	})
	server.use(
		graphql.query('FieldCatalogue', async () => {
			await answered
			return HttpResponse.json({ data: { fields: [], every: [], reservedFieldNames: RESERVED } })
		}),
	)

	renderScreen()

	const loading = await screen.findByRole('status')
	expect(loading).toHaveTextContent('Loading fields…')
	expect(loading.closest('.godmin-loading-screen')).not.toBeNull()
	expect(screen.getByRole('heading', { level: 1, name: 'Fields' })).toBeInTheDocument()
	expect(screen.queryByText(/No fields yet/i)).not.toBeInTheDocument()
	release()
	expect(await screen.findByText(/No fields yet/i)).toBeInTheDocument()
	expect(screen.queryByRole('status')).not.toBeInTheDocument()
})

test('a failed read is reported', async () => {
	server.use(
		graphql.query('FieldCatalogue', () =>
			HttpResponse.json({ errors: [{ message: 'boom' }] }),
		),
	)

	renderScreen()

	expect(await screen.findByRole('alert')).toBeInTheDocument()
})

test('the add form asks for no name', async () => {
	serveFieldCatalogue([])

	renderScreen()
	await screen.findByText(/No fields yet/i)

	expect(screen.getByLabelText('Label')).toBeInTheDocument()
	expect(screen.queryByLabelText('Name')).not.toBeInTheDocument()
})

test('defining a field sends the name its label makes', async () => {
	serveFieldCatalogue([])
	const defined = captureDefine()

	renderScreen()
	await defineLabelled('Birth date')

	await waitFor(() =>
		expect(defined).toHaveBeenCalledWith({
			name: 'birthDate',
			label: 'Birth date',
			kind: 'TEXT',
		}),
	)
	expect(await screen.findByText('Field added.')).toBeInTheDocument()
})

test('numbers a name a live field holds', async () => {
	serveFieldCatalogue([{ ...birthDate, label: 'Date of birth' }])
	const defined = captureDefine()

	renderScreen()
	await defineLabelled('Birth date')

	expect(await sentName(defined)).toBe('birthDate2')
})

test('numbers a name an archived field holds', async () => {
	serveFieldCatalogue([], [birthDate])
	const defined = captureDefine()

	renderScreen()
	await defineLabelled('Birth date')

	expect(await sentName(defined)).toBe('birthDate2')
})

test('refuses a label a live field already has', async () => {
	serveFieldCatalogue([birthDate])
	const defined = captureDefine()

	renderScreen()
	await defineLabelled(' birth DATE ')

	expect(await screen.findByRole('alert')).toHaveTextContent('A field with that label already exists.')
	expect(defined).not.toHaveBeenCalled()
})

test('a label a live field holds shows its one notice once a refused label is edited away', async () => {
	serveFieldCatalogue([birthDate])
	server.use(graphql.mutation('DefineField', () => HttpResponse.json(refusal('VALIDATION', 'field_label_too_long'))))

	renderScreen()
	await defineLabelled('Anniversary')
	await screen.findByText(REFUSED_WORDS)
	await userEvent.clear(screen.getByLabelText('Label'))
	await defineLabelled('Birth date')

	expect(await screen.findByText('A field with that label already exists.')).toBeInTheDocument()
	expect(screen.getAllByRole('alert')).toHaveLength(1)
	expect(screen.queryByText(REFUSED_WORDS)).not.toBeInTheDocument()
})

test.each([
	['field_label_required', 'A field needs a label.'],
	['field_label_too_long', 'That label is too long. Try a shorter one.'],
])('a define refused with %s shows under Label with the focus there until the reader edits', async (reason, words) => {
	speakTemplates()
	serveFieldCatalogue([])
	server.use(graphql.mutation('DefineField', () => HttpResponse.json(refusal('VALIDATION', reason))))

	renderScreen()
	await submitField()

	const label = screen.getByLabelText('Label')
	await screen.findByText(words)
	expect(label).toHaveAccessibleDescription(words)
	expect(label).toHaveFocus()
	expect(screen.queryByRole('alert')).not.toBeInTheDocument()
	expect(document.querySelector('.godmin-toast')).toBeNull()

	await userEvent.type(label, 's')

	await waitFor(() => expect(screen.queryByText(words)).not.toBeInTheDocument())
})

test('an empty label answered as required shows under Label until the reader types', async () => {
	speakTemplates()
	serveFieldCatalogue([])
	server.use(graphql.mutation('DefineField', () => HttpResponse.json(refusal('VALIDATION', 'field_label_required'))))

	renderScreen()
	await screen.findByText(/No fields yet/i)
	await userEvent.click(screen.getByRole('button', { name: 'Add field' }))

	const label = screen.getByLabelText('Label')
	await screen.findByText('A field needs a label.')
	expect(label).toHaveAccessibleDescription('A field needs a label.')
	expect(label).toHaveFocus()

	await userEvent.type(label, 'A')

	await waitFor(() => expect(screen.queryByText('A field needs a label.')).not.toBeInTheDocument())
})

test('says aloud what the server said about the label as the focus moves there', async () => {
	speakTemplates()
	serveFieldCatalogue([])
	server.use(graphql.mutation('DefineField', () => HttpResponse.json(refusal('VALIDATION', 'field_label_too_long'))))

	renderScreen()
	await submitField()

	await screen.findByText('That label is too long. Try a shorter one.')
	expect(screen.getByLabelText('Label')).toHaveFocus()
	await waitFor(() => expect(getAnnouncement('assertive')).toContain('That label is too long. Try a shorter one.'))
})

test('a label refused earlier shows nothing when typed again after a define succeeded', async () => {
	serveFieldCatalogue([])
	let answers = 0
	server.use(
		graphql.mutation('DefineField', () => {
			answers += 1
			return HttpResponse.json(
				answers === 1 ? refusal('VALIDATION', 'field_label_too_long') : { data: { defineField: birthDate } },
			)
		}),
	)

	renderScreen()
	await defineLabelled('Anniversary')
	await screen.findByText(REFUSED_WORDS)
	const label = screen.getByLabelText('Label')
	await userEvent.clear(label)
	await defineLabelled('Birth date')
	await screen.findByText('Field added.')
	await userEvent.type(label, 'Anniversary')

	expect(screen.queryByText(REFUSED_WORDS)).not.toBeInTheDocument()
	expect(label).toBeValid()
})

test('a label refused after the reader edited it says so in a toast', async () => {
	serveFieldCatalogue([])
	const defineAnswerGate = hold('DefineField', refusal('VALIDATION', 'field_label_too_long'))

	renderScreen()
	await submitField()
	await waitFor(() => expect(defineAnswerGate.called).toHaveBeenCalledOnce())
	const label = screen.getByLabelText('Label')
	await userEvent.type(label, 's')
	defineAnswerGate.release()

	expect(await screen.findByText(`Could not add the field. ${REFUSED_WORDS}`, TOAST)).toBeInTheDocument()
	expect(label).toBeValid()
	expect(label).toHaveValue('Birth dates')
})

test('keeps a label typed while a field is added once the field is added', async () => {
	serveFieldCatalogue([])
	const defineAnswerGate = hold('DefineField', { data: { defineField: birthDate } })

	renderScreen()
	await submitField()
	await waitFor(() => expect(defineAnswerGate.called).toHaveBeenCalledOnce())
	const labelField = screen.getByLabelText('Label')
	await userEvent.clear(labelField)
	await userEvent.type(labelField, 'Anniversary')
	defineAnswerGate.release()

	expect(await screen.findByText('Field added.', TOAST)).toBeInTheDocument()
	expect(labelField).toHaveValue('Anniversary')
})

test('typing another label clears the label notice', async () => {
	serveFieldCatalogue([birthDate])

	renderScreen()
	await defineLabelled('Birth date')
	await screen.findByText('A field with that label already exists.')
	await userEvent.type(screen.getByLabelText('Label'), 's')

	expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('steps past a name the contact already has', async () => {
	serveFieldCatalogue([])
	const defined = captureDefine()

	renderScreen()
	await defineLabelled('Name')

	expect(await sentName(defined)).toBe('name2')
})

test('steps past a name every object has', async () => {
	serveFieldCatalogue([])
	const defined = captureDefine()

	renderScreen()
	await defineLabelled('Constructor')

	expect(await sentName(defined)).toBe('constructor2')
})

test('steps past the names the server lists', async () => {
	serveFieldCatalogue([], [], ['birthDate'])
	const defined = captureDefine()

	renderScreen()
	await defineLabelled('Birth date')

	expect(await sentName(defined)).toBe('birthDate2')
})

test('names a label with no letters or digits field2', async () => {
	serveFieldCatalogue([])
	const defined = captureDefine()

	renderScreen()
	await defineLabelled('???')

	expect(await sentName(defined)).toBe('field2')
})

test('numbers a label ending in a digit straight after it', async () => {
	serveFieldCatalogue([{ ...birthDate, name: 'address2', label: 'Second address', kind: 'TEXT' }])
	const defined = captureDefine()

	renderScreen()
	await defineLabelled('Address 2')

	expect(await sentName(defined)).toBe('address22')
})

test('a second visit reads the catalogue from the server again', async () => {
	let reads = 0
	server.use(
		graphql.query('FieldCatalogue', () => {
			reads += 1
			return HttpResponse.json({ data: { fields: [], every: [], reservedFieldNames: RESERVED } })
		}),
	)
	const { graph } = fakeGraphClient([plugin])

	const first = renderScreen(graph)
	await screen.findByText(/No fields yet/i)
	first.unmount()
	renderScreen(graph)

	await waitFor(() => expect(reads).toBe(2))
})

/** Defines Birth date from the add form of an empty catalogue. */
async function submitField() {
	await screen.findByText(/No fields yet/i)
	await defineLabelled('Birth date')
}

test('a taken name is reported word for word', async () => {
	serveFieldCatalogue([])
	server.use(
		graphql.mutation('DefineField', () =>
			HttpResponse.json({
				errors: [
					{
						message: 'fields: another definition holds that name',
						extensions: { code: 'CONFLICT' },
					},
				],
			}),
		),
	)

	renderScreen()
	await submitField()

	expect(
		await screen.findByText('Could not add the field. fields: another definition holds that name', TOAST),
	).toBeInTheDocument()
	expect(screen.getByLabelText('Label')).toBeValid()
})

test('a name taken meanwhile asks to press Add field again', async () => {
	speakTemplates()
	serveFieldCatalogue([])
	server.use(graphql.mutation('DefineField', () => HttpResponse.json(refusal('CONFLICT', 'field_name_taken'))))

	renderScreen()
	await submitField()

	expect(
		await screen.findByText('Could not add the field. The field list just changed. Press Add field again.', TOAST),
	).toBeInTheDocument()
	expect(screen.queryByText('Field added.')).not.toBeInTheDocument()
	expect(screen.getByLabelText('Label')).toBeValid()
	expect(screen.getByLabelText('Label')).toHaveValue('Birth date')
})

test('an archived field holding the name asks to press Add field again', async () => {
	speakTemplates()
	serveFieldCatalogue([])
	server.use(graphql.mutation('DefineField', () => HttpResponse.json(refusal('CONFLICT', 'field_kind_locked'))))

	renderScreen()
	await submitField()

	expect(
		await screen.findByText('Could not add the field. The field list just changed. Press Add field again.', TOAST),
	).toBeInTheDocument()
})

test('the catalogue is read again after a refused define', async () => {
	let reads = 0
	server.use(
		graphql.query('FieldCatalogue', () => {
			reads += 1
			return HttpResponse.json({ data: { fields: [], every: [], reservedFieldNames: RESERVED } })
		}),
		graphql.mutation('DefineField', () => HttpResponse.json(refusal('VALIDATION', 'field_label_too_long'))),
	)

	renderScreen()
	await submitField()
	await screen.findByText(REFUSED_WORDS)

	await waitFor(() => expect(reads).toBe(2))
})

/**
 * Adds a field, presses Add field again once the first define is rejected, and returns the names both defines sent.
 * @param answer - Returns the body a define answers, given how many defines came before it.
 * @returns The two names, in the order sent.
 */
async function namesSentOnTwoPresses(answer: (before: number) => Record<string, unknown>) {
	serveFieldCatalogue([])
	const defined = vi.fn()
	server.use(
		graphql.mutation('DefineField', async ({ variables }) => {
			defined(variables)
			return HttpResponse.json(answer(defined.mock.calls.length - 1))
		}),
	)

	renderScreen()
	await submitField()
	await screen.findByText(`Could not add the field. ${REFUSED_WORDS}`, TOAST)
	await userEvent.click(screen.getByRole('button', { name: 'Add field' }))

	await waitFor(() => expect(defined).toHaveBeenCalledTimes(2))
	return defined.mock.calls.map((call) => call[0].name)
}

test.each(['field_name_taken', 'field_kind_locked'])(
	'a name refused with %s is numbered on the next press',
	async (reason) => {
		expect(await namesSentOnTwoPresses(() => refusal('CONFLICT', reason))).toEqual(['birthDate', 'birthDate2'])
	},
)

test('a define refused for a reason that is no race sends the same name again', async () => {
	const names = await namesSentOnTwoPresses((before) =>
		before === 0 ? refusal('VALIDATION', 'field_name_malformed') : { data: { defineField: birthDate } },
	)

	expect(names).toEqual(['birthDate', 'birthDate'])
})

test('a label refused by the server is not sent again until the reader edits it', async () => {
	serveFieldCatalogue([])
	const defined = capture('DefineField', refusal('VALIDATION', 'field_label_too_long'))

	renderScreen()
	await submitField()
	await screen.findByText(REFUSED_WORDS)
	await userEvent.click(screen.getByRole('button', { name: 'Add field' }))
	await settle()

	expect(defined).toHaveBeenCalledOnce()
	await userEvent.type(screen.getByLabelText('Label'), 's')
	await userEvent.click(screen.getByRole('button', { name: 'Add field' }))
	await waitFor(() => expect(defined).toHaveBeenCalledTimes(2))
})

test('a define lost on the way keeps the form and its draft', async () => {
	serveFieldCatalogue([])
	server.use(graphql.mutation('DefineField', () => HttpResponse.error()))
	const { graph } = fakeGraphClient([plugin])

	renderScreen(graph)
	await defineLabelled('Anniversary')

	expect(await screen.findByText('Could not add the field.', TOAST)).toBeInTheDocument()
	expect(graph.refetch).not.toHaveBeenCalled()
	expect(screen.getByLabelText('Label')).toHaveValue('Anniversary')
	expect(screen.queryByText('Field added.')).not.toBeInTheDocument()
})

test('a refused label typed again shows nothing, so it can be sent again', async () => {
	serveFieldCatalogue([birthDate])
	server.use(graphql.mutation('DefineField', () => HttpResponse.json(refusal('VALIDATION', 'field_label_too_long'))))

	renderScreen()
	await defineLabelled('Anniversary')
	await screen.findByText(REFUSED_WORDS)
	await userEvent.clear(screen.getByLabelText('Label'))
	await userEvent.type(screen.getByLabelText('Label'), 'Anniversary')

	expect(screen.queryByText(REFUSED_WORDS)).not.toBeInTheDocument()
	expect(screen.getByLabelText('Label')).toBeValid()
})

test('the chosen kind is sent with the definition', async () => {
	serveFieldCatalogue([])
	const defined = captureDefine()

	renderScreen()
	await screen.findByText(/No fields yet/i)
	await userEvent.type(await screen.findByLabelText('Label'), 'Birth date')
	await userEvent.click(screen.getByRole('combobox', { name: 'Kind' }))
	await userEvent.click(await screen.findByRole('option', { name: 'Date' }))
	await userEvent.click(screen.getByRole('button', { name: 'Add field' }))

	await waitFor(() =>
		expect(defined).toHaveBeenCalledWith({
			name: 'birthDate',
			label: 'Birth date',
			kind: 'DATE',
		}),
	)
})

test('marks the kind the reader chose as the selected option', async () => {
	serveFieldCatalogue([])
	renderScreen()
	await screen.findByText(/No fields yet/i)

	await userEvent.click(screen.getByRole('combobox', { name: 'Kind' }))

	expect(await screen.findByRole('option', { name: 'Text' })).toHaveAttribute(
		'aria-selected',
		'true',
	)
})

test('a defined field appears in the catalogue without a reload', async () => {
	let served: unknown[] = []
	server.use(
		graphql.query('FieldCatalogue', () =>
			HttpResponse.json({ data: { fields: served, every: served, reservedFieldNames: RESERVED } }),
		),
		graphql.mutation('DefineField', () => {
			served = [birthDate]
			return HttpResponse.json({ data: { defineField: birthDate } })
		}),
	)

	renderScreen()
	await submitField()

	expect(await screen.findByRole('table')).toBeInTheDocument()
	expect(screen.getByText('Birth date')).toBeInTheDocument()
})

test('an answer carrying no catalogue reads as empty', async () => {
	server.use(graphql.query('FieldCatalogue', () => HttpResponse.json({ data: {} })))
	const defined = captureDefine()

	renderScreen()
	expect(await screen.findByText(/No fields yet/i)).toBeInTheDocument()
	await defineLabelled('Birth date')

	expect(await sentName(defined)).toBe('birthDate')
})

/** notFound is the answer of an archive naming no live field. */
const notFound = {
	errors: [{ message: 'fields: no live definition holds that id', extensions: { code: 'NOT_FOUND' } }],
}

/**
 * Presses the trash of the named field.
 * @param label - The label of the field.
 */
async function archiveField(label: string) {
	await userEvent.click(await screen.findByRole('button', { name: `Archive ${label}` }))
}

/**
 * Returns the toast that says the given message.
 * @param message - The message of the toast.
 * @returns The toast, once it shows.
 */
async function toastOf(message: string) {
	return (await screen.findByText(message)).closest('.godmin-toast') as HTMLElement
}

/**
 * Returns what the toast says once the named field is archived.
 * @param label - The label of the field.
 * @returns The message.
 */
function archivedSaid(label: string) {
	return `"${label}" archived.`
}

/**
 * Returns what the toast says once the named field is restored.
 * @param label - The label of the field.
 * @returns The message.
 */
function restoredSaid(label: string) {
	return `"${label}" has been restored.`
}

/** ARCHIVED matches what the toast of any archive says. */
const ARCHIVED = /^".+" archived\.$/

/**
 * Presses Undo in the toast that says the named field was archived.
 * @param label - The label of the field.
 */
async function undoArchive(label: string) {
	await userEvent.click(within(await toastOf(archivedSaid(label))).getByRole('button', { name: 'Undo' }))
}

/**
 * Returns the table row showing the named field.
 * @param label - The label of the field.
 * @returns The row.
 */
function rowOf(label: string) {
	return screen.getByText(label).closest('tr') as HTMLElement
}

test('a failed archive is reported', async () => {
	serveFieldCatalogue([birthDate])
	server.use(graphql.mutation('ArchiveField', () => HttpResponse.json(notFound)))

	renderScreen()
	await archiveField('Birth date')

	expect(await screen.findByText('Could not archive the field.', TOAST)).toBeInTheDocument()
	expect(screen.queryByRole('alert')).not.toBeInTheDocument()
	expect(screen.queryByText(ARCHIVED)).not.toBeInTheDocument()
})

test('a validation error is reported word for word', async () => {
	serveFieldCatalogue([])
	server.use(
		graphql.mutation('DefineField', () =>
			HttpResponse.json({
				errors: [
					{
						message: 'fields: a name is camelCase, starting with a lowercase letter',
						extensions: { code: 'VALIDATION' },
					},
				],
			}),
		),
	)

	renderScreen()
	await submitField()

	expect(
		await screen.findByText(
			'Could not add the field. fields: a name is camelCase, starting with a lowercase letter',
			TOAST,
		),
	).toBeInTheDocument()
})

const history = {
	__typename: 'FieldDefinition',
	id: '0198c000-0000-7000-8000-000000000506',
	name: 'history',
	label: 'History',
	kind: 'REPEATER',
	subFields: [
		{ __typename: 'FieldSubField', name: 'date', label: 'Date', kind: 'DATE' },
		{ __typename: 'FieldSubField', name: 'comment', label: 'Comment', kind: 'LONGTEXT' },
	],
}

/** Starts a repeater labelled History in the add form of an empty catalogue. */
async function startRepeater() {
	await screen.findByText(/No fields yet/i)
	await userEvent.type(await screen.findByLabelText('Label'), 'History')
	await userEvent.click(screen.getByRole('combobox', { name: 'Kind' }))
	await userEvent.click(await screen.findByRole('option', { name: 'Repeater' }))
}

/**
 * Adds one sub field to the repeater the add form holds.
 * @param label - The sub field label.
 * @param kind - The kind option to choose.
 */
async function addSubField(label: string, kind: string) {
	await userEvent.click(screen.getByRole('button', { name: 'Add sub field' }))
	const rows = screen.getAllByRole('group', { name: /^Sub field \d+$/ })
	const row = within(rows[rows.length - 1])
	await userEvent.type(row.getByLabelText('Label'), label)
	await userEvent.click(row.getByRole('combobox', { name: 'Kind' }))
	await userEvent.click(await screen.findByRole('option', { name: kind }))
}

test('a repeater answered about a label says so in a toast and can be sent again', async () => {
	serveFieldCatalogue([])
	let defines = 0
	server.use(
		graphql.mutation('DefineField', () => {
			defines += 1
			return HttpResponse.json(refusal('VALIDATION', 'field_label_too_long'))
		}),
	)

	renderScreen()
	await startRepeater()
	await addSubField('Date', 'Date')
	await userEvent.click(screen.getByRole('button', { name: 'Add field' }))

	expect(await screen.findByText(`Could not add the field. ${REFUSED_WORDS}`, TOAST)).toBeInTheDocument()
	expect(screen.getAllByLabelText('Label')[0]).toBeValid()

	await userEvent.click(screen.getByRole('button', { name: 'Add field' }))

	await waitFor(() => expect(defines).toBe(2))
})

test('a refused define keeps the form beside a notice when the read after the answer fails too', async () => {
	serveFieldCatalogue([])
	let reads = 0
	renderScreen()
	await startRepeater()
	await addSubField('Date', 'Date')
	server.use(
		graphql.mutation('DefineField', () => HttpResponse.json(refusal('VALIDATION', 'field_label_too_long'))),
		graphql.query('FieldCatalogue', () => {
			reads += 1
			return HttpResponse.json(READ_FAILED)
		}),
	)

	await userEvent.click(screen.getByRole('button', { name: 'Add field' }))

	await screen.findByText(`Could not add the field. ${REFUSED_WORDS}`, TOAST)
	await waitFor(() => expect(reads).toBe(1))
	expect(await screen.findByRole('alert')).toHaveTextContent('The fields could not be loaded.')
	expect(screen.getAllByLabelText('Label')[0]).toHaveValue('History')
	expect(screen.getByRole('group', { name: 'Sub field 1' })).toBeInTheDocument()
})

test('the catalogue shows a repeater beside the labels of its sub fields', async () => {
	serveFieldCatalogue([history])

	renderScreen()

	const table = await screen.findByRole('table')
	const cells = within(within(table).getAllByRole('row')[1]).getAllByRole('cell')
	expect(cells[1]).toHaveTextContent('Repeater')
	expect(cells[1]).toHaveTextContent('Date, Comment')
})

test('a repeater lists its sub fields on a line right after its kind box, outside it', async () => {
	serveFieldCatalogue([history])

	renderScreen()

	const table = await screen.findByRole('table')
	const kind = within(within(table).getAllByRole('row')[1]).getAllByRole('cell')[1]
	const box = kind.firstElementChild as HTMLElement
	expect(box).toHaveClass('godmin-table__cell')
	expect(box).toHaveTextContent(/^Repeater$/)
	expect(box.nextElementSibling).toHaveTextContent(/^Date, Comment$/)
	expect(kind.childElementCount).toBe(2)
})

test('a field holding no sub fields shows its kind alone', async () => {
	serveFieldCatalogue([birthDate])

	renderScreen()

	const table = await screen.findByRole('table')
	const cells = within(within(table).getAllByRole('row')[1]).getAllByRole('cell')
	expect(cells[1]).toHaveTextContent(/^Date$/)
})

test('only the repeater kind asks for sub fields', async () => {
	serveFieldCatalogue([])

	renderScreen()
	await screen.findByText(/No fields yet/i)

	expect(screen.queryByRole('button', { name: 'Add sub field' })).not.toBeInTheDocument()
	await userEvent.click(screen.getByRole('combobox', { name: 'Kind' }))
	await userEvent.click(await screen.findByRole('option', { name: 'Repeater' }))
	expect(screen.getByText('No sub fields yet.')).toBeInTheDocument()
	expect(screen.getByRole('button', { name: 'Add sub field' })).toBeInTheDocument()
})

test('defining a repeater sends sub fields named from their labels', async () => {
	serveFieldCatalogue([])
	const defined = captureDefine(history)

	renderScreen()
	await startRepeater()
	await addSubField('Date', 'Date')
	await addSubField('Follow-up comment', 'Long text')
	await userEvent.click(screen.getByRole('button', { name: 'Add field' }))

	await waitFor(() =>
		expect(defined).toHaveBeenCalledWith({
			name: 'history',
			label: 'History',
			kind: 'REPEATER',
			subFields: [
				{ name: 'date', label: 'Date', kind: 'DATE' },
				{ name: 'followUpComment', label: 'Follow-up comment', kind: 'LONGTEXT' },
			],
		}),
	)
	expect(defined).toHaveBeenCalledTimes(1)
})

/**
 * Adds a repeater with Text sub fields under the given labels and returns the sub field names its define sent.
 * @param labels - The labels of the sub fields, in order.
 * @returns The sub field names, in order.
 */
async function subFieldNamesSent(labels: string[]) {
	serveFieldCatalogue([])
	const defined = captureDefine(history)

	renderScreen()
	await startRepeater()
	for (const label of labels) {
		await addSubField(label, 'Text')
	}
	await userEvent.click(screen.getByRole('button', { name: 'Add field' }))

	await waitFor(() => expect(defined).toHaveBeenCalledTimes(1))
	return defined.mock.calls[0][0].subFields.map((column: { name: string }) => column.name)
}

test('two sub fields sharing a label are sent under distinct names', async () => {
	expect(await subFieldNamesSent(['Note', 'Note'])).toEqual(['note', 'note2'])
})

test('a sub field labelled ID is sent under a name other than the one entries keep their id under', async () => {
	expect(await subFieldNamesSent(['ID'])).toEqual(['id2'])
})

test('a sub field is numbered in the format locale', async () => {
	rememberFormatLocale('es-ES-u-nu-deva')
	serveFieldCatalogue([])

	renderScreen()
	await startRepeater()
	await userEvent.click(screen.getByRole('button', { name: 'Add sub field' }))

	expect(screen.getByRole('group', { name: 'Sub field १' })).toBeInTheDocument()
})

test('the sub field kind menu leaves the repeater out', async () => {
	serveFieldCatalogue([])

	renderScreen()
	await startRepeater()
	await userEvent.click(screen.getByRole('button', { name: 'Add sub field' }))
	const row = within(screen.getByRole('group', { name: 'Sub field 1' }))
	await userEvent.click(row.getByRole('combobox', { name: 'Kind' }))

	expect(await screen.findByRole('option', { name: 'Long text' })).toBeInTheDocument()
	expect(screen.queryByRole('option', { name: 'Repeater' })).not.toBeInTheDocument()
})

test('a field moved off the repeater kind sends no sub fields', async () => {
	serveFieldCatalogue([])
	const defined = captureDefine(history)

	renderScreen()
	await startRepeater()
	await addSubField('Date', 'Date')
	await userEvent.click(screen.getAllByRole('combobox', { name: 'Kind' })[0])
	await userEvent.click(await screen.findByRole('option', { name: 'Text' }))
	await userEvent.click(screen.getByRole('button', { name: 'Add field' }))

	await waitFor(() => expect(defined).toHaveBeenCalledTimes(1))
	expect(defined.mock.calls[0][0]).toEqual({ name: 'history', label: 'History', kind: 'TEXT' })
	expect(defined.mock.calls[0][0]).not.toHaveProperty('subFields')
})

test('a defined repeater clears its sub fields for the next one', async () => {
	serveFieldCatalogue([])
	captureDefine(history)

	renderScreen()
	await startRepeater()
	await addSubField('Date', 'Date')
	await userEvent.click(screen.getByRole('button', { name: 'Add field' }))

	expect(await screen.findByText('No sub fields yet.')).toBeInTheDocument()
	expect(screen.queryByRole('group', { name: 'Sub field 1' })).not.toBeInTheDocument()
})

test('keeps the sub fields edited while a repeater is added once the field is added', async () => {
	serveFieldCatalogue([])
	const defineAnswerGate = hold('DefineField', { data: { defineField: history } })

	renderScreen()
	await startRepeater()
	await addSubField('Date', 'Date')
	await userEvent.click(screen.getByRole('button', { name: 'Add field' }))
	await waitFor(() => expect(defineAnswerGate.called).toHaveBeenCalledOnce())
	await userEvent.type(within(screen.getByRole('group', { name: 'Sub field 1' })).getByLabelText('Label'), ' of visit')
	defineAnswerGate.release()

	expect(await screen.findByText('Field added.', TOAST)).toBeInTheDocument()
	expect(within(screen.getByRole('group', { name: 'Sub field 1' })).getByLabelText('Label')).toHaveValue('Date of visit')
})

test('lays the label and the kind on one form row', async () => {
	serveFieldCatalogue([])
	server.use(graphql.mutation('DefineField', () => HttpResponse.error()))

	renderScreen()
	await startRepeater()
	await userEvent.click(screen.getByRole('button', { name: 'Add sub field' }))
	await userEvent.click(screen.getByRole('button', { name: 'Add field' }))
	await screen.findByText('Could not add the field.', TOAST)

	const label = screen.getAllByLabelText('Label')[0]
	const kind = screen.getAllByRole('combobox', { name: 'Kind' })[0]
	const row = label.closest('.godmin-form__row') as HTMLElement
	expect(row).not.toBeNull()
	expect(row.parentElement).toHaveClass('godmin-form')
	expect(row.children).toHaveLength(2)
	expect(row.children[0]).toContainElement(label)
	expect(row.children[1]).toContainElement(kind)
	expect(screen.getByRole('group', { name: 'Sub field 1' }).closest('.godmin-form__row')).toBeNull()
	expect(screen.getByRole('button', { name: 'Add field' }).closest('.godmin-form__row')).toBeNull()
})

test('lays a sub field label and kind on one row beside a trash icon that removes it', async () => {
	serveFieldCatalogue([])

	renderScreen()
	await startRepeater()
	await userEvent.click(screen.getByRole('button', { name: 'Add sub field' }))

	const group = screen.getByRole('group', { name: 'Sub field 1' })
	const label = within(group).getByLabelText('Label')
	const kind = within(group).getByRole('combobox', { name: 'Kind' })
	const row = label.closest('.godmin-form__row') as HTMLElement
	expect(row).not.toBeNull()
	expect(group).toContainElement(row)
	expect(row.children).toHaveLength(2)
	expect(row.children[0]).toContainElement(label)
	expect(row.children[1]).toContainElement(kind)
	const remove = within(group).getByRole('button', { name: 'Remove sub field' })
	expect(remove.textContent).toBe('')
	expect(remove.querySelector('svg')).not.toBeNull()
	expect(remove.closest('.godmin-rows__line')).toContainElement(row)

	await userEvent.click(remove)

	expect(screen.queryByRole('group', { name: 'Sub field 1' })).not.toBeInTheDocument()
	expect(screen.getByText('No sub fields yet.')).toBeInTheDocument()
})

test('fills the page with the add form and gives every label the extra room over its kind', async () => {
	serveFieldCatalogue([])

	renderScreen()
	await startRepeater()
	await userEvent.click(screen.getByRole('button', { name: 'Add sub field' }))
	await userEvent.click(screen.getByRole('button', { name: 'Add sub field' }))

	const label = screen.getAllByLabelText('Label')[0]
	const row = label.closest('.godmin-form__row') as HTMLElement
	expect(row.closest('form')).toHaveClass('godmin-form', 'godmin-form--inline')
	const grown = row.querySelectorAll('.godmin-form__grow')
	expect(grown).toHaveLength(1)
	expect(grown[0].parentElement).toBe(row)
	expect(grown[0]).toContainElement(label)
	const groups = screen.getAllByRole('group', { name: /^Sub field \d+$/ })
	expect(groups).toHaveLength(2)
	for (const group of groups) {
		const subLabel = within(group).getByLabelText('Label')
		const kind = within(group).getByRole('combobox', { name: 'Kind' })
		const subRow = subLabel.closest('.godmin-form__row') as HTMLElement
		const subGrown = subRow.querySelectorAll('.godmin-form__grow')
		expect(subGrown).toHaveLength(1)
		expect(subGrown[0].parentElement).toBe(subRow)
		expect(subGrown[0]).toContainElement(subLabel)
		expect(subRow.children[1]).toContainElement(kind)
		expect(subRow.children[1]).not.toHaveClass('godmin-form__grow')
	}
})

test('sets the Add a field and Sub fields headings a size above the field labels', async () => {
	serveFieldCatalogue([])

	renderScreen()
	await startRepeater()

	const add = screen.getByRole('heading', { level: 2, name: 'Add a field' })
	const sub = screen.getByRole('heading', { level: 3, name: 'Sub fields' })
	expect([...add.classList]).toEqual(expect.arrayContaining(textClasses('heading-lg')))
	expect([...sub.classList]).toEqual(expect.arrayContaining(textClasses('heading-md')))
})

test('archiving a field sends its id', async () => {
	serveFieldCatalogue([birthDate])
	const archived = vi.fn()
	server.use(
		graphql.mutation('ArchiveField', async ({ variables }) => {
			archived(variables)
			return HttpResponse.json({ data: { archiveField: true } })
		}),
	)

	renderScreen()
	await archiveField('Birth date')

	await waitFor(() => expect(archived).toHaveBeenCalledWith({ id: birthDate.id }))
	expect(await screen.findByText(archivedSaid('Birth date'))).toBeInTheDocument()
})

const shoeSize = {
	__typename: 'FieldDefinition',
	id: '0198c000-0000-7000-8000-000000000502',
	name: 'shoeSize',
	label: 'Shoe size',
	kind: 'NUMBER',
	subFields: [],
}

const nickname = {
	__typename: 'FieldDefinition',
	id: '0198c000-0000-7000-8000-000000000503',
	name: 'nickname',
	label: 'Nickname',
	kind: 'TEXT',
	subFields: [],
}

const hatSize = {
	__typename: 'FieldDefinition',
	id: '0198c000-0000-7000-8000-000000000504',
	name: 'hatSize',
	label: 'Hat size',
	kind: 'TEXT',
	subFields: [],
}

const faxNumber = {
	__typename: 'FieldDefinition',
	id: '0198c000-0000-7000-8000-000000000505',
	name: 'faxNumber',
	label: 'Fax number',
	kind: 'TEXT',
	subFields: [],
}

/** accepted is the answer of an order the server saved. */
const accepted = { data: { orderFields: true } }

/**
 * Returns the labels of the catalogue rows in the order the table shows them.
 * @returns The labels, top row first.
 */
async function shownLabels() {
	const table = await screen.findByRole('table')
	return within(table)
		.getAllByRole('row')
		.slice(1)
		.map((row) => within(row).getAllByRole('cell')[0].textContent)
}

/**
 * Serves the catalogue from a store that orders, archives and defines fields, holding every order until released.
 * @param live - The live fields in their stored order.
 * @returns The recorders of the orders and archives, the orders' release, the read count and a fields setter.
 */
function serveFieldStore(live: (typeof birthDate)[]) {
	let served = live
	let reads = 0
	const ordered = vi.fn()
	const archived = vi.fn()
	let release = () => {}
	const released = new Promise<void>((resolve) => {
		release = resolve
	})
	server.use(
		graphql.query('FieldCatalogue', () => {
			reads += 1
			return HttpResponse.json({ data: { fields: served, every: served, reservedFieldNames: RESERVED } })
		}),
		graphql.mutation('OrderFields', async ({ variables }) => {
			ordered(variables)
			await released
			served = served
				.filter((field) => variables.ids.includes(field.id))
				.sort((one, other) => variables.ids.indexOf(one.id) - variables.ids.indexOf(other.id))
			return HttpResponse.json(accepted)
		}),
		graphql.mutation('ArchiveField', ({ variables }) => {
			archived(variables)
			served = served.filter((field) => field.id !== variables.id)
			return HttpResponse.json({ data: { archiveField: true } })
		}),
		graphql.mutation('DefineField', () => {
			served = [...served, hatSize]
			return HttpResponse.json({ data: { defineField: hatSize } })
		}),
	)
	return {
		ordered,
		archived,
		release: () => release(),
		reads: () => reads,
		serve: (fields: (typeof birthDate)[]) => {
			served = fields
		},
	}
}

/** Lets every request the screen started reach the server. */
async function settle() {
	await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
}

test('each field row carries arrows that move it and a trash icon that archives it', async () => {
	serveFieldCatalogue([birthDate])

	renderScreen()

	const archive = await screen.findByRole('button', { name: 'Archive Birth date' })
	expect(archive.textContent).toBe('')
	expect(archive.querySelector('svg')).not.toBeNull()
	expect(screen.getByRole('button', { name: 'Move Birth date up' })).toBeInTheDocument()
	expect(screen.getByRole('button', { name: 'Move Birth date down' })).toBeInTheDocument()
	expect(screen.queryByText('Archive')).not.toBeInTheDocument()
})

test('the trash archives at once, asking nothing, and names the field in a toast with an Undo', async () => {
	serveFieldCatalogue([birthDate, shoeSize])
	const archived = capture('ArchiveField', { data: { archiveField: true } })

	renderScreen()
	await archiveField('Birth date')

	await waitFor(() => expect(archived).toHaveBeenCalledWith({ id: birthDate.id }))
	expect(within(await toastOf('"Birth date" archived.')).getByRole('button', { name: 'Undo' })).toBeInTheDocument()
	expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
	expect(screen.getByRole('button', { name: 'Archive Birth date' })).toHaveFocus()
})

test.each([
	['lost on the way', () => HttpResponse.error()],
	['rejected', () => HttpResponse.json(notFound)],
])('an archive %s frees every trash and keeps focus on the one pressed', async (_, answer) => {
	serveFieldCatalogue([birthDate, shoeSize])
	server.use(graphql.mutation('ArchiveField', answer))

	renderScreen()
	await archiveField('Birth date')

	expect(await screen.findByText('Could not archive the field.', TOAST)).toBeInTheDocument()
	const trash = screen.getByRole('button', { name: 'Archive Birth date' })
	await waitFor(() => expect(trash).toHaveFocus())
	expect(trash).not.toHaveAttribute('aria-disabled', 'true')
	expect(screen.getByRole('button', { name: 'Archive Shoe size' })).not.toHaveAttribute('aria-disabled', 'true')
	expect(screen.queryByText(ARCHIVED)).not.toBeInTheDocument()
})

/**
 * Presses the trash of Birth date in the given way while its archive is held, to fail once released.
 * @param press - Presses the trash.
 * @returns The trash and the release of the archive.
 */
async function failingArchive(press: (trash: HTMLElement) => unknown) {
	serveFieldCatalogue([birthDate, shoeSize])
	const archiving = hold('ArchiveField', notFound)

	renderScreen()
	const trash = await screen.findByRole('button', { name: 'Archive Birth date' })
	await press(trash)
	await waitFor(() => expect(archiving.called).toHaveBeenCalledOnce())
	return { trash, release: archiving.release }
}

/**
 * Presses a trash the way a browser that leaves focus on the page does.
 * @param trash - The trash.
 */
function pressLeavingFocus(trash: HTMLElement) {
	act(() => trash.click())
}

test('a failed archive pressed in a browser that leaves focus on the page puts focus on the trash', async () => {
	const { trash, release } = await failingArchive(pressLeavingFocus)
	release()

	expect(await screen.findByText('Could not archive the field.', TOAST)).toBeInTheDocument()
	await waitFor(() => expect(trash).toHaveFocus())
})

test.each([
	[
		'a failed archive pressed in a browser that leaves focus on the page keeps a focus the reader moved',
		pressLeavingFocus,
	],
	['a failed archive leaves focus where the reader moved it', (trash: HTMLElement) => userEvent.click(trash)],
])('%s', async (_, press) => {
	const { release } = await failingArchive(press)
	const label = screen.getByLabelText('Label')
	await userEvent.click(label)
	release()

	expect(await screen.findByText('Could not archive the field.', TOAST)).toBeInTheDocument()
	await settle()
	expect(label).toHaveFocus()
})

test('the arrows at the ends of the list are marked disabled and send nothing', async () => {
	serveFieldCatalogue([birthDate, shoeSize])
	const ordered = capture('OrderFields', accepted)

	renderScreen()
	const top = await screen.findByRole('button', { name: 'Move Birth date up' })
	const bottom = screen.getByRole('button', { name: 'Move Shoe size down' })
	expect(top).toHaveAttribute('aria-disabled', 'true')
	expect(bottom).toHaveAttribute('aria-disabled', 'true')
	expect(screen.getByRole('button', { name: 'Move Birth date down' })).not.toHaveAttribute('aria-disabled', 'true')
	expect(screen.getByRole('button', { name: 'Move Shoe size up' })).not.toHaveAttribute('aria-disabled', 'true')
	await userEvent.click(top)
	await userEvent.click(bottom)
	await userEvent.click(screen.getByRole('button', { name: 'Move Shoe size up' }))

	await waitFor(() => expect(ordered).toHaveBeenCalledTimes(1))
	expect(ordered).toHaveBeenCalledWith({ ids: [shoeSize.id, birthDate.id] })
})

test('a move shows the new order at once and sends only the live fields in it', async () => {
	serveFieldCatalogue([birthDate, shoeSize, nickname], [faxNumber])
	const ordered = hold('OrderFields', accepted)

	renderScreen()
	await userEvent.click(await screen.findByRole('button', { name: 'Move Nickname up' }))

	expect(await shownLabels()).toEqual(['Birth date', 'Nickname', 'Shoe size'])
	await waitFor(() => expect(ordered.called).toHaveBeenCalledTimes(1))
	expect(ordered.called).toHaveBeenCalledWith({ ids: [birthDate.id, nickname.id, shoeSize.id] })
	ordered.release()
})

test('a move while an order is unanswered waits for its answer, sends the latest order, then reads once', async () => {
	const store = serveFieldStore([birthDate, shoeSize, nickname])
	const { graph } = fakeGraphClient([plugin])

	renderScreen(graph)
	await userEvent.click(await screen.findByRole('button', { name: 'Move Birth date down' }))
	await userEvent.click(screen.getByRole('button', { name: 'Move Birth date down' }))
	expect(await shownLabels()).toEqual(['Shoe size', 'Nickname', 'Birth date'])
	await waitFor(() => expect(store.ordered).toHaveBeenCalledTimes(1))
	await settle()

	expect(store.ordered).toHaveBeenCalledTimes(1)
	expect(store.ordered).toHaveBeenCalledWith({ ids: [shoeSize.id, birthDate.id, nickname.id] })
	store.release()
	await waitFor(() => expect(store.ordered).toHaveBeenCalledTimes(2))
	expect(store.ordered).toHaveBeenLastCalledWith({ ids: [shoeSize.id, nickname.id, birthDate.id] })
	await waitFor(() => expect(store.reads()).toBe(2))
	await settle()
	expect(store.reads()).toBe(2)
	expect(graph.refetch).toHaveBeenCalledTimes(1)
	expect(await shownLabels()).toEqual(['Shoe size', 'Nickname', 'Birth date'])
})

test('a move pressed as an order answer lands sends the order it shows', async () => {
	const store = serveFieldStore([birthDate, shoeSize, nickname])
	const { graph } = fakeGraphClient([plugin])
	const refetch = vi.mocked(graph.refetch)
	const read = refetch.getMockImplementation() as typeof graph.refetch
	refetch.mockImplementationOnce((operations) => {
		read(operations)
		screen.getByRole('button', { name: 'Move Birth date down' }).click()
	})

	renderScreen(graph)
	await userEvent.click(await screen.findByRole('button', { name: 'Move Birth date down' }))
	await waitFor(() => expect(store.ordered).toHaveBeenCalledTimes(1))
	store.release()

	await waitFor(() => expect(store.ordered).toHaveBeenCalledTimes(2))
	expect(store.ordered).toHaveBeenLastCalledWith({ ids: [shoeSize.id, nickname.id, birthDate.id] })
	await waitFor(() => expect(store.reads()).toBe(3))
	await settle()
	expect(await shownLabels()).toEqual(['Shoe size', 'Nickname', 'Birth date'])
})

test('a refused order drops the moves made while it was unanswered and shows the fields as they are', async () => {
	speakTemplates()
	let served = [birthDate, shoeSize, nickname]
	server.use(
		graphql.query('FieldCatalogue', () =>
			HttpResponse.json({ data: { fields: served, every: served, reservedFieldNames: RESERVED } }),
		),
	)
	const refused = hold('OrderFields', refusal('CONFLICT', 'field_order_incomplete'))
	const { graph } = fakeGraphClient([plugin])

	renderScreen(graph)
	await userEvent.click(await screen.findByRole('button', { name: 'Move Birth date down' }))
	await userEvent.click(screen.getByRole('button', { name: 'Move Birth date down' }))
	expect(await shownLabels()).toEqual(['Shoe size', 'Nickname', 'Birth date'])
	served = [birthDate, shoeSize, nickname, hatSize]
	refused.release()

	expect(await screen.findByText(ORDER_REFUSED, TOAST)).toBeInTheDocument()
	expect(await screen.findByRole('button', { name: 'Archive Hat size' })).toBeInTheDocument()
	expect(await shownLabels()).toEqual(['Birth date', 'Shoe size', 'Nickname', 'Hat size'])
	await settle()
	expect(refused.called).toHaveBeenCalledTimes(1)
	expect(graph.refetch).toHaveBeenCalledTimes(1)
})

test('an order lost after an earlier one was saved keeps the order the earlier one saved', async () => {
	let liveFields = [birthDate, shoeSize, nickname]
	const sentOrders = vi.fn()
	let answerFirstOrder = () => {}
	const firstOrderGate = new Promise<void>((resolve) => {
		answerFirstOrder = resolve
	})
	server.use(
		graphql.query('FieldCatalogue', () =>
			HttpResponse.json({ data: { fields: liveFields, every: liveFields, reservedFieldNames: RESERVED } }),
		),
		graphql.mutation('OrderFields', async ({ variables }) => {
			sentOrders(variables)
			if (sentOrders.mock.calls.length > 1) {
				return HttpResponse.error()
			}
			await firstOrderGate
			liveFields = [...liveFields].sort((one, other) => variables.ids.indexOf(one.id) - variables.ids.indexOf(other.id))
			return HttpResponse.json(accepted)
		}),
	)
	const { graph } = fakeGraphClient([plugin])

	renderScreen(graph)
	await userEvent.click(await screen.findByRole('button', { name: 'Move Birth date down' }))
	await userEvent.click(screen.getByRole('button', { name: 'Move Birth date down' }))
	await waitFor(() => expect(sentOrders).toHaveBeenCalledTimes(1))
	answerFirstOrder()

	expect(await screen.findByText('Could not order the fields.', TOAST)).toBeInTheDocument()
	expect(await shownLabels()).toEqual(['Shoe size', 'Birth date', 'Nickname'])
	expect(sentOrders).toHaveBeenCalledTimes(2)
	await userEvent.click(screen.getByRole('button', { name: 'Move Nickname up' }))
	await waitFor(() => expect(sentOrders).toHaveBeenCalledTimes(3))
	await settle()
	expect(await shownLabels()).toEqual(['Shoe size', 'Birth date', 'Nickname'])
	expect(graph.refetch).toHaveBeenCalledTimes(2)
	expect(graph.refetch).toHaveBeenCalledWith(['FieldCatalogue'])
})

test('a rejected order after an earlier one was saved shows the order the earlier one saved at once', async () => {
	speakTemplates()
	const catalogueReads = vi.fn()
	let releaseCatalogueRead = () => {}
	const catalogueReadGate = new Promise<void>((resolve) => {
		releaseCatalogueRead = resolve
	})
	const sentOrders = vi.fn()
	let answerFirstOrder = () => {}
	const firstOrderGate = new Promise<void>((resolve) => {
		answerFirstOrder = resolve
	})
	server.use(
		graphql.query('FieldCatalogue', async () => {
			catalogueReads()
			if (catalogueReads.mock.calls.length > 1) {
				await catalogueReadGate
			}
			const liveFields = [birthDate, shoeSize, nickname]
			return HttpResponse.json({ data: { fields: liveFields, every: liveFields, reservedFieldNames: RESERVED } })
		}),
		graphql.mutation('OrderFields', async ({ variables }) => {
			sentOrders(variables)
			if (sentOrders.mock.calls.length > 1) {
				return HttpResponse.json(refusal('CONFLICT', 'field_order_incomplete'))
			}
			await firstOrderGate
			return HttpResponse.json(accepted)
		}),
	)

	renderScreen()
	await userEvent.click(await screen.findByRole('button', { name: 'Move Birth date down' }))
	await userEvent.click(screen.getByRole('button', { name: 'Move Birth date down' }))
	await waitFor(() => expect(sentOrders).toHaveBeenCalledTimes(1))
	answerFirstOrder()

	expect(await screen.findByText(ORDER_REFUSED, TOAST)).toBeInTheDocument()
	expect(sentOrders).toHaveBeenLastCalledWith({ ids: [shoeSize.id, nickname.id, birthDate.id] })
	await waitFor(() => expect(catalogueReads).toHaveBeenCalledTimes(2))
	expect(await shownLabels()).toEqual(['Shoe size', 'Birth date', 'Nickname'])
	releaseCatalogueRead()
})

test('a field archived while an order is unanswered leaves the list and the next order', async () => {
	const store = serveFieldStore([birthDate, shoeSize, nickname])

	renderScreen()
	await userEvent.click(await screen.findByRole('button', { name: 'Move Nickname up' }))
	await archiveField('Shoe size')
	await waitFor(() => expect(screen.queryByText('Shoe size')).not.toBeInTheDocument())

	expect(await shownLabels()).toEqual(['Birth date', 'Nickname'])
	await userEvent.click(screen.getByRole('button', { name: 'Move Nickname up' }))
	store.release()
	await waitFor(() => expect(store.ordered).toHaveBeenCalledTimes(2))
	expect(store.ordered).toHaveBeenLastCalledWith({ ids: [nickname.id, birthDate.id] })
})

test('a field defined while an order is unanswered joins the end of the order on screen', async () => {
	const store = serveFieldStore([birthDate, shoeSize, nickname])

	renderScreen()
	await userEvent.click(await screen.findByRole('button', { name: 'Move Birth date down' }))
	await defineLabelled('Hat size')

	expect(await screen.findByRole('button', { name: 'Archive Hat size' })).toBeInTheDocument()
	expect(await shownLabels()).toEqual(['Shoe size', 'Birth date', 'Nickname', 'Hat size'])
	store.release()
	await waitFor(() => expect(store.ordered).toHaveBeenCalledTimes(2))
	expect(store.ordered).toHaveBeenLastCalledWith({ ids: [shoeSize.id, birthDate.id, nickname.id, hatSize.id] })
})

test('a saved order reads the catalogue again and shows what the server answers', async () => {
	let served = [birthDate, shoeSize]
	server.use(
		graphql.query('FieldCatalogue', () =>
			HttpResponse.json({ data: { fields: served, every: served, reservedFieldNames: RESERVED } }),
		),
		graphql.mutation('OrderFields', () => {
			served = [nickname, shoeSize, birthDate]
			return HttpResponse.json(accepted)
		}),
	)
	const { graph } = fakeGraphClient([plugin])

	renderScreen(graph)
	await userEvent.click(await screen.findByRole('button', { name: 'Move Birth date down' }))

	await waitFor(() => expect(graph.refetch).toHaveBeenCalledWith(['FieldCatalogue']))
	await waitFor(async () => expect(await shownLabels()).toEqual(['Nickname', 'Shoe size', 'Birth date']))
	expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('says aloud that the order was saved once the last order worked', async () => {
	serveFieldCatalogue([birthDate, shoeSize])
	capture('OrderFields', accepted)

	renderScreen()
	await userEvent.click(await screen.findByRole('button', { name: 'Move Birth date down' }))

	await waitFor(() => expect(getAnnouncement()).toContain(ORDER_SAVED_MESSAGE))
})

test('says nothing aloud about the order while a later order is still on its way', async () => {
	serveFieldCatalogue([birthDate, shoeSize, nickname])
	const sentOrders = vi.fn()
	const orderReleases: (() => void)[] = []
	server.use(
		graphql.mutation('OrderFields', async ({ variables }) => {
			sentOrders(variables)
			await new Promise<void>((resolve) => orderReleases.push(resolve))
			return HttpResponse.json(accepted)
		}),
	)

	renderScreen()
	await userEvent.click(await screen.findByRole('button', { name: 'Move Birth date down' }))
	await userEvent.click(screen.getByRole('button', { name: 'Move Birth date down' }))
	await waitFor(() => expect(sentOrders).toHaveBeenCalledTimes(1))
	orderReleases[0]()
	await waitFor(() => expect(sentOrders).toHaveBeenCalledTimes(2))
	await settle()

	expect(getAnnouncement()).not.toContain(ORDER_SAVED_MESSAGE)
	orderReleases[1]()
	await waitFor(() => expect(getAnnouncement()).toContain(ORDER_SAVED_MESSAGE))
})

test('a failed order puts the rows back and says so', async () => {
	serveFieldCatalogue([birthDate, shoeSize])
	server.use(graphql.mutation('OrderFields', () => HttpResponse.json({ errors: [{ message: 'boom' }] })))

	renderScreen()
	await userEvent.click(await screen.findByRole('button', { name: 'Move Birth date down' }))

	expect(await screen.findByText('Could not order the fields.', TOAST)).toBeInTheDocument()
	expect(screen.queryByRole('alert')).not.toBeInTheDocument()
	expect(await shownLabels()).toEqual(['Birth date', 'Shoe size'])
})

test('each failed order says so once', async () => {
	serveFieldCatalogue([birthDate, shoeSize])
	server.use(graphql.mutation('OrderFields', () => HttpResponse.error()))

	renderScreen()
	await userEvent.click(await screen.findByRole('button', { name: 'Move Birth date down' }))
	await screen.findByText('Could not order the fields.', TOAST)
	await settle()
	expect(screen.getAllByText('Could not order the fields.', TOAST)).toHaveLength(1)
	await userEvent.click(screen.getByRole('button', { name: 'Move Birth date down' }))

	await waitFor(() => expect(screen.getAllByText('Could not order the fields.', TOAST)).toHaveLength(2))
})

test('a refused order says it was not saved and shows the server order at once', async () => {
	speakTemplates()
	const reads = vi.fn()
	let releaseRead = () => {}
	const reread = new Promise<void>((resolve) => {
		releaseRead = resolve
	})
	server.use(
		graphql.query('FieldCatalogue', async () => {
			reads()
			if (reads.mock.calls.length > 1) {
				await reread
			}
			const served = [birthDate, shoeSize]
			return HttpResponse.json({ data: { fields: served, every: served, reservedFieldNames: RESERVED } })
		}),
		graphql.mutation('OrderFields', () => HttpResponse.json(refusal('CONFLICT', 'field_order_incomplete'))),
	)

	renderScreen()
	await userEvent.click(await screen.findByRole('button', { name: 'Move Birth date down' }))

	expect(await screen.findByText(ORDER_REFUSED, TOAST)).toBeInTheDocument()
	await waitFor(() => expect(reads).toHaveBeenCalledTimes(2))
	expect(await shownLabels()).toEqual(['Birth date', 'Shoe size'])
	releaseRead()
})

test('a refused order reads the catalogue again', async () => {
	serveFieldCatalogue([birthDate, shoeSize])
	server.use(graphql.mutation('OrderFields', () => HttpResponse.json(refusal('CONFLICT', 'field_order_incomplete'))))
	const { graph } = fakeGraphClient([plugin])

	renderScreen(graph)
	await userEvent.click(await screen.findByRole('button', { name: 'Move Birth date down' }))
	await screen.findByText(`Could not order the fields. ${REFUSED_WORDS}`, TOAST)

	await waitFor(() => expect(graph.refetch).toHaveBeenCalledWith(['FieldCatalogue']))
})

test('an order lost on the way puts the rows back and reads the catalogue again', async () => {
	serveFieldCatalogue([birthDate, shoeSize])
	server.use(graphql.mutation('OrderFields', () => HttpResponse.error()))
	const { graph } = fakeGraphClient([plugin])

	renderScreen(graph)
	await userEvent.click(await screen.findByRole('button', { name: 'Move Birth date down' }))

	expect(await screen.findByText('Could not order the fields.', TOAST)).toBeInTheDocument()
	expect(await shownLabels()).toEqual(['Birth date', 'Shoe size'])
	await waitFor(() => expect(graph.refetch).toHaveBeenCalledWith(['FieldCatalogue']))
})

test('the pressed arrow keeps focus and scrolls into view as its row moves', async () => {
	serveFieldCatalogue([birthDate, shoeSize])
	const ordered = hold('OrderFields', accepted)

	renderScreen()
	const down = await screen.findByRole('button', { name: 'Move Birth date down' })
	await userEvent.click(down)

	expect(await shownLabels()).toEqual(['Shoe size', 'Birth date'])
	expect(down).toHaveFocus()
	expect(scrolled).toHaveBeenCalledTimes(1)
	expect(scrolled.mock.contexts[0]).toBe(down)
	expect(scrolled).toHaveBeenCalledWith({ block: 'nearest' })
	ordered.release()
})

test('focus outside the list stays put and scrolls nothing as the rows change', async () => {
	let served = [birthDate]
	server.use(
		graphql.query('FieldCatalogue', () =>
			HttpResponse.json({ data: { fields: served, every: served, reservedFieldNames: RESERVED } }),
		),
		graphql.mutation('DefineField', () => {
			served = [shoeSize, birthDate]
			return HttpResponse.json({ data: { defineField: shoeSize } })
		}),
	)

	renderScreen()
	await defineLabelled('Shoe size')

	await waitFor(async () => expect(await shownLabels()).toEqual(['Shoe size', 'Birth date']))
	expect(screen.getByRole('button', { name: 'Add field' })).toHaveFocus()
	expect(scrolled).not.toHaveBeenCalled()
	expect(screen.getByText('Field added.')).toBeInTheDocument()
})

test('a second press on the trash before the archive is answered sends nothing more', async () => {
	serveFieldCatalogue([birthDate, shoeSize])
	const archived = vi.fn()
	let answer = () => {}
	const answered = new Promise<void>((resolve) => {
		answer = resolve
	})
	server.use(
		graphql.mutation('ArchiveField', async ({ variables }) => {
			archived(variables)
			if (archived.mock.calls.length > 1) {
				return HttpResponse.json(notFound)
			}
			await answered
			return HttpResponse.json({ data: { archiveField: true } })
		}),
	)
	const { graph } = fakeGraphClient([plugin])

	renderScreen(graph)
	const trash = await screen.findByRole('button', { name: 'Archive Birth date' })
	await userEvent.click(trash)
	await userEvent.click(trash)
	await waitFor(() => expect(archived).toHaveBeenCalledTimes(1))
	expect(trash).toHaveAttribute('aria-disabled', 'true')
	expect(trash).toHaveFocus()
	expect(screen.getByRole('button', { name: 'Archive Shoe size' })).toHaveAttribute('aria-disabled', 'true')
	await settle()
	answer()

	await waitFor(() => expect(graph.refetch).toHaveBeenCalledWith(['FieldCatalogue']))
	await settle()
	expect(archived).toHaveBeenCalledTimes(1)
	expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('every trash stays locked until the read drops the archived row', async () => {
	let served = [birthDate, shoeSize, nickname]
	let gated = false
	let releaseRead = () => {}
	const reread = new Promise<void>((resolve) => {
		releaseRead = resolve
	})
	server.use(
		graphql.query('FieldCatalogue', async () => {
			if (gated) {
				await reread
			}
			return HttpResponse.json({ data: { fields: served, every: served, reservedFieldNames: RESERVED } })
		}),
		graphql.mutation('ArchiveField', ({ variables }) => {
			served = served.filter((field) => field.id !== variables.id)
			gated = true
			return HttpResponse.json({ data: { archiveField: true } })
		}),
	)
	const { graph } = fakeGraphClient([plugin])

	renderScreen(graph)
	await archiveField('Shoe size')
	await waitFor(() => expect(graph.refetch).toHaveBeenCalledWith(['FieldCatalogue']))
	await settle()

	const row = within(rowOf('Shoe size'))
	expect(row.getByRole('button', { name: 'Archive Shoe size' })).toHaveAttribute('aria-disabled', 'true')
	expect(screen.getByRole('button', { name: 'Archive Nickname' })).toHaveAttribute('aria-disabled', 'true')
	releaseRead()
	await waitFor(() => expect(screen.getByRole('group', { name: 'Fields' })).toHaveFocus())
	expect(screen.getByRole('button', { name: 'Archive Nickname' })).not.toHaveAttribute('aria-disabled', 'true')
})

/**
 * Makes every later read fail once the returned release runs, holding each read until then.
 * @returns The release.
 */
function failReadsOnRelease() {
	let release = () => {}
	const held = new Promise<void>((resolve) => {
		release = resolve
	})
	server.use(
		graphql.query('FieldCatalogue', async () => {
			await held
			return HttpResponse.json(READ_FAILED)
		}),
	)
	return () => release()
}

/** Makes the server answer that an archive worked. */
function acceptArchives() {
	server.use(graphql.mutation('ArchiveField', () => HttpResponse.json({ data: { archiveField: true } })))
}

test('a read that fails after an archive frees the rows beside a notice', async () => {
	serveFieldCatalogue([birthDate, shoeSize, nickname])
	acceptArchives()
	renderScreen()
	await screen.findByRole('button', { name: 'Archive Shoe size' })
	failReadsOnRelease()()

	await archiveField('Shoe size')

	expect(await screen.findByRole('alert')).toHaveTextContent('The fields could not be loaded.')
	expect(screen.getByRole('button', { name: 'Archive Nickname' })).not.toHaveAttribute('aria-disabled', 'true')
	await waitFor(() => expect(screen.getByRole('button', { name: 'Archive Shoe size' })).toHaveFocus())
})

test('a read that failed before an archive leaves every trash locked until the next read answers', async () => {
	serveFieldCatalogue([birthDate, shoeSize, nickname])
	server.use(graphql.mutation('ArchiveField', () => HttpResponse.json(refusal('NOT_FOUND', 'field_not_found'))))
	renderScreen()
	await screen.findByRole('button', { name: 'Archive Shoe size' })
	failReadsOnRelease()()
	await archiveField('Shoe size')
	await screen.findByRole('alert')
	acceptArchives()
	const release = failReadsOnRelease()

	await archiveField('Shoe size')
	await settle()

	const trash = screen.getByRole('button', { name: 'Archive Shoe size' })
	expect(trash).toHaveAttribute('aria-disabled', 'true')
	release()
	await waitFor(() => expect(trash).not.toHaveAttribute('aria-disabled', 'true'))
	expect(screen.getByRole('button', { name: 'Archive Nickname' })).not.toHaveAttribute('aria-disabled', 'true')
})

test('a read failing while an archive is on its way leaves every trash locked until the answer', async () => {
	serveFieldCatalogue([birthDate, shoeSize, nickname])
	const archive = hold('ArchiveField', { data: { archiveField: true } })
	const { graph } = fakeGraphClient([plugin])
	renderScreen(graph)
	await screen.findByRole('button', { name: 'Archive Shoe size' })
	failReadsOnRelease()()

	await archiveField('Shoe size')
	act(() => graph.refetch(['FieldCatalogue']))

	await screen.findByRole('alert')
	expect(screen.getByRole('button', { name: 'Archive Shoe size' })).toHaveAttribute('aria-disabled', 'true')
	expect(screen.getByRole('button', { name: 'Archive Nickname' })).toHaveAttribute('aria-disabled', 'true')
	archive.release()
	await waitFor(() =>
		expect(screen.getByRole('button', { name: 'Archive Nickname' })).not.toHaveAttribute('aria-disabled', 'true'),
	)
	expect(screen.getByRole('button', { name: 'Archive Shoe size' })).not.toHaveAttribute('aria-disabled', 'true')
})

test('a read that fails after an archive leaves a focus the reader moved elsewhere', async () => {
	serveFieldCatalogue([birthDate, shoeSize])
	acceptArchives()
	renderScreen()
	await screen.findByRole('button', { name: 'Archive Shoe size' })
	const release = failReadsOnRelease()
	await archiveField('Shoe size')
	await settle()
	const label = screen.getAllByLabelText('Label')[0]
	act(() => label.focus())

	release()

	await screen.findByRole('alert')
	await settle()
	expect(label).toHaveFocus()
})

test('a read that works after one that failed takes the notice away and shows what it holds', async () => {
	serveFieldCatalogue([birthDate, shoeSize])
	acceptArchives()
	renderScreen()
	await screen.findByRole('button', { name: 'Archive Shoe size' })
	failReadsOnRelease()()
	await archiveField('Shoe size')
	await screen.findByRole('alert')
	serveFieldCatalogue([nickname])

	await archiveField('Birth date')

	expect(await screen.findByText('Nickname')).toBeInTheDocument()
	expect(screen.queryByRole('alert')).not.toBeInTheDocument()
	expect(screen.queryByText('Shoe size')).not.toBeInTheDocument()
})

test('an archive lost on the way can be pressed again', async () => {
	serveFieldCatalogue([birthDate])
	const archived = vi.fn()
	server.use(
		graphql.mutation('ArchiveField', ({ variables }) => {
			archived(variables)
			return HttpResponse.error()
		}),
	)

	renderScreen()
	await archiveField('Birth date')
	expect(await screen.findByText('Could not archive the field.', TOAST)).toBeInTheDocument()
	await archiveField('Birth date')

	await waitFor(() => expect(archived).toHaveBeenCalledTimes(2))
})

test.each([
	['a middle row', 'Shoe size', 'Archive Nickname'],
	['the last row', 'Nickname', 'Archive Shoe size'],
])('after an archive of %s focus moves to the list group', async (_, archived, near) => {
	serveFieldStore([birthDate, shoeSize, nickname])

	renderScreen()
	await archiveField(archived)
	await waitFor(() => expect(screen.queryByText(archived)).not.toBeInTheDocument())

	expect(screen.getByRole('group', { name: 'Fields' })).toHaveFocus()
	const trash = screen.getByRole('button', { name: near })
	expect(trash).not.toHaveFocus()
	expect(trash).not.toHaveAttribute('aria-disabled', 'true')
	expect(screen.getByText(archivedSaid(archived))).toBeInTheDocument()
})

test('a second Enter or Space after an archive archives nothing more', async () => {
	const store = serveFieldStore([birthDate, shoeSize, nickname])

	renderScreen()
	const trash = await screen.findByRole('button', { name: 'Archive Shoe size' })
	act(() => trash.focus())
	await userEvent.keyboard('{Enter}')
	await waitFor(() => expect(screen.queryByText('Shoe size')).not.toBeInTheDocument())
	await userEvent.keyboard('{Enter}')
	await userEvent.keyboard(' ')
	await settle()

	expect(store.archived).toHaveBeenCalledOnce()
	expect(store.archived).toHaveBeenCalledWith({ id: shoeSize.id })
	expect(screen.getByText('Nickname')).toBeInTheDocument()
})

test('a row a read drops while its trash holds focus hands focus to the list group', async () => {
	const store = serveFieldStore([birthDate, shoeSize, nickname])
	const { graph } = fakeGraphClient([plugin])

	renderScreen(graph)
	const trash = await screen.findByRole('button', { name: 'Archive Shoe size' })
	act(() => trash.focus())
	store.serve([birthDate, nickname])
	act(() => graph.refetch(['FieldCatalogue']))
	await waitFor(() => expect(screen.queryByText('Shoe size')).not.toBeInTheDocument())

	expect(screen.getByRole('group', { name: 'Fields' })).toHaveFocus()
	expect(screen.getByRole('button', { name: 'Archive Nickname' })).not.toHaveFocus()
})

test('a row a read drops hands focus to the same arrow in the next row', async () => {
	const store = serveFieldStore([birthDate, shoeSize, nickname])
	const { graph } = fakeGraphClient([plugin])

	renderScreen(graph)
	const down = await screen.findByRole('button', { name: 'Move Shoe size down' })
	act(() => down.focus())
	store.serve([birthDate, nickname])
	act(() => graph.refetch(['FieldCatalogue']))
	await waitFor(() => expect(screen.queryByText('Shoe size')).not.toBeInTheDocument())

	expect(screen.getByRole('button', { name: 'Move Nickname down' })).toHaveFocus()
})

test('after the last field is archived focus moves to the list group', async () => {
	serveFieldStore([birthDate])

	renderScreen()
	await archiveField('Birth date')

	expect(await screen.findByText(/No fields yet/i)).toBeInTheDocument()
	const fieldListGroup = screen.getByRole('group', { name: 'Fields' })
	expect(fieldListGroup).toHaveFocus()
	expect(fieldListGroup).toHaveAttribute('tabindex', '-1')
	expect(screen.getByText(archivedSaid('Birth date'))).toBeInTheDocument()
})

test('a field brought back after the reader archived it shows again', async () => {
	const store = serveFieldStore([birthDate, shoeSize])

	renderScreen()
	await archiveField('Birth date')
	await waitFor(() => expect(screen.queryByText('Birth date')).not.toBeInTheDocument())
	store.serve([shoeSize, birthDate])
	await defineLabelled('Hat size')

	await waitFor(async () => expect(await shownLabels()).toEqual(['Shoe size', 'Birth date', 'Hat size']))
})

test('a field that leaves and comes back after a failed archive leaves focus where the reader is', async () => {
	const store = serveFieldStore([birthDate, shoeSize])
	server.use(graphql.mutation('ArchiveField', () => HttpResponse.json(notFound)))
	const { graph } = fakeGraphClient([plugin])

	renderScreen(graph)
	await archiveField('Birth date')
	await screen.findByText('Could not archive the field.', TOAST)
	store.serve([shoeSize])
	act(() => graph.refetch(['FieldCatalogue']))
	await waitFor(() => expect(screen.queryByText('Birth date')).not.toBeInTheDocument())
	store.serve([shoeSize, birthDate])
	await defineLabelled('Hat size')
	await waitFor(async () => expect(await shownLabels()).toEqual(['Shoe size', 'Birth date', 'Hat size']))
	await settle()

	expect(screen.getByRole('button', { name: 'Add field' })).toHaveFocus()
})

test('a list holding fields is one tab stop so a keyboard can scroll it', async () => {
	serveFieldCatalogue([birthDate])

	renderScreen()
	await screen.findByRole('button', { name: 'Archive Birth date' })

	expect(screen.getByRole('group', { name: 'Fields' })).toHaveAttribute('tabindex', '0')
})

/** StoredField is a catalogue row as a test server keeps it. */
interface StoredField {
	id: string
	name: string
}

/**
 * Serves the catalogue from a store that archives fields, revives one last when its name is defined, and orders.
 * @param live - The live fields in their stored order.
 * @param defining - Settles once the defines may answer.
 * @returns The recorders of the defines and the orders.
 */
function serveRevivingStore<Field extends StoredField>(live: Field[], defining: Promise<void> = Promise.resolve()) {
	let served = live
	let archived: Field[] = []
	const defined = vi.fn()
	const ordered = vi.fn()
	server.use(
		graphql.query('FieldCatalogue', () =>
			HttpResponse.json({ data: { fields: served, every: [...served, ...archived], reservedFieldNames: RESERVED } }),
		),
		graphql.mutation('ArchiveField', ({ variables }) => {
			archived = [...archived, ...served.filter((field) => field.id === variables.id)]
			served = served.filter((field) => field.id !== variables.id)
			return HttpResponse.json({ data: { archiveField: true } })
		}),
		graphql.mutation('DefineField', async ({ variables }) => {
			defined(variables)
			await defining
			const revived = archived.find((field) => field.name === variables.name) as Field
			archived = archived.filter((field) => field !== revived)
			served = [...served, revived]
			return HttpResponse.json({ data: { defineField: revived } })
		}),
		graphql.mutation('OrderFields', ({ variables }) => {
			ordered(variables)
			const live = served.map((field) => field.id)
			if (variables.ids.length !== live.length || !live.every((id) => variables.ids.includes(id))) {
				return HttpResponse.json(refusal('CONFLICT', 'field_order_incomplete'))
			}
			served = [...served].sort((one, other) => variables.ids.indexOf(one.id) - variables.ids.indexOf(other.id))
			return HttpResponse.json(accepted)
		}),
	)
	return { defined, ordered }
}

test('Undo brings an archived field back in its place and names it in a toast', async () => {
	const store = serveRevivingStore([birthDate, shoeSize, nickname])

	renderScreen()
	await archiveField('Shoe size')
	await waitFor(() => expect(screen.queryByText('Shoe size')).not.toBeInTheDocument())
	await undoArchive('Shoe size')

	expect(await screen.findByText('"Shoe size" has been restored.', TOAST)).toBeInTheDocument()
	await waitFor(async () => expect(await shownLabels()).toEqual(['Birth date', 'Shoe size', 'Nickname']))
	expect(store.defined).toHaveBeenCalledWith({ name: 'shoeSize', label: 'Shoe size', kind: 'NUMBER', subFields: [] })
	expect(store.ordered).toHaveBeenCalledWith({ ids: [birthDate.id, shoeSize.id, nickname.id] })
})

test('Undo sends a repeater back with its sub fields as the catalogue showed them', async () => {
	const store = serveRevivingStore([birthDate, history])

	renderScreen()
	await archiveField('History')
	await undoArchive('History')

	await waitFor(() => expect(store.defined).toHaveBeenCalledOnce())
	expect(store.defined).toHaveBeenCalledWith({
		name: 'history',
		label: 'History',
		kind: 'REPEATER',
		subFields: [
			{ name: 'date', label: 'Date', kind: 'DATE' },
			{ name: 'comment', label: 'Comment', kind: 'LONGTEXT' },
		],
	})
})

test('Undo pressed before the read drops the row frees every trash', async () => {
	serveRevivingStore([birthDate, shoeSize, nickname])
	const { graph } = fakeGraphClient([plugin])
	vi.mocked(graph.refetch).mockImplementation(() => {})

	renderScreen(graph)
	await archiveField('Shoe size')
	await toastOf(archivedSaid('Shoe size'))
	expect(screen.getByRole('button', { name: 'Archive Nickname' })).toHaveAttribute('aria-disabled', 'true')
	await undoArchive('Shoe size')

	await waitFor(() =>
		expect(screen.getByRole('button', { name: 'Archive Nickname' })).not.toHaveAttribute('aria-disabled', 'true'),
	)
	expect(screen.getByRole('button', { name: 'Archive Shoe size' })).not.toHaveAttribute('aria-disabled', 'true')
})

test('Undo of an earlier archive while a later one waits for its read orders only the live fields', async () => {
	const store = serveRevivingStore([birthDate, shoeSize, nickname])
	const { graph } = fakeGraphClient([plugin])

	renderScreen(graph)
	await archiveField('Shoe size')
	await waitFor(() => expect(screen.queryByText('Shoe size')).not.toBeInTheDocument())
	vi.mocked(graph.refetch).mockImplementation(() => {})
	await archiveField('Nickname')
	await toastOf(archivedSaid('Nickname'))
	await undoArchive('Shoe size')
	await screen.findByText(restoredSaid('Shoe size'), TOAST)

	await waitFor(() => expect(store.ordered).toHaveBeenCalledOnce())
	expect(store.ordered).toHaveBeenCalledWith({ ids: [birthDate.id, shoeSize.id] })
	await settle()
	expect(screen.queryByText(/^Could not order the fields\./)).not.toBeInTheDocument()
})

test('Undo puts focus on the trash of the field it brings back once its row shows', async () => {
	serveRevivingStore([birthDate, shoeSize, nickname])

	renderScreen()
	await archiveField('Shoe size')
	await waitFor(() => expect(screen.queryByText('Shoe size')).not.toBeInTheDocument())
	await undoArchive('Shoe size')

	await screen.findByText(restoredSaid('Shoe size'), TOAST)
	await waitFor(() => expect(screen.getByRole('button', { name: 'Archive Shoe size' })).toHaveFocus())
})

test('Undo leaves a focus the reader moved before the field came back', async () => {
	serveRevivingStore([birthDate, shoeSize, nickname])
	const { graph } = fakeGraphClient([plugin])
	const read = vi.mocked(graph.refetch).getMockImplementation() as typeof graph.refetch

	renderScreen(graph)
	await archiveField('Shoe size')
	await waitFor(() => expect(screen.queryByText('Shoe size')).not.toBeInTheDocument())
	vi.mocked(graph.refetch).mockImplementation(() => {})
	await undoArchive('Shoe size')
	await screen.findByText(restoredSaid('Shoe size'), TOAST)
	const label = screen.getByLabelText('Label')
	await userEvent.click(label)
	act(() => read(['FieldCatalogue']))

	await waitFor(() => expect(screen.getByRole('button', { name: 'Archive Shoe size' })).toBeInTheDocument())
	await settle()
	expect(label).toHaveFocus()
})

test('a restore that fails puts focus on the field list', async () => {
	serveRevivingStore([birthDate, shoeSize])
	server.use(graphql.mutation('DefineField', () => HttpResponse.json(refusal('CONFLICT', 'field_name_taken'))))

	renderScreen()
	await archiveField('Shoe size')
	await waitFor(() => expect(screen.queryByText('Shoe size')).not.toBeInTheDocument())
	await undoArchive('Shoe size')

	await screen.findByText(/^Could not restore the field\./, TOAST)
	await waitFor(() => expect(screen.getByRole('group', { name: 'Fields' })).toHaveFocus())
})

test('a restore that fails leaves a focus the reader moved', async () => {
	serveRevivingStore([birthDate, shoeSize])
	const defineAnswerGate = hold('DefineField', refusal('CONFLICT', 'field_name_taken'))

	renderScreen()
	await archiveField('Shoe size')
	await waitFor(() => expect(screen.queryByText('Shoe size')).not.toBeInTheDocument())
	await undoArchive('Shoe size')
	await waitFor(() => expect(defineAnswerGate.called).toHaveBeenCalledOnce())
	const label = screen.getByLabelText('Label')
	await userEvent.click(label)
	defineAnswerGate.release()

	await screen.findByText(/^Could not restore the field\./, TOAST)
	await settle()
	expect(label).toHaveFocus()
})

test('a restore that fails after the reader left Fields says so and throws nothing', async () => {
	serveRevivingStore([birthDate, shoeSize])
	const defineAnswerGate = hold('DefineField', refusal('CONFLICT', 'field_name_taken'))

	const { rehost } = renderScreen()
	await archiveGone('Shoe size')
	await undoArchive('Shoe size')
	await waitFor(() => expect(defineAnswerGate.called).toHaveBeenCalledOnce())
	rehost(<p>Contacts</p>)
	defineAnswerGate.release()

	expect(await screen.findByText(/^Could not restore the field\./, TOAST)).toBeInTheDocument()
	await settle()
})

test('a held Enter presses a trash once while a held Enter on an arrow keeps pressing it', async () => {
	serveFieldCatalogue([birthDate, shoeSize])

	renderScreen()
	const trash = await screen.findByRole('button', { name: 'Archive Shoe size' })
	const held = createEvent.keyDown(trash, { key: 'Enter', repeat: true })
	fireEvent(trash, held)
	const first = createEvent.keyDown(trash, { key: 'Enter' })
	fireEvent(trash, first)
	const arrow = screen.getByRole('button', { name: 'Move Birth date down' })
	const moving = createEvent.keyDown(arrow, { key: 'Enter', repeat: true })
	fireEvent(arrow, moving)

	expect(held.defaultPrevented).toBe(true)
	expect(first.defaultPrevented).toBe(false)
	expect(moving.defaultPrevented).toBe(false)
})

test('Undo of an earlier archive leaves the trashes of a later one locked', async () => {
	serveRevivingStore([birthDate, shoeSize, nickname])
	const { graph } = fakeGraphClient([plugin])

	renderScreen(graph)
	await archiveField('Shoe size')
	await waitFor(() => expect(screen.queryByText('Shoe size')).not.toBeInTheDocument())
	vi.mocked(graph.refetch).mockImplementation(() => {})
	await archiveField('Nickname')
	await toastOf(archivedSaid('Nickname'))
	await undoArchive('Shoe size')
	await screen.findByText(restoredSaid('Shoe size'), TOAST)

	expect(screen.getByRole('button', { name: 'Archive Birth date' })).toHaveAttribute('aria-disabled', 'true')
})

/**
 * Archives the named field and waits for its row to leave the list.
 * @param label - The label of the field.
 */
async function archiveGone(label: string) {
	await archiveField(label)
	await waitFor(() => expect(screen.queryByText(label)).not.toBeInTheDocument())
}

/**
 * Returns the Undo buttons of the archive toasts, oldest first.
 * @param count - The number of archive toasts to wait for.
 * @returns The buttons.
 */
async function undoButtons(count: number) {
	await waitFor(() => expect(screen.getAllByText(ARCHIVED)).toHaveLength(count))
	return screen
		.getAllByText(ARCHIVED)
		.map((message) => within(message.closest('.godmin-toast') as HTMLElement).getByRole('button', { name: 'Undo' }))
}

/**
 * Waits for the list to show the given labels in order, with no toast saying the order failed.
 * @param labels - The labels, top row first.
 */
async function expectShownInOrder(labels: string[]) {
	await waitFor(async () => expect(await shownLabels()).toEqual(labels))
	expect(screen.queryByText(/^Could not order the fields\./)).not.toBeInTheDocument()
}

test('Undos pressed in the order of the archives bring each field back between its neighbours', async () => {
	const store = serveRevivingStore([birthDate, shoeSize, nickname, faxNumber])

	renderScreen()
	await archiveGone('Shoe size')
	await archiveGone('Nickname')
	const [first, second] = await undoButtons(2)
	await userEvent.click(first)
	await expectShownInOrder(['Birth date', 'Shoe size', 'Fax number'])
	await userEvent.click(second)

	await expectShownInOrder(['Birth date', 'Shoe size', 'Nickname', 'Fax number'])
	expect(store.ordered).toHaveBeenLastCalledWith({ ids: [birthDate.id, shoeSize.id, nickname.id, faxNumber.id] })
})

test('Undo returns a field above its old followers when the field above it was archived later', async () => {
	serveRevivingStore([birthDate, shoeSize, nickname, faxNumber])

	renderScreen()
	await archiveGone('Shoe size')
	await archiveGone('Birth date')
	const [first, second] = await undoButtons(2)
	await userEvent.click(first)
	await expectShownInOrder(['Shoe size', 'Nickname', 'Fax number'])
	await userEvent.click(second)

	await expectShownInOrder(['Birth date', 'Shoe size', 'Nickname', 'Fax number'])
})

test('Undos pressed together restore one field at a time and order every live field each time', async () => {
	let open = () => {}
	const store = serveRevivingStore(
		[birthDate, shoeSize, nickname, faxNumber],
		new Promise<void>((resolve) => {
			open = resolve
		}),
	)

	renderScreen()
	await archiveGone('Shoe size')
	await archiveGone('Nickname')
	const [first, second] = await undoButtons(2)
	await userEvent.click(first)
	await userEvent.click(second)
	await settle()
	expect(store.defined).toHaveBeenCalledOnce()
	open()

	await expectShownInOrder(['Birth date', 'Shoe size', 'Nickname', 'Fax number'])
	expect(store.defined).toHaveBeenCalledTimes(2)
})

test('an Undo waiting behind another keeps its field out of the order the earlier restore sends', async () => {
	let open = () => {}
	const store = serveRevivingStore(
		[birthDate, shoeSize, nickname],
		new Promise<void>((resolve) => {
			open = resolve
		}),
	)
	const { graph } = fakeGraphClient([plugin])
	vi.mocked(graph.refetch).mockImplementation(() => {})

	renderScreen(graph)
	await archiveField('Shoe size')
	await userEvent.click((await undoButtons(1))[0])
	await archiveField('Nickname')
	await userEvent.click((await undoButtons(1))[0])
	await waitFor(() => expect(store.defined).toHaveBeenCalledOnce())
	open()

	await waitFor(() => expect(store.ordered).toHaveBeenCalledTimes(2))
	expect(store.ordered).toHaveBeenNthCalledWith(1, { ids: [birthDate.id, shoeSize.id] })
	await settle()
	expect(screen.queryByText(/^Could not order the fields\./)).not.toBeInTheDocument()
})

test.each([
	['rejected', 2, () => HttpResponse.json(refusal('CONFLICT', 'field_name_taken'))],
	['lost on the way', 1, () => HttpResponse.error()],
])('a restore %s says so and reads the catalogue %d times in all', async (_, reads, answer) => {
	serveRevivingStore([birthDate, shoeSize])
	server.use(graphql.mutation('DefineField', answer))
	const { graph } = fakeGraphClient([plugin])

	renderScreen(graph)
	await archiveField('Shoe size')
	await waitFor(() => expect(screen.queryByText('Shoe size')).not.toBeInTheDocument())
	await undoArchive('Shoe size')

	expect(await screen.findByText(/^Could not restore the field\./, TOAST)).toBeInTheDocument()
	await settle()
	expect(graph.refetch).toHaveBeenCalledTimes(reads)
	expect(screen.queryByText(restoredSaid('Shoe size'))).not.toBeInTheDocument()
	expect(await shownLabels()).toEqual(['Birth date'])
})

test('a rejected order after a restore says so and shows the field last', async () => {
	speakTemplates()
	serveRevivingStore([birthDate, shoeSize, nickname])
	server.use(graphql.mutation('OrderFields', () => HttpResponse.json(refusal('CONFLICT', 'field_order_incomplete'))))

	renderScreen()
	await archiveField('Shoe size')
	await waitFor(() => expect(screen.queryByText('Shoe size')).not.toBeInTheDocument())
	await undoArchive('Shoe size')

	expect(await screen.findByText(restoredSaid('Shoe size'), TOAST)).toBeInTheDocument()
	expect(await screen.findByText(ORDER_REFUSED, TOAST)).toBeInTheDocument()
	await waitFor(async () => expect(await shownLabels()).toEqual(['Birth date', 'Nickname', 'Shoe size']))
})
