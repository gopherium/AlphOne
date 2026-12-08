// SPDX-License-Identifier: AGPL-3.0-or-later

import { Card, configureErrorText } from '@alphone/frontend-sdk'
import type { DialogAnswer } from '@alphone/frontend-sdk'
import {
	HttpResponse,
	adminSession,
	buttonClasses,
	graphql,
	http,
	paging,
	server,
	textClasses,
} from '@alphone/frontend-sdk/testing'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentType } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'

import {
	ID1,
	ID2,
	ID3,
	capture,
	captureWrite,
	contactID,
	firstButton,
	firstCall,
	firstCallName,
	followUp,
	followUpName,
	history,
	hold,
	jobTitle,
	offerSent,
	offerSentName,
	otherContactID,
	refusal,
	renderHosted,
	renderPanel,
	serveCatalogue,
	serveChangingValues,
	serveValues,
	speakTemplates,
	visits,
} from './harness'
import { entriesOf } from '../entries'
import { useEntryActions } from '../useEntryActions'
import type { Removal } from '../useEntryActions'

/** addAnswer is the body a successful add answers. */
const addAnswer = { data: { addContactFieldEntry: { id: ID3, comment: 'x' } } }

/** removeAnswer is the body a successful removal answers. */
const removeAnswer = { data: { deleteContactFieldEntry: true } }

/** updateAnswer is the body a successful edit answers. */
const updateAnswer = { data: { updateContactFieldEntry: { id: ID2, comment: 'Edited.' } } }

/** TOAST reads a text inside a toast. */
const TOAST = { selector: '.godmin-toast' }

/** NOW is the moment every test starts at. */
const NOW = new Date('2026-09-27T12:00:00Z')

/** today is the local calendar day the add form starts its dates on. */
const today = [
	String(NOW.getFullYear()).padStart(4, '0'),
	String(NOW.getMonth() + 1).padStart(2, '0'),
	String(NOW.getDate()).padStart(2, '0'),
].join('-')

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
	vi.setSystemTime(NOW)
	server.use(http.get('/api/auth/session', () => HttpResponse.json(adminSession)))
	paging([10, 20], 10)
})

afterEach(() => {
	vi.useRealTimers()
	configureErrorText({ templates: () => ({}), fallback: () => '' })
	vi.unstubAllEnvs()
})

/**
 * Returns the add form of the named repeater.
 * @param label - The repeater's label.
 * @returns The form, once it shows.
 */
async function addForm(label = 'History') {
	return within(await screen.findByRole('form', { name: `Add an entry to ${label}` }))
}

/**
 * Returns the add button of the named repeater.
 * @param label - The repeater's label.
 * @returns The button.
 */
function addButton(label = 'History') {
	return screen.getByRole('button', { name: `Add an entry to ${label}` })
}

/**
 * Returns the names of the items the named list shows, in order.
 * @param label - The repeater's label.
 * @returns The item names.
 */
async function itemNames(label = 'History') {
	const list = await screen.findByRole('list', { name: label })
	return within(list)
		.getAllByRole('listitem')
		.map((item) => item.getAttribute('aria-label'))
}

/**
 * Asks to remove the named entry.
 * @param name - The entry's name.
 * @returns The confirm that asks, once it shows.
 */
async function askRemoval(name: string) {
	await userEvent.click(await screen.findByRole('button', { name: `Remove entry: ${name}` }))
	return within(await screen.findByRole('alertdialog', { name: 'Remove this entry?' }))
}

/**
 * Asks to remove the named entry and confirms it.
 * @param name - The entry's name.
 */
async function removeEntry(name: string) {
	await userEvent.click((await askRemoval(name)).getByRole('button', { name: 'Remove' }))
}

/** Waits until no confirm shows. */
async function confirmGone() {
	await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
}

/** Gives every element a layout box until the test ends. */
function layOut() {
	const laidOut = vi
		.spyOn(HTMLElement.prototype, 'getClientRects')
		.mockReturnValue([new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList)
	onTestFinished(() => laidOut.mockRestore())
}

/**
 * Opens the editor of the named entry.
 * @param name - The entry's name.
 * @returns The editor form.
 */
async function editEntry(name: string) {
	await userEvent.click(await screen.findByRole('button', { name: `Edit entry: ${name}` }))
	return within(screen.getByRole('form', { name: `Edit entry: ${name}` }))
}

/**
 * Builds stored history entries holding only a comment.
 * @param count - How many to build.
 * @returns The entries, in the order the graph answers them.
 */
function calls(count: number) {
	return Array.from({ length: count }, (_, at) => ({
		id: `0199a3c4-0000-7000-8000-${String(at + 100).padStart(12, '0')}`,
		comment: `Call ${at + 1}.`,
	}))
}

/**
 * Returns the names the rows of the first built entries are announced by.
 * @param count - How many entries.
 * @returns The names, in order.
 */
function callNames(count: number) {
	return calls(count).map((entry) => entry.comment)
}

/**
 * Returns the Load more entries button.
 * @returns The button, null when none shows.
 */
function moreButton() {
	return screen.queryByRole('button', { name: 'Load more entries' })
}

/** Presses Load more entries once it shows. */
async function loadMore() {
	await userEvent.click(await screen.findByRole('button', { name: 'Load more entries' }))
}

test('lists entries in the order the graph answers them', async () => {
	serveCatalogue([history])
	serveValues({ history: [offerSent, firstCall] })

	renderPanel()

	expect(await itemNames()).toEqual([offerSentName, firstCallName])
})

test('shows the first date as a muted time above the text', async () => {
	serveCatalogue([history])
	serveValues({ history: [offerSent] })

	renderPanel()

	const item = await screen.findByRole('listitem', { name: offerSentName })
	const time = item.querySelector('time')
	expect(time).toHaveAttribute('datetime', '2026-09-10')
	expect(time).toHaveTextContent('10/09/2026')
	expect(item.querySelector('p.godmin-log-list__body')?.textContent).toBe(offerSent.comment)
})

test('keeps the line breaks of its text', async () => {
	serveCatalogue([history])
	serveValues({ history: [followUp] })

	renderPanel()

	const item = await screen.findByRole('listitem', { name: followUpName })
	expect(item.querySelector('p.godmin-log-list__body')?.textContent).toBe(followUp.comment)
})

test('shows other cells as label and value lines in sub field order', async () => {
	serveCatalogue([visits])
	serveValues({
		visits: [
			{
				id: ID1,
				date: '2026-09-10',
				note: 'Paid in cash.',
				minutes: 1234.5,
				paid: true,
				channel: 'Phone',
				followUpOn: '2026-10-01',
			},
		],
	})

	renderPanel()

	const item = await screen.findByRole('listitem', { name: '10/09/2026, Paid in cash.' })
	expect([...item.querySelectorAll('p')].map((line) => line.textContent)).toEqual([
		'Paid in cash.',
		'Minutes: 1.234,5',
		'Paid: Yes',
		'Channel: Phone',
		'Follow up on: 01/10/2026',
	])
})

test('a false yes or no cell shows No', async () => {
	serveCatalogue([visits])
	serveValues({ visits: [{ id: ID1, paid: false }] })

	renderPanel()

	expect(await screen.findByText('Paid: No')).toBeInTheDocument()
})

test('leaves out cells that hold no value', async () => {
	serveCatalogue([history])
	serveValues({ history: [{ id: ID1, comment: 'Left a message.' }] })

	renderPanel()

	const item = await screen.findByRole('listitem', { name: 'Left a message.' })
	expect(item.querySelector('time')).toBeNull()
	expect(within(item).queryByText(/Date:/)).not.toBeInTheDocument()
})

test('a sub field named after a built-in member shows nothing inherited', async () => {
	serveCatalogue([
		{
			...history,
			subFields: [{ __typename: 'FieldSubField', name: 'constructor', label: 'Builder', kind: 'TEXT' }],
		},
	])
	serveValues({ history: [{ id: ID1 }] })

	renderPanel()

	const item = await screen.findByRole('listitem', { name: 'Blank entry' })
	expect(item).not.toHaveTextContent('function')
	expect((await addForm()).getByLabelText('Builder')).toHaveValue('')
})

test('names each row by its day and its first line, its first line or its first detail', async () => {
	serveCatalogue([history, visits])
	serveValues({
		history: [offerSent, { id: ID3, comment: 'Left a message.\nNo answer.' }],
		visits: [{ id: ID1, minutes: 45 }],
	})

	renderPanel()

	expect(await itemNames()).toEqual([offerSentName, 'Left a message.'])
	expect(await itemNames('Visits')).toEqual(['Minutes: 45'])
	expect(screen.getByRole('button', { name: `Remove entry: ${offerSentName}` })).toBeInTheDocument()
})

test('shows the entry actions as icons that keep their spoken names', async () => {
	serveCatalogue([history])
	serveValues({ history: [firstCall] })

	renderPanel()

	for (const action of ['Edit entry', 'Remove entry']) {
		const button = await screen.findByRole('button', { name: `${action}: ${firstCallName}` })
		expect(button.textContent).toBe('')
		expect(button.querySelector('svg')).not.toBeNull()
	}
})

test('sets the Fields heading and a repeater heading a size above the field labels', async () => {
	serveCatalogue([history])
	serveValues({ history: [firstCall] })

	renderPanel()

	const repeater = await screen.findByRole('heading', { level: 3, name: 'History' })
	const fields = screen.getByRole('heading', { level: 2, name: 'Fields' })
	expect([...fields.classList]).toEqual(expect.arrayContaining(textClasses('heading-lg')))
	expect([...repeater.classList]).toEqual(expect.arrayContaining(textClasses('heading-md')))
})

/**
 * Returns the classes the given part of a card renders with.
 * @param Part - The card part to sample.
 * @returns The class names, in order.
 */
function cardClasses(Part: ComponentType) {
	const { container, unmount } = render(<Part />)
	const classes = [...(container.firstElementChild as Element).classList]
	unmount()
	return classes
}

test('frames a repeater in a card, its name in the header and its add form and entries in the content', async () => {
	serveCatalogue([history, jobTitle])
	serveValues({ history: [firstCall], jobTitle: null })

	renderPanel()

	const card = await screen.findByRole('group', { name: 'History' })
	const [header, content] = [...card.children]
	expect([...card.classList]).toEqual(expect.arrayContaining(cardClasses(Card.Root)))
	expect([...header.classList]).toEqual(expect.arrayContaining(cardClasses(Card.Header)))
	expect([...content.classList]).toEqual(expect.arrayContaining(cardClasses(Card.Content)))
	expect(header).toContainElement(within(card).getByRole('heading', { level: 3, name: 'History' }))
	expect(content).toContainElement(screen.getByRole('form', { name: 'Add an entry to History' }))
	expect(content).toContainElement(await screen.findByRole('listitem', { name: firstCallName }))
	expect(card).not.toContainElement(screen.getByLabelText('Job title'))
})

test('tells apart two entries of one day by their first line', async () => {
	serveCatalogue([history])
	serveValues({
		history: [
			{ id: ID2, date: '2026-09-27', comment: 'Called back.\nLeft a message.' },
			{ id: ID1, date: '2026-09-27', comment: 'Sent the offer.' },
		],
	})

	renderPanel()

	expect(await itemNames()).toEqual(['27/09/2026, Called back.', '27/09/2026, Sent the offer.'])
	expect(screen.getByRole('button', { name: 'Remove entry: 27/09/2026, Called back.' })).toBeInTheDocument()
	expect(screen.getByRole('button', { name: 'Remove entry: 27/09/2026, Sent the offer.' })).toBeInTheDocument()
})

test('names an entry holding a day and only details by the day and its first detail', async () => {
	serveCatalogue([visits])
	serveValues({ visits: [{ id: ID1, date: '2026-09-10', minutes: 45, paid: true }] })

	renderPanel()

	expect(await itemNames('Visits')).toEqual(['10/09/2026, Minutes: 45'])
})

test('names an entry holding only a day by that day', async () => {
	serveCatalogue([history])
	serveValues({ history: [{ id: ID1, date: '2026-09-10' }] })

	renderPanel()

	expect(await itemNames()).toEqual(['10/09/2026'])
})

test('shows the day an entry names to a reader west of UTC', async () => {
	vi.stubEnv('TZ', 'America/Los_Angeles')
	serveCatalogue([history])
	serveValues({ history: [offerSent] })

	renderPanel()

	const item = await screen.findByRole('listitem', { name: offerSentName })
	expect(item.querySelector('time')).toHaveTextContent('10/09/2026')
})

test('no entries invites the first one', async () => {
	serveCatalogue([history])
	serveValues({ history: null })

	renderPanel()

	expect(await screen.findByText('No entries yet.')).toHaveAttribute('role', 'status')
	expect(addButton()).toBeInTheDocument()
})

test('a contact the graph no longer finds shows no entries', async () => {
	serveCatalogue([history])
	server.use(graphql.query('ContactFieldValues', () => HttpResponse.json({ data: { contact: null } })))

	renderPanel()

	expect(await screen.findByText('No entries yet.')).toBeInTheDocument()
})

test('the add form starts its dates on today', async () => {
	serveCatalogue([history])
	serveValues({ history: null })

	renderPanel()

	const form = await addForm()
	expect(form.getByLabelText('Date')).toHaveValue(today)
	expect(form.getByLabelText('Comment')).toHaveValue('')
})

test('Add stays off on an untouched form holding only the dates it starts with', async () => {
	serveCatalogue([history])
	serveValues({ history: null })

	renderPanel()
	await addForm()

	expect(addButton()).toHaveAttribute('aria-disabled', 'true')
})

test('Add stays off while the typed cells hold only white space', async () => {
	serveCatalogue([history])
	serveValues({ history: null })

	renderPanel()
	const commentCell = (await addForm()).getByLabelText('Comment')
	await userEvent.type(commentCell, '   ')
	expect(addButton()).toHaveAttribute('aria-disabled', 'true')
	await userEvent.type(commentCell, 'x')

	expect(addButton()).not.toHaveAttribute('aria-disabled', 'true')
})

test('a picked date alone turns Add on', async () => {
	serveCatalogue([history])
	serveValues({ history: null })

	renderPanel()
	const date = (await addForm()).getByLabelText('Date')
	await userEvent.clear(date)
	await userEvent.type(date, '2026-09-20')

	expect(addButton()).not.toHaveAttribute('aria-disabled', 'true')
})

test('adding sends only that entry, never the field values', async () => {
	serveCatalogue([history])
	serveValues({ history: null })
	const addCalls = capture('AddContactFieldEntry', addAnswer)
	const writeCalls = captureWrite()

	renderPanel()
	await userEvent.type((await addForm()).getByLabelText('Comment'), 'Called back.{Enter}Agreed on a date.')
	await userEvent.click(addButton())

	await waitFor(() =>
		expect(addCalls).toHaveBeenCalledWith({
			contactId: contactID,
			field: 'history',
			entry: { date: today, comment: 'Called back.\nAgreed on a date.' },
		}),
	)
	expect(writeCalls).not.toHaveBeenCalled()
})

test('a field value typed and not saved stays on screen after an entry is added', async () => {
	serveCatalogue([jobTitle, history])
	const store = serveChangingValues({ jobTitle: null, history: null })
	capture('AddContactFieldEntry', addAnswer)
	const writeCalls = captureWrite()

	renderPanel()
	await userEvent.type(await screen.findByLabelText('Job title'), 'Rear Admiral')
	store({ jobTitle: null, history: [firstCall] })
	await userEvent.type((await addForm()).getByLabelText('Comment'), 'Called back.')
	await userEvent.click(addButton())

	expect(await screen.findByText(firstCall.comment)).toBeInTheDocument()
	expect(screen.getByLabelText('Job title')).toHaveValue('Rear Admiral')
	expect(screen.getByRole('button', { name: 'Save fields' })).not.toHaveAttribute('aria-disabled', 'true')
	expect(writeCalls).not.toHaveBeenCalled()
})

test('a picked date is sent in place of today', async () => {
	serveCatalogue([history])
	serveValues({ history: null })
	const addCalls = capture('AddContactFieldEntry', addAnswer)

	renderPanel()
	const form = await addForm()
	await userEvent.clear(form.getByLabelText('Date'))
	await userEvent.type(form.getByLabelText('Date'), '2026-09-20')
	await userEvent.type(form.getByLabelText('Comment'), 'x')
	await userEvent.click(addButton())

	await waitFor(() => expect(addCalls).toHaveBeenCalledOnce())
	expect(addCalls.mock.calls[0][0].entry.date).toBe('2026-09-20')
})

test('a cleared date is sent as null', async () => {
	serveCatalogue([history])
	serveValues({ history: null })
	const addCalls = capture('AddContactFieldEntry', addAnswer)

	renderPanel()
	const form = await addForm()
	await userEvent.clear(form.getByLabelText('Date'))
	await userEvent.type(form.getByLabelText('Comment'), 'Left a message.')
	await userEvent.click(addButton())

	await waitFor(() => expect(addCalls).toHaveBeenCalledOnce())
	expect(addCalls.mock.calls[0][0].entry).toEqual({ date: null, comment: 'Left a message.' })
})

test('a cell holding only white space is sent as null', async () => {
	serveCatalogue([history])
	serveValues({ history: null })
	const addCalls = capture('AddContactFieldEntry', addAnswer)

	renderPanel()
	const form = await addForm()
	await userEvent.clear(form.getByLabelText('Date'))
	await userEvent.type(form.getByLabelText('Date'), '2026-09-20')
	await userEvent.type(form.getByLabelText('Comment'), '  ')
	await userEvent.click(addButton())

	await waitFor(() => expect(addCalls).toHaveBeenCalledOnce())
	expect(addCalls.mock.calls[0][0].entry).toEqual({ date: '2026-09-20', comment: null })
})

test('a number cell is sent as a number', async () => {
	serveCatalogue([visits])
	serveValues({ visits: null })
	const addCalls = capture('AddContactFieldEntry', addAnswer)

	renderPanel()
	await userEvent.type((await addForm('Visits')).getByLabelText('Minutes'), '45')
	await userEvent.click(addButton('Visits'))

	await waitFor(() => expect(addCalls).toHaveBeenCalledOnce())
	expect(addCalls.mock.calls[0][0].entry).toEqual(expect.objectContaining({ minutes: 45, paid: null }))
})

test('a yes or no cell is sent as a boolean', async () => {
	serveCatalogue([visits])
	serveValues({ visits: null })
	const addCalls = capture('AddContactFieldEntry', addAnswer)

	renderPanel()
	await userEvent.click((await addForm('Visits')).getByRole('checkbox', { name: 'Paid' }))
	await userEvent.click(addButton('Visits'))

	await waitFor(() => expect(addCalls).toHaveBeenCalledOnce())
	expect(addCalls.mock.calls[0][0].entry).toEqual(expect.objectContaining({ paid: true }))
})

test('Add shows it is busy while the add runs', async () => {
	serveCatalogue([history])
	serveValues({ history: null })
	const addAnswerGate = hold('AddContactFieldEntry', addAnswer)

	renderPanel()
	await userEvent.type((await addForm()).getByLabelText('Comment'), 'x')
	await userEvent.click(addButton())
	await waitFor(() => expect(addAnswerGate.called).toHaveBeenCalledOnce())

	expect(addButton()).toHaveAttribute('aria-disabled', 'true')
	expect(addButton().className).toMatch(/is-loading/)
	addAnswerGate.release()
	await waitFor(() => expect(addButton().className).not.toMatch(/is-loading/))
})

test('the add form keeps its cells editable while the add runs', async () => {
	serveCatalogue([visits])
	serveValues({ visits: null })
	const addAnswerGate = hold('AddContactFieldEntry', addAnswer)

	renderPanel()
	const form = await addForm('Visits')
	await userEvent.type(form.getByLabelText('Note'), 'Paid in cash.')
	await userEvent.click(addButton('Visits'))
	await waitFor(() => expect(addAnswerGate.called).toHaveBeenCalledOnce())

	expect(form.getByLabelText('Date')).toBeEnabled()
	expect(form.getByLabelText('Note')).toBeEnabled()
	expect(form.getByLabelText('Minutes')).toBeEnabled()
	expect(form.getByRole('checkbox', { name: 'Paid' })).not.toHaveAttribute('aria-disabled', 'true')
	expect(addButton('Visits')).toHaveAttribute('aria-disabled', 'true')
	addAnswerGate.release()
	await waitFor(() => expect(form.getByLabelText('Note')).toHaveValue(''))
})

test('a cell typed in while the add runs keeps its text once the entry is added', async () => {
	serveCatalogue([history])
	serveValues({ history: null })
	const addAnswerGate = hold('AddContactFieldEntry', addAnswer)

	renderPanel()
	const commentCell = (await addForm()).getByLabelText('Comment')
	await userEvent.type(commentCell, 'Called back.')
	await userEvent.click(addButton())
	await waitFor(() => expect(addAnswerGate.called).toHaveBeenCalledOnce())
	await userEvent.type(commentCell, ' Agreed on a date.')
	addAnswerGate.release()

	expect(await screen.findByText('Entry added.')).toBeInTheDocument()
	expect(commentCell).toHaveValue('Called back. Agreed on a date.')
	expect(addAnswerGate.called).toHaveBeenCalledWith(
		expect.objectContaining({ entry: { date: today, comment: 'Called back.' } }),
	)
})

test('a cell that still holds what was sent is emptied beside a cell typed in while the add ran', async () => {
	serveCatalogue([visits])
	serveValues({ visits: null })
	const addAnswerGate = hold('AddContactFieldEntry', addAnswer)

	renderPanel()
	const form = await addForm('Visits')
	await userEvent.type(form.getByLabelText('Note'), 'Paid in cash.')
	await userEvent.click(addButton('Visits'))
	await waitFor(() => expect(addAnswerGate.called).toHaveBeenCalledOnce())
	await userEvent.type(form.getByLabelText('Minutes'), '45')
	addAnswerGate.release()

	await waitFor(() => expect(form.getByLabelText('Note')).toHaveValue(''))
	expect(form.getByLabelText('Minutes')).toHaveValue(45)
	expect(form.getByLabelText('Date')).toHaveValue(today)
})

test('Add stays on after an add when a cell typed in while it ran holds text', async () => {
	serveCatalogue([history])
	serveValues({ history: null })
	const addAnswerGate = hold('AddContactFieldEntry', addAnswer)

	renderPanel()
	const commentCell = (await addForm()).getByLabelText('Comment')
	await userEvent.type(commentCell, 'Called back.')
	await userEvent.click(addButton())
	await waitFor(() => expect(addAnswerGate.called).toHaveBeenCalledOnce())
	await userEvent.type(commentCell, ' Agreed on a date.')
	addAnswerGate.release()

	await waitFor(() => expect(addButton().className).not.toMatch(/is-loading/))
	expect(addButton()).not.toHaveAttribute('aria-disabled', 'true')
})

test('an add answered while the reader types in a cell leaves the focus in that cell', async () => {
	serveCatalogue([visits])
	serveValues({ visits: null })
	const addAnswerGate = hold('AddContactFieldEntry', addAnswer)

	renderPanel()
	const noteCell = (await addForm('Visits')).getByLabelText('Note')
	await userEvent.type(noteCell, 'Paid in cash.{Enter}')
	await waitFor(() => expect(addAnswerGate.called).toHaveBeenCalledOnce())
	await userEvent.type(noteCell, ' Card next time.')
	addAnswerGate.release()

	expect(await screen.findByText('Entry added.')).toBeInTheDocument()
	await act(async () => {})
	expect(noteCell).toHaveFocus()
	expect(noteCell).toHaveValue('Paid in cash. Card next time.')
})

test('Enter in a cell while the add runs sends one add', async () => {
	serveCatalogue([visits])
	serveValues({ visits: null })
	const addAnswerGate = hold('AddContactFieldEntry', addAnswer)

	renderPanel()
	const noteCell = (await addForm('Visits')).getByLabelText('Note')
	await userEvent.type(noteCell, 'Paid in cash.')
	await userEvent.click(addButton('Visits'))
	await waitFor(() => expect(addAnswerGate.called).toHaveBeenCalledOnce())
	await userEvent.type(noteCell, '{Enter}')
	addAnswerGate.release()

	expect(await screen.findByText('Entry added.')).toBeInTheDocument()
	await act(async () => {})
	expect(addAnswerGate.called).toHaveBeenCalledOnce()
})

test('an added entry resets the form to today and shows on top', async () => {
	serveCatalogue([history])
	const change = serveChangingValues({ history: [firstCall] })
	capture('AddContactFieldEntry', addAnswer)

	const { graph } = renderPanel()
	await screen.findByRole('listitem', { name: firstCallName })
	change({ history: [followUp, firstCall] })
	const form = await addForm()
	await userEvent.clear(form.getByLabelText('Date'))
	await userEvent.type(form.getByLabelText('Date'), '2026-09-18')
	await userEvent.type(form.getByLabelText('Comment'), 'Follow-up call.')
	await userEvent.click(addButton())

	await waitFor(async () => expect((await itemNames())[0]).toBe(followUpName))
	expect(graph.refetch).toHaveBeenCalledWith(['ContactFieldValues'])
	expect(form.getByLabelText('Date')).toHaveValue(today)
	expect(form.getByLabelText('Comment')).toHaveValue('')
	expect(screen.getByText('Entry added.')).toBeInTheDocument()
})

test('an add returns focus to the first cell', async () => {
	serveCatalogue([history])
	serveValues({ history: null })
	capture('AddContactFieldEntry', addAnswer)

	renderPanel()
	const form = await addForm()
	await userEvent.type(form.getByLabelText('Comment'), 'x')
	await userEvent.click(addButton())

	await waitFor(() => expect(form.getByLabelText('Date')).toHaveFocus())
	expect(screen.getByText('Entry added.')).toBeInTheDocument()
})

test('an add answered while a removal is asked leaves focus on Cancel', async () => {
	layOut()
	serveCatalogue([history])
	serveValues({ history: [firstCall] })
	const addAnswerGate = hold('AddContactFieldEntry', addAnswer)

	renderPanel()
	const commentCell = (await addForm()).getByLabelText('Comment')
	await userEvent.type(commentCell, 'x')
	await userEvent.click(addButton())
	await waitFor(() => expect(addAnswerGate.called).toHaveBeenCalledOnce())
	const cancelButton = (await askRemoval(firstCallName)).getByRole('button', { name: 'Cancel' })
	await waitFor(() => expect(cancelButton).toHaveFocus())
	addAnswerGate.release()

	await waitFor(() => expect(commentCell).toHaveValue(''))
	expect(cancelButton).toHaveFocus()
})

test('an add pressed without focus and answered while a removal is asked leaves focus on Cancel', async () => {
	layOut()
	serveCatalogue([history])
	serveValues({ history: [firstCall] })
	const addAnswerGate = hold('AddContactFieldEntry', addAnswer)

	renderPanel()
	const commentCell = (await addForm()).getByLabelText('Comment')
	await userEvent.type(commentCell, 'x')
	act(() => commentCell.blur())
	act(() => addButton().click())
	await waitFor(() => expect(addAnswerGate.called).toHaveBeenCalledOnce())
	const cancelButton = (await askRemoval(firstCallName)).getByRole('button', { name: 'Cancel' })
	await waitFor(() => expect(cancelButton).toHaveFocus())
	addAnswerGate.release()

	await waitFor(() => expect(commentCell).toHaveValue(''))
	expect(cancelButton).toHaveFocus()
})

test('a refused add shows the reason in a toast and keeps the draft with Add on', async () => {
	speakTemplates()
	serveCatalogue([history])
	serveValues({ history: null })
	capture('AddContactFieldEntry', refusal('VALIDATION', 'field_entry_empty'))

	const { graph } = renderPanel()
	const form = await addForm()
	await userEvent.type(form.getByLabelText('Comment'), 'x')
	await userEvent.click(addButton())

	expect(
		await screen.findByText('Could not add the entry. Fill in at least one part of the entry.', TOAST),
	).toBeInTheDocument()
	expect(screen.queryByRole('alert')).not.toBeInTheDocument()
	expect(form.getByLabelText('Comment')).toHaveValue('x')
	await waitFor(() => expect(addButton()).not.toHaveAttribute('aria-disabled', 'true'))
	expect(graph.refetch).not.toHaveBeenCalled()
})

test('a full list names its most entries and reads the list again', async () => {
	speakTemplates()
	serveCatalogue([history])
	serveValues({ history: null })
	capture('AddContactFieldEntry', refusal('CONFLICT', 'field_entries_full', { max: 1500 }))

	const { graph } = renderPanel()
	await userEvent.type((await addForm()).getByLabelText('Comment'), 'x')
	await userEvent.click(addButton())

	expect(
		await screen.findByText('Could not add the entry. This list is full. It holds 1.500 entries at most.', TOAST),
	).toBeInTheDocument()
	expect(graph.refetch).toHaveBeenCalledWith(['ContactFieldValues'])
})

test('an add to a contact that is gone says so', async () => {
	speakTemplates()
	serveCatalogue([history])
	serveValues({ history: null })
	capture('AddContactFieldEntry', refusal('NOT_FOUND', 'contact_not_found'))

	renderPanel()
	await userEvent.type((await addForm()).getByLabelText('Comment'), 'x')
	await userEvent.click(addButton())

	expect(await screen.findByText('Could not add the entry. That contact no longer exists.', TOAST)).toBeInTheDocument()
})

test('an add to a repeater archived elsewhere reads the catalogue again', async () => {
	speakTemplates()
	serveCatalogue([history, jobTitle])
	serveValues({ history: null, jobTitle: null })
	capture('AddContactFieldEntry', refusal('VALIDATION', 'field_unknown'))

	const { graph } = renderPanel()
	const form = await addForm()
	serveCatalogue([jobTitle])
	await userEvent.type(form.getByLabelText('Comment'), 'x')
	await userEvent.click(addButton())

	await waitFor(() => expect(screen.queryByRole('group', { name: 'History' })).not.toBeInTheDocument())
	expect(graph.refetch).toHaveBeenCalledWith(['Fields'])
	expect(await screen.findByText('That field is not one this contact holds.', TOAST)).toBeInTheDocument()
	expect(screen.queryByRole('alert')).not.toBeInTheDocument()
	expect(screen.getByRole('heading', { name: 'Fields' })).toHaveFocus()
})

test('an add refused as a repeater gone shows one toast, the words of the server alone', async () => {
	speakTemplates()
	serveCatalogue([history, jobTitle])
	serveValues({ history: null, jobTitle: null })
	capture('AddContactFieldEntry', refusal('VALIDATION', 'field_unknown'))

	renderPanel()
	await userEvent.type((await addForm()).getByLabelText('Comment'), 'x')
	await userEvent.click(addButton())

	await waitFor(() => expect(screen.getByRole('heading', { name: 'Fields' })).toHaveFocus())
	expect(screen.getAllByText(/./, TOAST).map((toast) => toast.textContent)).toEqual([
		'That field is not one this contact holds.',
	])
})

test('an add that fails otherwise says only that it failed', async () => {
	serveCatalogue([history])
	serveValues({ history: null })
	capture('AddContactFieldEntry', { errors: [{ message: 'boom' }] })

	renderPanel()
	await userEvent.type((await addForm()).getByLabelText('Comment'), 'x')
	await userEvent.click(addButton())

	expect(await screen.findByText('Could not add the entry.', TOAST)).toBeInTheDocument()
	expect(screen.queryByText('Entry added.')).not.toBeInTheDocument()
})

test('Enter in the add form adds the entry and never sends the field values', async () => {
	serveCatalogue([history, jobTitle])
	serveValues({ history: null, jobTitle: null })
	const addCalls = capture('AddContactFieldEntry', addAnswer)
	const writeCalls = captureWrite()

	renderPanel()
	const form = await addForm()
	await userEvent.type(form.getByLabelText('Comment'), 'x')
	await userEvent.type(form.getByLabelText('Date'), '{Enter}')

	await waitFor(() => expect(addCalls).toHaveBeenCalledOnce())
	expect(writeCalls).not.toHaveBeenCalled()
})

test('Enter in an untouched add form sends nothing', async () => {
	serveCatalogue([history])
	serveValues({ history: null })
	const addCalls = capture('AddContactFieldEntry', addAnswer)

	renderPanel()
	await userEvent.type((await addForm()).getByLabelText('Date'), '{Enter}')

	await act(async () => {})
	expect(addCalls).not.toHaveBeenCalled()
})

test('Remove asks first in a red confirm and puts focus on Cancel', async () => {
	layOut()
	serveCatalogue([history])
	serveValues({ history: [offerSent, firstCall] })
	const removeCalls = capture('DeleteContactFieldEntry', removeAnswer)

	renderPanel()
	await userEvent.click(await screen.findByRole('button', { name: `Remove entry: ${firstCallName}` }))

	const confirm = within(
		await screen.findByRole('alertdialog', {
			name: 'Remove this entry?',
			description: 'This action cannot be undone.',
		}),
	)
	expect(confirm.getByRole('button', { name: 'Remove' }).className).toMatch(/irreversible/)
	const cancelButton = confirm.getByRole('button', { name: 'Cancel' })
	expect([...cancelButton.classList]).toEqual(buttonClasses('minimal', undefined, 'neutral'))
	await waitFor(() => expect(cancelButton).toHaveFocus())
	expect(removeCalls).not.toHaveBeenCalled()
})

test('Cancel keeps the entry, sends nothing and puts focus back on Remove entry', async () => {
	layOut()
	serveCatalogue([history])
	serveValues({ history: [firstCall] })
	const removeCalls = capture('DeleteContactFieldEntry', removeAnswer)

	renderPanel()
	const confirm = await askRemoval(firstCallName)
	await userEvent.click(confirm.getByRole('button', { name: 'Cancel' }))

	await confirmGone()
	expect(screen.getByRole('listitem', { name: firstCallName })).toBeInTheDocument()
	await waitFor(() => expect(screen.getByRole('button', { name: `Remove entry: ${firstCallName}` })).toHaveFocus())
	expect(removeCalls).not.toHaveBeenCalled()
})

test('Remove closes an editor open on another row', async () => {
	serveCatalogue([history])
	serveValues({ history: [offerSent, firstCall] })

	renderPanel()
	await editEntry(offerSentName)
	await askRemoval(firstCallName)

	expect(screen.queryByRole('form', { name: /^Edit entry/, hidden: true })).not.toBeInTheDocument()
})

test('confirming a removal sends the entry id, reads the list again and closes once it ends', async () => {
	serveCatalogue([history])
	serveValues({ history: [firstCall] })
	const removeCalls = capture('DeleteContactFieldEntry', removeAnswer)

	const { graph } = renderPanel()
	await removeEntry(firstCallName)

	await waitFor(() =>
		expect(removeCalls).toHaveBeenCalledWith({ contactId: contactID, field: 'history', entryId: ID1 }),
	)
	await waitFor(() => expect(graph.refetch).toHaveBeenCalledWith(['ContactFieldValues']))
	expect(await screen.findByText('Entry removed.', TOAST)).toBeInTheDocument()
	await confirmGone()
})

test('a removal in flight holds its confirm busy past Escape and locks every row', async () => {
	serveCatalogue([history])
	serveValues({ history: [offerSent, firstCall] })
	const removeAnswerGate = hold('DeleteContactFieldEntry', removeAnswer)

	renderPanel()
	await removeEntry(firstCallName)
	await waitFor(() => expect(removeAnswerGate.called).toHaveBeenCalledOnce())
	await userEvent.keyboard('{Escape}')

	const confirm = within(screen.getByRole('alertdialog', { name: 'Remove this entry?' }))
	expect(confirm.getByRole('button', { name: 'Remove' })).toHaveAttribute('aria-disabled', 'true')
	expect(confirm.getByRole('button', { name: 'Remove' }).className).toMatch(/is-loading/)
	expect(confirm.getByRole('button', { name: 'Cancel' })).toHaveAttribute('aria-disabled', 'true')
	expect(screen.getByRole('button', { name: `Remove entry: ${offerSentName}`, hidden: true })).toHaveAttribute(
		'aria-disabled',
		'true',
	)
	removeAnswerGate.release()
	await confirmGone()
})

test('a removed entry stays disabled until the graph stops answering it', async () => {
	serveCatalogue([history])
	const change = serveChangingValues({ history: [offerSent, firstCall] })
	capture('DeleteContactFieldEntry', removeAnswer)

	const { graph } = renderPanel()
	await removeEntry(firstCallName)
	await waitFor(() => expect(graph.refetch).toHaveBeenCalled())
	await confirmGone()

	const removeEntryButton = screen.getByRole('button', { name: `Remove entry: ${firstCallName}` })
	expect(removeEntryButton).toHaveAttribute('aria-disabled', 'true')
	change({ history: [offerSent] })
	act(() => graph.refetch(['ContactFieldValues']))
	await waitFor(() => expect(screen.queryByRole('listitem', { name: firstCallName })).not.toBeInTheDocument())
})

test('a removal moves focus to the next entry', async () => {
	serveCatalogue([history])
	serveValues({ history: [offerSent, firstCall] })
	capture('DeleteContactFieldEntry', removeAnswer)

	renderPanel()
	await removeEntry(offerSentName)

	await waitFor(() => expect(firstButton(screen.getByRole('listitem', { name: firstCallName }))).toHaveFocus())
	expect(screen.getByText('Entry removed.')).toBeInTheDocument()
})

test('a removal moves focus to the next entry though the reader tabbed to Cancel while it ran', async () => {
	layOut()
	serveCatalogue([history])
	serveValues({ history: [offerSent, firstCall] })
	const removeAnswerGate = hold('DeleteContactFieldEntry', removeAnswer)

	renderPanel()
	const confirm = await askRemoval(offerSentName)
	await userEvent.click(confirm.getByRole('button', { name: 'Remove' }))
	await waitFor(() => expect(removeAnswerGate.called).toHaveBeenCalledOnce())
	await userEvent.tab({ shift: true })
	expect(confirm.getByRole('button', { name: 'Cancel' })).toHaveFocus()
	removeAnswerGate.release()

	await confirmGone()
	await waitFor(() => expect(firstButton(screen.getByRole('listitem', { name: firstCallName }))).toHaveFocus())
})

test('a removal moves focus to the next entry though a click on Remove left the focus on the page', async () => {
	serveCatalogue([history])
	serveValues({ history: [offerSent, firstCall] })
	capture('DeleteContactFieldEntry', removeAnswer)

	renderPanel()
	const confirm = await askRemoval(offerSentName)
	act(() => (document.activeElement as HTMLElement).blur())
	expect(document.activeElement).toBe(document.body)
	act(() => confirm.getByRole('button', { name: 'Remove' }).click())

	await confirmGone()
	await waitFor(() => expect(firstButton(screen.getByRole('listitem', { name: firstCallName }))).toHaveFocus())
})

test('removing the oldest entry moves focus to the one above it', async () => {
	serveCatalogue([history])
	serveValues({ history: [offerSent, firstCall] })
	capture('DeleteContactFieldEntry', removeAnswer)

	renderPanel()
	await removeEntry(firstCallName)

	await waitFor(() => expect(firstButton(screen.getByRole('listitem', { name: offerSentName }))).toHaveFocus())
})

test('a removal passes over an entry that is still leaving', async () => {
	serveCatalogue([history])
	serveValues({ history: [offerSent, firstCall] })
	capture('DeleteContactFieldEntry', removeAnswer)

	renderPanel()
	await removeEntry(firstCallName)
	await waitFor(() => expect(firstButton(screen.getByRole('listitem', { name: offerSentName }))).toHaveFocus())
	await removeEntry(offerSentName)

	await waitFor(async () => expect((await addForm()).getByLabelText('Date')).toHaveFocus())
})

test('a removal answered after the focus left its confirm leaves the focus where it went', async () => {
	serveCatalogue([history])
	serveValues({ history: [offerSent, firstCall] })
	const removeAnswerGate = hold('DeleteContactFieldEntry', removeAnswer)

	renderPanel()
	const commentCell = (await addForm()).getByLabelText('Comment')
	await removeEntry(firstCallName)
	await waitFor(() => expect(removeAnswerGate.called).toHaveBeenCalledOnce())
	act(() => commentCell.focus())
	removeAnswerGate.release()

	await confirmGone()
	expect(screen.getByRole('button', { name: `Remove entry: ${firstCallName}` })).toBeInTheDocument()
	expect(commentCell).toHaveFocus()
})

test('removing the last entry moves focus to the add form', async () => {
	serveCatalogue([history])
	const change = serveChangingValues({ history: [firstCall] })
	capture('DeleteContactFieldEntry', removeAnswer)

	renderPanel()
	await screen.findByRole('listitem', { name: firstCallName })
	change({ history: null })
	await removeEntry(firstCallName)

	expect(await screen.findByText('No entries yet.')).toBeInTheDocument()
	await waitFor(async () => expect((await addForm()).getByLabelText('Date')).toHaveFocus())
})

test('a removal answered as not found says so in a toast, closes its confirm and reads the list again', async () => {
	speakTemplates()
	serveCatalogue([history])
	serveValues({ history: [firstCall] })
	capture('DeleteContactFieldEntry', refusal('NOT_FOUND', 'field_entry_not_found'))

	const { graph } = renderPanel()
	await removeEntry(firstCallName)

	expect(await screen.findByText('Could not remove the entry. That entry no longer exists.', TOAST)).toBeInTheDocument()
	await confirmGone()
	expect(graph.refetch).toHaveBeenCalledWith(['ContactFieldValues'])
	expect(screen.getByRole('button', { name: `Remove entry: ${firstCallName}` })).toHaveAttribute(
		'aria-disabled',
		'true',
	)
})

test('a rejected removal says why inside its confirm with no toast and keeps the entry usable', async () => {
	layOut()
	serveCatalogue([history])
	serveValues({ history: [firstCall] })
	capture('DeleteContactFieldEntry', { errors: [{ message: 'boom' }] })

	renderPanel()
	const confirm = await askRemoval(firstCallName)
	await userEvent.click(confirm.getByRole('button', { name: 'Remove' }))

	expect(await confirm.findByText('Could not remove the entry.')).toBeInTheDocument()
	await waitFor(() => expect(confirm.getByRole('button', { name: 'Remove' }).className).not.toMatch(/is-loading/))
	expect(screen.queryByText('Could not remove the entry.', TOAST)).not.toBeInTheDocument()
	expect(screen.queryByText('Entry removed.')).not.toBeInTheDocument()
	await userEvent.click(confirm.getByRole('button', { name: 'Cancel' }))
	await confirmGone()
	const kept = screen.getByRole('button', { name: `Remove entry: ${firstCallName}` })
	expect(kept).not.toHaveAttribute('aria-disabled', 'true')
	await waitFor(() => expect(kept).toHaveFocus())
})

/** EntryActions are what the entry actions of one repeater answer. */
type EntryActions = ReturnType<typeof useEntryActions>

/** storedFirstCall is the history the probe holds: the first call alone. */
const storedFirstCall = entriesOf([firstCall])

/** onGone is the report of a repeater gone the probe hands its actions. */
const onGone = vi.fn()

/**
 * Renders nothing and hands on the entry actions of the history repeater holding the first call.
 * @param props - What gets the actions of each render.
 * @returns Nothing.
 */
function ActionsProbe({ onRender }: { onRender: (actions: EntryActions) => void }) {
	onRender(useEntryActions({ contactId: contactID, field: history, entries: storedFirstCall, firstPage: 10, onGone }))
	return null
}

/**
 * Renders the entry actions of the history repeater inside the plugin's providers.
 * @returns What reads the actions the last render answered.
 */
function hostEntryActions() {
	let held: EntryActions | undefined
	renderHosted(
		<ActionsProbe
			onRender={(actions) => {
				held = actions
			}}
		/>,
	)
	return () => held as EntryActions
}

/**
 * Records the signal of every request the graph client sends, the requests still reaching the test server.
 * @returns The signals, in the order the requests went.
 */
function recordSignals() {
	const signals: AbortSignal[] = []
	const send = globalThis.fetch
	const spied = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
		signals.push(init?.signal as AbortSignal)
		return send(input, init)
	})
	onTestFinished(() => spied.mockRestore())
	return signals
}

test('a removal past its time limit stops its request, rejects with the reason and frees every row', async () => {
	const removeAnswerGate = hold('DeleteContactFieldEntry', removeAnswer)
	const signals = recordSignals()
	const actions = hostEntryActions()
	act(() => actions().entryHandlers.remove(ID1))
	const timeLimitController = new AbortController()
	const reason = new DOMException('The write ran out of time.', 'TimeoutError')

	let confirmResult: Promise<DialogAnswer | undefined> = Promise.resolve(undefined)
	act(() => {
		confirmResult = (actions().removal as Removal).confirm(timeLimitController.signal)
	})
	await waitFor(() => expect(removeAnswerGate.called).toHaveBeenCalledOnce())
	act(() => timeLimitController.abort(reason))

	expect(signals).toHaveLength(1)
	expect(signals[0].aborted).toBe(true)
	removeAnswerGate.release()
	await act(() => expect(confirmResult).rejects.toBe(reason))
	expect(actions().rowOf(ID1)).toMatchObject({ pending: false, locked: false })
	expect(screen.queryByText('Entry removed.')).not.toBeInTheDocument()
})

test('a removal from a repeater archived elsewhere reads the catalogue again and takes its confirm away', async () => {
	speakTemplates()
	serveCatalogue([history, jobTitle])
	serveValues({ history: [firstCall], jobTitle: null })
	capture('DeleteContactFieldEntry', refusal('VALIDATION', 'field_unknown'))

	const { graph } = renderPanel()
	await screen.findByRole('listitem', { name: firstCallName })
	serveCatalogue([jobTitle])
	await removeEntry(firstCallName)

	await waitFor(() => expect(screen.queryByRole('group', { name: 'History', hidden: true })).not.toBeInTheDocument())
	await confirmGone()
	expect(graph.refetch).toHaveBeenCalledWith(['Fields'])
	expect(await screen.findByText('That field is not one this contact holds.', TOAST)).toBeInTheDocument()
	expect(screen.getByRole('heading', { name: 'Fields' })).toHaveFocus()
})

test('saving fields never sends a repeater', async () => {
	serveCatalogue([history, jobTitle])
	serveValues({ history: [firstCall], jobTitle: null })
	const writeCalls = captureWrite()

	renderPanel()
	await userEvent.type(await screen.findByLabelText('Job title'), 'Rear Admiral')
	const save = screen.getByRole('button', { name: 'Save fields' })
	await userEvent.click(save)

	await waitFor(() =>
		expect(writeCalls).toHaveBeenCalledWith({ contactId: contactID, values: { jobTitle: 'Rear Admiral' } }),
	)
	expect(save.closest('form')).not.toContainElement(screen.getByRole('group', { name: 'History' }))
})

test('a contact holding only repeaters shows no Save fields', async () => {
	serveCatalogue([history])
	serveValues({ history: [firstCall] })

	renderPanel()
	await screen.findByRole('group', { name: 'History' })

	expect(screen.queryByRole('button', { name: 'Save fields' })).not.toBeInTheDocument()
})

test('a draft stays with the contact it was typed on', async () => {
	serveCatalogue([history])
	server.use(
		graphql.query('ContactFieldValues', ({ variables }) =>
			HttpResponse.json({
				data: {
					contact: {
						__typename: 'Contact',
						id: variables.id,
						history: variables.id === contactID ? [firstCall] : [offerSent],
					},
				},
			}),
		),
	)

	const { showContact } = renderPanel()
	await userEvent.type((await addForm()).getByLabelText('Comment'), 'Typed on the first contact.')
	showContact(otherContactID)

	await screen.findByRole('listitem', { name: offerSentName })
	const form = await addForm()
	expect(form.getByLabelText('Comment')).toHaveValue('')
	expect(form.getByLabelText('Date')).toHaveValue(today)
})

test('entries wait for the stored values before they show', async () => {
	serveCatalogue([history, jobTitle])
	let release = () => {}
	const answered = new Promise<void>((resolve) => {
		release = resolve
	})
	server.use(
		graphql.query('ContactFieldValues', async () => {
			await answered
			return HttpResponse.json({
				data: { contact: { __typename: 'Contact', id: contactID, history: [firstCall], jobTitle: null } },
			})
		}),
	)

	renderPanel()

	expect(await screen.findByRole('status')).toHaveTextContent('Loading fields…')
	expect(screen.queryByRole('button', { name: 'Add an entry to History' })).not.toBeInTheDocument()
	expect(screen.queryByRole('button', { name: 'Save fields' })).not.toBeInTheDocument()
	release()
	expect(await screen.findByRole('listitem', { name: firstCallName })).toBeInTheDocument()
	expect(screen.getByRole('button', { name: 'Save fields' })).toBeInTheDocument()
})

test('an entry holding only a second date is named by that detail line', async () => {
	serveCatalogue([visits])
	serveValues({ visits: [{ id: ID2, followUpOn: '2026-10-01' }] })

	renderPanel()

	expect(await itemNames('Visits')).toEqual(['Follow up on: 01/10/2026'])
})

test('an entry whose text starts on blank lines is named by its first line of words', async () => {
	serveCatalogue([history])
	serveValues({ history: [{ id: ID1, comment: '\n  \nCalled back.\nLeft a message.' }] })

	renderPanel()

	expect(await itemNames()).toEqual(['Called back.'])
})

test('Edit opens the entry prefilled in its own row', async () => {
	serveCatalogue([history])
	serveValues({ history: [offerSent, firstCall] })

	renderPanel()
	const editor = await editEntry(offerSentName)

	expect(editor.getByLabelText('Date')).toHaveValue('2026-09-10')
	const commentCell = editor.getByRole('textbox', { name: 'Comment' })
	expect(commentCell).toBeInstanceOf(HTMLTextAreaElement)
	expect(commentCell).toHaveValue(offerSent.comment)
	const item = within(screen.getByRole('listitem', { name: offerSentName }))
	expect(item.queryByRole('button', { name: /^(Edit|Remove) entry/ })).not.toBeInTheDocument()
})

test('Edit puts focus on the first cell', async () => {
	serveCatalogue([history])
	serveValues({ history: [offerSent] })

	renderPanel()
	const editor = await editEntry(offerSentName)

	await waitFor(() => expect(editor.getByLabelText('Date')).toHaveFocus())
})

test('only one editor opens at a time', async () => {
	serveCatalogue([history])
	serveValues({ history: [offerSent, firstCall] })

	renderPanel()
	await editEntry(offerSentName)
	await editEntry(firstCallName)

	const editors = screen.getAllByRole('form', { name: /^Edit entry/ })
	expect(editors).toHaveLength(1)
	expect(within(editors[0]).getByLabelText('Date')).toHaveValue('2026-09-01')
})

test('Cancel sends nothing and puts focus back on Edit entry', async () => {
	serveCatalogue([history])
	serveValues({ history: [offerSent] })
	const updateCalls = capture('UpdateContactFieldEntry', updateAnswer)

	renderPanel()
	const editor = await editEntry(offerSentName)
	await userEvent.type(editor.getByLabelText('Comment'), ' More.')
	await userEvent.click(editor.getByRole('button', { name: 'Cancel' }))

	expect(screen.queryByRole('form', { name: /^Edit entry/ })).not.toBeInTheDocument()
	expect(screen.getByRole('button', { name: `Edit entry: ${offerSentName}` })).toHaveFocus()
	expect(updateCalls).not.toHaveBeenCalled()
})

test('Save stays off while every cell of the entry is blank', async () => {
	serveCatalogue([history])
	serveValues({ history: [offerSent] })
	const updateCalls = capture('UpdateContactFieldEntry', updateAnswer)

	renderPanel()
	const editor = await editEntry(offerSentName)
	await userEvent.clear(editor.getByLabelText('Date'))
	await userEvent.clear(editor.getByLabelText('Comment'))
	await userEvent.type(editor.getByLabelText('Comment'), '  ')

	expect(editor.getByRole('button', { name: 'Save entry' })).toHaveAttribute('aria-disabled', 'true')
	await userEvent.type(editor.getByLabelText('Date'), '{Enter}')
	await act(async () => {})
	expect(updateCalls).not.toHaveBeenCalled()
})

test('saving sends the entry id and every typed cell', async () => {
	serveCatalogue([visits])
	serveValues({ visits: [{ id: ID1, note: 'Called.', minutes: 30, paid: false }] })
	const updateCalls = capture('UpdateContactFieldEntry', updateAnswer)

	renderPanel()
	const editor = await editEntry('Called.')
	await userEvent.clear(editor.getByLabelText('Minutes'))
	await userEvent.type(editor.getByLabelText('Minutes'), '45')
	await userEvent.click(editor.getByRole('checkbox', { name: 'Paid' }))
	await userEvent.clear(editor.getByLabelText('Note'))
	await userEvent.click(editor.getByRole('button', { name: 'Save entry' }))

	await waitFor(() => expect(updateCalls).toHaveBeenCalledOnce())
	expect(updateCalls).toHaveBeenCalledWith({
		contactId: contactID,
		field: 'visits',
		entryId: ID1,
		entry: { date: null, note: null, minutes: 45, paid: true, channel: null, followUpOn: null },
	})
})

test('Enter in a cell during a save in flight sends one update', async () => {
	serveCatalogue([history])
	serveValues({ history: [offerSent] })
	const updateAnswerGate = hold('UpdateContactFieldEntry', updateAnswer)

	renderPanel()
	const editor = await editEntry(offerSentName)
	await userEvent.click(editor.getByRole('button', { name: 'Save entry' }))
	await waitFor(() => expect(updateAnswerGate.called).toHaveBeenCalledOnce())
	await userEvent.type(editor.getByLabelText('Date'), '{Enter}')
	updateAnswerGate.release()

	await waitFor(() => expect(screen.queryByRole('form', { name: /^Edit entry/ })).not.toBeInTheDocument())
	expect(updateAnswerGate.called).toHaveBeenCalledOnce()
})

test('a save in flight keeps its cells editable and locks Save entry, Cancel and every other row', async () => {
	serveCatalogue([history])
	serveValues({ history: [offerSent, firstCall] })
	const updateAnswerGate = hold('UpdateContactFieldEntry', updateAnswer)

	renderPanel()
	const editor = await editEntry(offerSentName)
	await userEvent.click(editor.getByRole('button', { name: 'Save entry' }))
	await waitFor(() => expect(updateAnswerGate.called).toHaveBeenCalledOnce())

	expect(editor.getByLabelText('Date')).toBeEnabled()
	expect(editor.getByLabelText('Comment')).toBeEnabled()
	expect(editor.getByRole('button', { name: 'Save entry' })).toHaveAttribute('aria-disabled', 'true')
	expect(editor.getByRole('button', { name: 'Cancel' })).toHaveAttribute('aria-disabled', 'true')
	expect(screen.getByRole('button', { name: `Edit entry: ${firstCallName}` })).toHaveAttribute('aria-disabled', 'true')
	updateAnswerGate.release()
})

test('an entry edited while its save runs keeps its editor open with the newer text', async () => {
	serveCatalogue([history])
	serveValues({ history: [offerSent] })
	const updateAnswerGate = hold('UpdateContactFieldEntry', updateAnswer)

	renderPanel()
	const editor = await editEntry(offerSentName)
	await userEvent.click(editor.getByRole('button', { name: 'Save entry' }))
	await waitFor(() => expect(updateAnswerGate.called).toHaveBeenCalledOnce())
	await userEvent.type(editor.getByLabelText('Comment'), ' Asked for a call back.')
	updateAnswerGate.release()

	await screen.findByText('Entry saved.', TOAST)
	expect(screen.getByRole('form', { name: `Edit entry: ${offerSentName}` })).toBeInTheDocument()
	expect(editor.getByLabelText('Comment')).toHaveValue(`${offerSent.comment} Asked for a call back.`)
})

test('an entry edited while its save runs still says Entry saved and reads the list again', async () => {
	serveCatalogue([history])
	serveValues({ history: [offerSent] })
	const updateAnswerGate = hold('UpdateContactFieldEntry', updateAnswer)

	const { graph } = renderPanel()
	const editor = await editEntry(offerSentName)
	await userEvent.click(editor.getByRole('button', { name: 'Save entry' }))
	await waitFor(() => expect(updateAnswerGate.called).toHaveBeenCalledOnce())
	await userEvent.type(editor.getByLabelText('Comment'), ' Asked for a call back.')
	updateAnswerGate.release()

	expect(await screen.findByText('Entry saved.', TOAST)).toBeInTheDocument()
	expect(graph.refetch).toHaveBeenCalledWith(['ContactFieldValues'])
	expect(screen.getByRole('form', { name: `Edit entry: ${offerSentName}` })).toBeInTheDocument()
})

test('an entry edited while its save runs leaves the focus in its editor', async () => {
	serveCatalogue([visits])
	serveValues({ visits: [{ id: ID1, note: 'Called.', minutes: 30, paid: false }] })
	const updateAnswerGate = hold('UpdateContactFieldEntry', updateAnswer)

	renderPanel()
	const editor = await editEntry('Called.')
	const noteCell = editor.getByLabelText('Note')
	await userEvent.type(noteCell, ' Paid in cash.{Enter}')
	await waitFor(() => expect(updateAnswerGate.called).toHaveBeenCalledOnce())
	await userEvent.type(noteCell, ' Card next time.')
	updateAnswerGate.release()

	await screen.findByText('Entry saved.', TOAST)
	expect(noteCell).toHaveFocus()
	expect(noteCell).toHaveValue('Called. Paid in cash. Card next time.')
})

test('Save entry turns on again once a save lands under an editor that stayed open', async () => {
	serveCatalogue([history])
	serveValues({ history: [offerSent] })
	const updateAnswerGate = hold('UpdateContactFieldEntry', updateAnswer)

	renderPanel()
	const editor = await editEntry(offerSentName)
	const saveButton = editor.getByRole('button', { name: 'Save entry' })
	await userEvent.click(saveButton)
	await waitFor(() => expect(updateAnswerGate.called).toHaveBeenCalledOnce())
	await userEvent.type(editor.getByLabelText('Comment'), ' Asked for a call back.')
	expect(saveButton).toHaveAttribute('aria-disabled', 'true')
	updateAnswerGate.release()

	await waitFor(() => expect(saveButton).not.toHaveAttribute('aria-disabled', 'true'))
	expect(saveButton).toBeInTheDocument()
})

test('a saved entry closes the editor, reads the list again and puts focus on Edit entry', async () => {
	serveCatalogue([history])
	serveValues({ history: [offerSent] })
	capture('UpdateContactFieldEntry', updateAnswer)

	const { graph } = renderPanel()
	const editor = await editEntry(offerSentName)
	await userEvent.click(editor.getByRole('button', { name: 'Save entry' }))

	await waitFor(() => expect(screen.queryByRole('form', { name: /^Edit entry/ })).not.toBeInTheDocument())
	expect(graph.refetch).toHaveBeenCalledWith(['ContactFieldValues'])
	await waitFor(() => expect(screen.getByRole('button', { name: `Edit entry: ${offerSentName}` })).toHaveFocus())
	expect(screen.getByText('Entry saved.')).toBeInTheDocument()
})

test('a refused save shows the reason in a toast and keeps the editor, its draft and Save on', async () => {
	speakTemplates()
	serveCatalogue([history])
	serveValues({ history: [offerSent] })
	capture('UpdateContactFieldEntry', refusal('VALIDATION', 'value_kind_mismatch'))

	renderPanel()
	const editor = await editEntry(offerSentName)
	await userEvent.type(editor.getByLabelText('Comment'), ' More.')
	await userEvent.click(editor.getByRole('button', { name: 'Save entry' }))

	expect(
		await screen.findByText('Could not save the entry. That value does not match the kind the field declares.', TOAST),
	).toBeInTheDocument()
	expect(screen.queryByRole('alert')).not.toBeInTheDocument()
	expect(editor.getByLabelText('Comment')).toHaveValue(`${offerSent.comment} More.`)
	const save = editor.getByRole('button', { name: 'Save entry' })
	await waitFor(() => expect(save).not.toHaveAttribute('aria-disabled', 'true'))
})

test('a save answered as not found says so and passes focus on', async () => {
	speakTemplates()
	serveCatalogue([history])
	serveValues({ history: [offerSent, firstCall] })
	capture('UpdateContactFieldEntry', refusal('NOT_FOUND', 'field_entry_not_found'))

	const { graph } = renderPanel()
	const editor = await editEntry(offerSentName)
	await userEvent.click(editor.getByRole('button', { name: 'Save entry' }))

	expect(await screen.findByText('Could not save the entry. That entry no longer exists.', TOAST)).toBeInTheDocument()
	expect(screen.queryByRole('form', { name: /^Edit entry/ })).not.toBeInTheDocument()
	expect(graph.refetch).toHaveBeenCalledWith(['ContactFieldValues'])
	expect(screen.getByRole('button', { name: `Edit entry: ${offerSentName}` })).toHaveAttribute('aria-disabled', 'true')
	await waitFor(() => expect(firstButton(screen.getByRole('listitem', { name: firstCallName }))).toHaveFocus())
	expect(screen.queryByText('Entry saved.')).not.toBeInTheDocument()
})

test('a save to a repeater archived elsewhere reads the catalogue again', async () => {
	speakTemplates()
	serveCatalogue([history, jobTitle])
	serveValues({ history: [offerSent], jobTitle: null })
	capture('UpdateContactFieldEntry', refusal('VALIDATION', 'field_unknown'))

	const { graph } = renderPanel()
	const editor = await editEntry(offerSentName)
	serveCatalogue([jobTitle])
	await userEvent.click(editor.getByRole('button', { name: 'Save entry' }))

	await waitFor(() => expect(screen.queryByRole('group', { name: 'History' })).not.toBeInTheDocument())
	expect(graph.refetch).toHaveBeenCalledWith(['Fields'])
	expect(await screen.findByText('That field is not one this contact holds.', TOAST)).toBeInTheDocument()
	expect(screen.getByRole('heading', { name: 'Fields' })).toHaveFocus()
})

test('a save that fails otherwise says only that it failed', async () => {
	serveCatalogue([history])
	serveValues({ history: [offerSent] })
	capture('UpdateContactFieldEntry', { errors: [{ message: 'boom' }] })

	renderPanel()
	const editor = await editEntry(offerSentName)
	await userEvent.click(editor.getByRole('button', { name: 'Save entry' }))

	expect(await screen.findByText('Could not save the entry.', TOAST)).toBeInTheDocument()
	expect(screen.queryByText('Entry saved.')).not.toBeInTheDocument()
})

test('pressing Save entry again after a failed save says so again', async () => {
	serveCatalogue([history])
	serveValues({ history: [offerSent] })
	capture('UpdateContactFieldEntry', { errors: [{ message: 'boom' }] })

	renderPanel()
	const editor = await editEntry(offerSentName)
	const save = editor.getByRole('button', { name: 'Save entry' })
	await userEvent.click(save)
	await screen.findByText('Could not save the entry.', TOAST)
	await waitFor(() => expect(save).not.toHaveAttribute('aria-disabled', 'true'))
	await userEvent.click(save)

	await waitFor(() => expect(screen.getAllByText('Could not save the entry.', TOAST)).toHaveLength(2))
})

test('the editor of a sub field named after a built-in member starts blank', async () => {
	serveCatalogue([
		{
			...history,
			subFields: [{ __typename: 'FieldSubField', name: 'constructor', label: 'Builder', kind: 'TEXT' }],
		},
	])
	serveValues({ history: [{ id: ID1 }] })

	renderPanel()
	const editor = await editEntry('Blank entry')

	expect(editor.getByLabelText('Builder')).toHaveValue('')
})

test('a removal puts focus on the next entry Edit entry', async () => {
	serveCatalogue([history])
	serveValues({ history: [offerSent, firstCall] })
	capture('DeleteContactFieldEntry', removeAnswer)

	renderPanel()
	await removeEntry(offerSentName)

	await waitFor(() => expect(screen.getByRole('button', { name: `Edit entry: ${firstCallName}` })).toHaveFocus())
})

test('an add answered while an editor is open leaves focus in the editor', async () => {
	serveCatalogue([history])
	serveValues({ history: [offerSent] })
	const addAnswerGate = hold('AddContactFieldEntry', addAnswer)

	renderPanel()
	const commentCell = (await addForm()).getByLabelText('Comment')
	await userEvent.type(commentCell, 'x')
	await userEvent.click(addButton())
	await waitFor(() => expect(addAnswerGate.called).toHaveBeenCalledOnce())
	const editor = await editEntry(offerSentName)
	await userEvent.click(editor.getByLabelText('Comment'))
	addAnswerGate.release()

	await waitFor(() => expect(commentCell).toHaveValue(''))
	expect(editor.getByLabelText('Comment')).toHaveFocus()
})

test('draws the first page of entries with Load more entries under it', async () => {
	paging([2, 4], 2)
	serveCatalogue([history])
	serveValues({ history: calls(3) })

	renderPanel()

	expect(await itemNames()).toEqual(callNames(2))
	const more = moreButton()
	expect(screen.getByRole('list', { name: 'History' }).nextElementSibling).toBe(more)
	expect([...(more as HTMLElement).classList]).toEqual(buttonClasses('minimal', 'compact', 'neutral'))
})

test('a list that fits its first page offers no Load more entries', async () => {
	paging([2, 4], 2)
	serveCatalogue([history])
	serveValues({ history: calls(2) })

	renderPanel()

	expect(await itemNames()).toEqual(callNames(2))
	expect(moreButton()).not.toBeInTheDocument()
})

test('Load more entries draws one more page each time and leaves once every entry shows', async () => {
	paging([2, 4], 2)
	serveCatalogue([history])
	serveValues({ history: calls(5) })

	renderPanel()
	await loadMore()
	expect(await itemNames()).toEqual(callNames(4))
	await loadMore()

	expect(await itemNames()).toEqual(callNames(5))
	expect(moreButton()).not.toBeInTheDocument()
})

test('a repeater draws no entry until the page size arrives, then only the first page', async () => {
	let release = () => {}
	const answered = new Promise<void>((resolve) => {
		release = resolve
	})
	paging([2, 4], 2)
	server.use(
		graphql.query('AdminSettings', async () => {
			await answered
		}),
	)
	serveCatalogue([history])
	serveValues({ history: calls(3) })

	renderPanel()
	await addForm()

	expect(screen.queryByRole('list', { name: 'History' })).not.toBeInTheDocument()
	expect(screen.queryByText('No entries yet.')).not.toBeInTheDocument()
	expect(moreButton()).not.toBeInTheDocument()
	release()
	expect(await itemNames()).toEqual(callNames(2))
})

test('shows every entry when the page size could not be read', async () => {
	server.use(
		graphql.query('AdminSettings', () => HttpResponse.json({ data: null, errors: [{ message: 'internal error' }] })),
	)
	serveCatalogue([history])
	serveValues({ history: calls(3) })

	renderPanel()

	expect(await itemNames()).toEqual(callNames(3))
	expect(moreButton()).not.toBeInTheDocument()
})

test('each repeater opens its own pages', async () => {
	paging([1, 2], 1)
	serveCatalogue([history, visits])
	serveValues({
		history: calls(2),
		visits: [
			{ id: ID1, note: 'Paid in cash.' },
			{ id: ID2, note: 'Paid by card.' },
		],
	})

	renderPanel()
	const card = within(await screen.findByRole('group', { name: 'History' }))
	await userEvent.click(await card.findByRole('button', { name: 'Load more entries' }))

	expect(await itemNames()).toEqual(callNames(2))
	expect(await itemNames('Visits')).toEqual(['Paid in cash.'])
})

test('an added entry keeps the pages already open', async () => {
	paging([2, 4], 2)
	serveCatalogue([history])
	const change = serveChangingValues({ history: calls(3) })
	capture('AddContactFieldEntry', addAnswer)

	renderPanel()
	await loadMore()
	await waitFor(async () => expect(await itemNames()).toEqual(callNames(3)))
	change({ history: [followUp, ...calls(3)] })
	await userEvent.type((await addForm()).getByLabelText('Comment'), 'Follow-up call.')
	await userEvent.click(addButton())

	await waitFor(async () => expect(await itemNames()).toEqual([followUpName, ...callNames(3)]))
})

test('an added entry leaves an open editor on the page with what it holds', async () => {
	paging([2, 4], 2)
	serveCatalogue([history])
	const change = serveChangingValues({ history: calls(3) })
	capture('AddContactFieldEntry', addAnswer)

	renderPanel()
	const editor = await editEntry('Call 2.')
	await userEvent.type(editor.getByLabelText('Comment'), ' Asked for a quote.')
	change({ history: [followUp, ...calls(3)] })
	await userEvent.type((await addForm()).getByLabelText('Comment'), 'Follow-up call.')
	await userEvent.click(addButton())

	await waitFor(async () => expect((await itemNames())[0]).toBe(followUpName))
	const open = within(screen.getByRole('form', { name: 'Edit entry: Call 2.' }))
	expect(open.getByLabelText('Comment')).toHaveValue('Call 2. Asked for a quote.')
	expect(moreButton()).toBeInTheDocument()
})

test('an entry added elsewhere leaves an open editor on the page with what it holds', async () => {
	paging([2, 4], 2)
	serveCatalogue([history])
	const change = serveChangingValues({ history: calls(3) })

	const { graph } = renderPanel()
	const editor = await editEntry('Call 2.')
	await userEvent.type(editor.getByLabelText('Comment'), ' Asked for a quote.')
	change({ history: [followUp, ...calls(3)] })
	act(() => {
		graph.refetch(['ContactFieldValues'])
	})

	await waitFor(async () => expect((await itemNames())[0]).toBe(followUpName))
	const open = within(screen.getByRole('form', { name: 'Edit entry: Call 2.' }))
	expect(open.getByLabelText('Comment')).toHaveValue('Call 2. Asked for a quote.')
})

test('an editor closed after it was pushed past the page keeps its row there with the focus', async () => {
	paging([2, 4], 2)
	serveCatalogue([history])
	const change = serveChangingValues({ history: calls(3) })

	const { graph } = renderPanel()
	const editor = await editEntry('Call 2.')
	change({ history: [followUp, ...calls(3)] })
	act(() => {
		graph.refetch(['ContactFieldValues'])
	})
	await waitFor(async () => expect((await itemNames())[0]).toBe(followUpName))
	await userEvent.click(editor.getByRole('button', { name: 'Cancel' }))

	expect(await itemNames()).toEqual([followUpName, ...callNames(2)])
	expect(screen.getByRole('button', { name: 'Edit entry: Call 2.' })).toHaveFocus()
})

test('saving an entry that one added elsewhere pushes down keeps its row on the page with the focus', async () => {
	paging([2, 4], 2)
	serveCatalogue([history])
	const change = serveChangingValues({ history: calls(3) })
	capture('UpdateContactFieldEntry', updateAnswer)

	renderPanel()
	const editor = await editEntry('Call 2.')
	change({ history: [followUp, ...calls(3)] })
	await userEvent.click(editor.getByRole('button', { name: 'Save entry' }))

	await waitFor(async () => expect((await itemNames())[0]).toBe(followUpName))
	expect(await itemNames()).toEqual([followUpName, ...callNames(2)])
	expect(screen.getByRole('button', { name: 'Edit entry: Call 2.' })).toHaveFocus()
})

/**
 * Opens the editor of the second call, and has two entries added elsewhere push it to fourth place on a page of two.
 * @returns The editor and the way to change what the graph holds.
 */
async function pushSecondCallDown() {
	paging([2, 4], 2)
	serveCatalogue([history])
	const change = serveChangingValues({ history: calls(5) })

	const { graph } = renderPanel()
	const editor = await editEntry('Call 2.')
	change({ history: [followUp, offerSent, ...calls(5)] })
	act(() => {
		graph.refetch(['ContactFieldValues'])
	})
	await waitFor(async () => expect(await itemNames()).toHaveLength(4))
	return { editor, change }
}

test('Load more entries opens a whole page past an open editor that was pushed down', async () => {
	await pushSecondCallDown()

	await loadMore()

	await waitFor(async () => expect(await itemNames()).toHaveLength(6))
	expect(screen.getByRole('form', { name: 'Edit entry: Call 2.' })).toBeInTheDocument()
})

test('Load more entries opens a whole page past a closed editor that was pushed down', async () => {
	const { editor } = await pushSecondCallDown()
	await userEvent.click(editor.getByRole('button', { name: 'Cancel' }))

	await loadMore()

	await waitFor(async () => expect(await itemNames()).toHaveLength(6))
})

test('removing an entry that was pushed down keeps on the page the neighbour taking the focus', async () => {
	const { editor, change } = await pushSecondCallDown()
	capture('DeleteContactFieldEntry', removeAnswer)
	await userEvent.click(editor.getByRole('button', { name: 'Cancel' }))
	change({ history: [followUp, offerSent, calls(5)[0], ...calls(5).slice(2)] })

	await removeEntry('Call 2.')

	await waitFor(async () =>
		expect(await itemNames()).toEqual([followUpName, offerSentName, 'Call 1.', 'Call 3.']),
	)
	expect(firstButton(screen.getByRole('listitem', { name: 'Call 1.' }))).toHaveFocus()
})

test('another contact opens on its first page', async () => {
	paging([1, 2], 1)
	serveCatalogue([history])
	serveChangingValues({ history: calls(2) })

	const { showContact } = renderPanel()
	await loadMore()
	await waitFor(async () => expect(await itemNames()).toEqual(callNames(2)))
	showContact(otherContactID)

	await waitFor(async () => expect(await itemNames()).toEqual(callNames(1)))
})

test('removing the last drawn entry moves focus to the one above it, never to one below the page', async () => {
	paging([2, 4], 2)
	serveCatalogue([history])
	const change = serveChangingValues({ history: [followUp, offerSent, firstCall] })
	capture('DeleteContactFieldEntry', removeAnswer)

	renderPanel()
	await screen.findByRole('listitem', { name: offerSentName })
	change({ history: [followUp, firstCall] })
	await removeEntry(offerSentName)

	await waitFor(async () => expect(await itemNames()).toEqual([followUpName, firstCallName]))
	expect(firstButton(screen.getByRole('listitem', { name: followUpName }))).toHaveFocus()
})

test('a removal that leaves no drawn entry moves focus to the add form', async () => {
	paging([2, 4], 2)
	serveCatalogue([history])
	serveValues({ history: [followUp, offerSent, firstCall] })
	capture('DeleteContactFieldEntry', removeAnswer)

	renderPanel()
	await removeEntry(offerSentName)
	await waitFor(() => expect(firstButton(screen.getByRole('listitem', { name: followUpName }))).toHaveFocus())
	await removeEntry(followUpName)

	await waitFor(async () => expect((await addForm()).getByLabelText('Date')).toHaveFocus())
})
