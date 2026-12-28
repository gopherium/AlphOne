// SPDX-License-Identifier: AGPL-3.0-or-later

import { HttpResponse, graphql, server } from '@alphone/frontend-sdk/testing'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test } from 'vitest'

import { sessionQueryKey } from '@gopherium/react-auth'
import { gate } from './gate'
import { buttonClasses, enclosingBadge, renderAt } from './render'

const contactID = '0198c000-0000-7000-8000-000000000401'
const callID = '0198c000-0000-7000-8000-000000000402'
const quoteID = '0198c000-0000-7000-8000-000000000403'

/** The words the server answers a task with no title with. */
const emptyTitleMessage = 'task: empty title'

// These dates are computed independently of the screen's own date helper.
function localDate(offsetDays: number) {
	const at = new Date()
	at.setDate(at.getDate() + offsetDays)
	return at.toLocaleDateString('en-CA')
}

function dueLabel(iso: string) {
	return `Due ${iso.split('-').reverse().join('/')}`
}

/**
 * Returns the toast a postpone to the given day raises.
 * @param iso - The day the task moved to as YYYY-MM-DD.
 * @returns The toast text.
 */
function movedToast(iso: string) {
	return `Task moved to ${iso.split('-').reverse().join('/')}.`
}

const today = localDate(0)
const tomorrow = localDate(1)

function taskRow(id: string, title: string, dueOn: string) {
	return {
		id,
		contact_id: contactID,
		title,
		status: 'open',
		priority: 0,
		due_on: dueOn,
		due_time: null as string | null,
	}
}

function taskNode(row: ReturnType<typeof taskRow>) {
	return {
		__typename: 'Task',
		id: row.id,
		title: row.title,
		status: row.status,
		priority: row.priority,
		dueOn: row.due_on,
		dueTime: row.due_time,
	}
}

/**
 * Orders two open tasks as the server lists them, by priority, day, then time with an untimed one after, then creation.
 * @param first - One task.
 * @param second - The other task.
 * @returns A negative number when the first task lists first.
 */
function serverOrder(first: ReturnType<typeof taskRow>, second: ReturnType<typeof taskRow>) {
	const clock = (row: ReturnType<typeof taskRow>) => row.due_time ?? '24:00'
	return (
		second.priority - first.priority ||
		first.due_on.localeCompare(second.due_on) ||
		clock(first).localeCompare(clock(second)) ||
		first.id.localeCompare(second.id)
	)
}

function contactDetail(id: string, rows: ReturnType<typeof taskRow>[], endCursor: string | null = null) {
	return {
		__typename: 'Contact',
		id,
		name: 'Maria Perez',
		createdAt: '2026-07-06T10:00:00Z',
		identities: [],
		tasks: {
			__typename: 'TaskConnection',
			edges: rows.map((row) => ({
				__typename: 'TaskEdge',
				node: {
					__typename: 'Task',
					id: row.id,
					title: row.title,
					status: row.status,
					priority: row.priority,
					dueOn: row.due_on,
					dueTime: row.due_time,
					contact: { __typename: 'Contact', id, name: 'Maria Perez' },
				},
				cursor: row.id,
			})),
			pageInfo: { __typename: 'PageInfo', hasNextPage: endCursor !== null, endCursor },
		},
	}
}

let contactFilters: string[] = []
let createdTaskInputs: Record<string, unknown>[] = []
let taskChanges: Record<string, unknown>[] = []
let tasks: ReturnType<typeof taskRow>[] = []

beforeEach(() => {
	contactFilters = []
	createdTaskInputs = []
	taskChanges = []
	tasks = [taskRow(callID, 'Call her back', today), taskRow(quoteID, 'Send the quote', tomorrow)]
	server.use(
		graphql.query('ContactDetail', ({ variables }) => {
			contactFilters.push(String(variables.id))
			return HttpResponse.json({ data: { contact: contactDetail(String(variables.id), tasks) } })
		}),
		graphql.mutation('CreateTask', ({ variables }) => {
			const input = variables.input as Record<string, unknown>
			createdTaskInputs.push({
				title: input.title,
				due_on: input.dueOn,
				contact_id: input.contactId,
				priority: input.priority,
				...('dueTime' in input ? { due_time: input.dueTime } : {}),
			})
			const row = {
				...taskRow('0198c000-0000-7000-8000-000000000404', String(input.title), String(input.dueOn)),
				priority: Number(input.priority ?? 0),
				due_time: typeof input.dueTime === 'string' ? input.dueTime : null,
			}
			tasks = [...tasks, row]
			return HttpResponse.json({
				data: { createTask: { __typename: 'CreateTaskPayload', task: taskNode(row), replay: false } },
			})
		}),
		graphql.mutation('UpdateTask', ({ variables }) => {
			const input = variables.input as { status?: string; dueOn?: string }
			const id = String(variables.id)
			const dueTimeChange = 'dueTime' in input ? { due_time: input.dueTime } : {}
			taskChanges.push({ id, status: input.status, due_on: input.dueOn, ...dueTimeChange })
			tasks = tasks.filter((row) => row.id !== id)
			return HttpResponse.json({
				data: {
					updateTask: taskNode({
						...taskRow(id, 'x', input.dueOn ?? today),
						status: input.status ?? 'open',
					}),
				},
			})
		}),
	)
})

test('keeps the page chrome while the contact is on its way', async () => {
	server.use(graphql.query('ContactDetail', () => new Promise(() => {})))
	renderAt(`/contacts/${contactID}`)

	expect(await screen.findByRole('heading', { level: 2, name: 'Contact' })).toBeInTheDocument()
	const status = screen.getByRole('status')
	expect(status).toHaveTextContent('Loading contact…')
	expect(status.closest('.godmin-loading-screen')).not.toBeNull()
})

test('lists the open tasks of a contact with their due dates', async () => {
	renderAt(`/contacts/${contactID}`)

	const contactTasksList = await screen.findByRole('list', { name: 'Contact tasks' })
	expect(within(contactTasksList).getByText('Call her back')).toBeInTheDocument()
	expect(within(contactTasksList).getByText(dueLabel(tomorrow))).toBeInTheDocument()
	expect(contactFilters).toContain(contactID)
})

test('shows the time of a contact task before its title and keeps its due date after it', async () => {
	tasks = [
		{ ...taskRow(callID, 'Call her back', today), due_time: '09:30' },
		taskRow(quoteID, 'Send the quote', tomorrow),
	]

	renderAt(`/contacts/${contactID}`)

	const row = await screen.findByRole('listitem', { name: 'Call her back' })
	const timeText = within(row).getByText('09:30')
	const titleText = row.querySelector('.alphone-tasks__title') as Element
	const dueDateText = within(row).getByText(dueLabel(today))
	expect(timeText.tagName).toBe('TIME')
	expect(timeText).toHaveClass('alphone-tasks__time')
	expect(row.querySelector('.alphone-tasks__check')?.compareDocumentPosition(timeText)).toBe(
		Node.DOCUMENT_POSITION_FOLLOWING,
	)
	expect(timeText.nextElementSibling).toBe(titleText)
	expect(timeText.parentElement).toHaveClass('alphone-tasks__lead')
	expect(timeText.parentElement?.parentElement).toBe(row)
	expect(titleText.compareDocumentPosition(dueDateText) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

test('leaves the time column blank on a contact task with no time, as wide as a timed one', async () => {
	tasks = [
		{ ...taskRow(callID, 'Call her back', today), due_time: '09:30' },
		taskRow(quoteID, 'Send the quote', tomorrow),
	]

	renderAt(`/contacts/${contactID}`)

	const timed = (await screen.findByRole('listitem', { name: 'Call her back' })).querySelector('.alphone-tasks__time')
	const untimed = screen.getByRole('listitem', { name: 'Send the quote' }).querySelector('.alphone-tasks__time')
	expect(untimed).toBeEmptyDOMElement()
	expect(untimed?.nextElementSibling).toHaveClass('alphone-tasks__title')
	expect(untimed?.className).toBe(timed?.className)
	expect(untimed?.getAttribute('data-morning')).toBe(timed?.getAttribute('data-morning'))
	expect(untimed?.getAttribute('data-evening')).toBe(timed?.getAttribute('data-evening'))
})

test('keeps the contact tasks in the order the server lists them, each row with its time', async () => {
	tasks = [
		taskRow(callID, 'Call her back', today),
		{ ...taskRow(quoteID, 'Send the quote', today), due_time: '11:00' },
		{ ...taskRow('0198c000-0000-7000-8000-000000000405', 'Book the visit', today), due_time: '09:00' },
	]
	server.use(
		graphql.query('ContactDetail', ({ variables }) =>
			HttpResponse.json({ data: { contact: contactDetail(String(variables.id), tasks.toSorted(serverOrder)) } }),
		),
	)

	renderAt(`/contacts/${contactID}`)

	const contactTasksList = await screen.findByRole('list', { name: 'Contact tasks' })
	const rows = within(contactTasksList).getAllByRole('listitem')
	const titles = rows.map((row) => row.getAttribute('aria-label'))
	expect(titles).toEqual(['Book the visit', 'Send the quote', 'Call her back'])
	expect(rows.map((row) => row.querySelector('.alphone-tasks__time')?.textContent)).toEqual(['09:00', '11:00', ''])
})

test('leaves the contact name off the tasks on their own contact page', async () => {
	renderAt(`/contacts/${contactID}`)

	const contactTasksList = await screen.findByRole('list', { name: 'Contact tasks' })
	expect(within(contactTasksList).getByRole('link', { name: 'Call her back' })).toBeInTheDocument()
	expect(within(contactTasksList).queryByRole('link', { name: 'Maria Perez' })).not.toBeInTheDocument()
	expect(within(contactTasksList).getAllByRole('link')).toHaveLength(2)
})

test('sets the High badge right after the title, in the group that shares the row with Postpone', async () => {
	tasks = [{ ...taskRow(callID, 'Call her back', today), priority: 1 }]

	renderAt(`/contacts/${contactID}`)

	const row = await screen.findByRole('listitem', { name: 'Call her back' })
	const badge = enclosingBadge(within(row).getByText('High'))
	expect(row.querySelector('.alphone-tasks__title')?.nextElementSibling).toBe(badge)
	expect(badge.parentElement).toHaveClass('alphone-tasks__lead')
})

test('groups the due date with Postpone, so both move to the next line together', async () => {
	tasks = [taskRow(callID, 'Call her back', today)]

	renderAt(`/contacts/${contactID}`)

	const row = await screen.findByRole('listitem', { name: 'Call her back' })
	const group = within(row).getByText(dueLabel(today)).parentElement
	expect(group).toHaveClass('alphone-tasks__schedule')
	expect(group?.parentElement).toBe(row)
	expect(group).toContainElement(within(row).getByRole('button', { name: 'Postpone' }))
})

test('opens a task from the contact page', async () => {
	server.use(
		graphql.query('TaskDetail', () =>
			HttpResponse.json({
				data: {
					task: {
						__typename: 'Task',
						id: callID,
						title: 'Call her back',
						status: 'open',
						priority: 0,
						dueOn: today,
						dueTime: null,
						contactId: null,
						contact: null,
					},
				},
			}),
		),
	)
	renderAt(`/contacts/${contactID}`)
	await screen.findByRole('list', { name: 'Contact tasks' })

	await userEvent.click(screen.getByRole('link', { name: 'Call her back' }))

	expect(await screen.findByRole('heading', { name: 'Call her back' })).toBeInTheDocument()
})

test('completes a task from the contact page', async () => {
	renderAt(`/contacts/${contactID}`)
	await screen.findByRole('list', { name: 'Contact tasks' })

	const row = screen.getByRole('listitem', { name: 'Call her back' })
	await userEvent.click(within(row).getByRole('checkbox', { name: 'Complete' }))

	await waitFor(() => expect(taskChanges).toHaveLength(1))
	expect(taskChanges[0]).toMatchObject({ id: callID, status: 'done' })
	expect(await screen.findByText('Task completed.')).toBeInTheDocument()
})

test('undoes a completion on the contact page from its toast', async () => {
	renderAt(`/contacts/${contactID}`)
	await screen.findByRole('list', { name: 'Contact tasks' })
	const row = screen.getByRole('listitem', { name: 'Call her back' })
	await userEvent.click(within(row).getByRole('checkbox', { name: 'Complete' }))
	await screen.findByText('Task completed.')

	await userEvent.click(screen.getByRole('button', { name: 'Undo' }))

	await waitFor(() => expect(taskChanges).toHaveLength(2))
	expect(taskChanges[1]).toMatchObject({ id: callID, status: 'open' })
})

test('rereads the task list that is open when an undo lands from another screen', async () => {
	let dayReads = 0
	server.use(
		graphql.query('DayTasks', () => {
			dayReads++
			return HttpResponse.json({
				data: {
					tasks: {
						__typename: 'TaskConnection',
						edges: [],
						pageInfo: { __typename: 'PageInfo', hasNextPage: false, endCursor: null },
					},
				},
			})
		}),
	)
	renderAt(`/contacts/${contactID}`)
	await screen.findByRole('list', { name: 'Contact tasks' })
	const row = screen.getByRole('listitem', { name: 'Call her back' })
	await userEvent.click(within(row).getByRole('checkbox', { name: 'Complete' }))
	await screen.findByText('Task completed.')
	await userEvent.click(screen.getByRole('link', { name: 'Tasks' }))
	await waitFor(() => expect(dayReads).toBeGreaterThan(0))
	const before = dayReads

	await userEvent.click(screen.getByRole('button', { name: 'Undo' }))

	await waitFor(() => expect(dayReads).toBeGreaterThan(before))
})

test('pushes a task to tomorrow from the contact page', async () => {
	renderAt(`/contacts/${contactID}`)
	await screen.findByRole('list', { name: 'Contact tasks' })

	const row = screen.getByRole('listitem', { name: 'Call her back' })
	await userEvent.click(within(row).getByRole('button', { name: 'Postpone' }))

	await waitFor(() => expect(taskChanges).toHaveLength(1))
	expect(taskChanges[0]).toMatchObject({ id: callID, due_on: tomorrow })
	expect(await screen.findByText(movedToast(tomorrow))).toBeInTheDocument()
})

test('undoes a postpone on the contact page from its toast', async () => {
	renderAt(`/contacts/${contactID}`)
	await screen.findByRole('list', { name: 'Contact tasks' })
	const row = screen.getByRole('listitem', { name: 'Call her back' })
	await userEvent.click(within(row).getByRole('button', { name: 'Postpone' }))
	await screen.findByText(movedToast(tomorrow))

	await userEvent.click(screen.getByRole('button', { name: 'Undo' }))

	await waitFor(() => expect(taskChanges).toHaveLength(2))
	expect(taskChanges[1]).toMatchObject({ id: callID, due_on: today })
})

test('adds a task for the contact due today', async () => {
	renderAt(`/contacts/${contactID}`)
	await screen.findByRole('list', { name: 'Contact tasks' })

	await userEvent.type(screen.getByRole('textbox', { name: 'Task title' }), 'Send the invoice')
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))

	await waitFor(() => expect(createdTaskInputs).toHaveLength(1))
	expect(createdTaskInputs[0]).toMatchObject({
		title: 'Send the invoice',
		contact_id: contactID,
		due_on: today,
		priority: 0,
	})
	expect(await screen.findByText('Send the invoice')).toBeInTheDocument()
	expect(screen.getByText('Task added.')).toBeInTheDocument()
	await waitFor(() => expect(screen.getByRole('textbox', { name: 'Task title' })).toHaveFocus())
})

test('starts a new contact task on today at normal priority', async () => {
	renderAt(`/contacts/${contactID}`)

	expect(await screen.findByLabelText('Due date')).toHaveValue(today)
	expect(screen.getByLabelText('Priority')).toHaveTextContent('Normal')
	expect(screen.getByText('Priority', { selector: 'label' })).toBeInTheDocument()
})

test('adds a task for the contact at the chosen priority', async () => {
	renderAt(`/contacts/${contactID}`)
	await screen.findByRole('list', { name: 'Contact tasks' })

	await userEvent.type(screen.getByRole('textbox', { name: 'Task title' }), 'Send the invoice')
	await userEvent.click(screen.getByLabelText('Priority'))
	await userEvent.click(await screen.findByRole('option', { name: 'High' }))
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))

	await waitFor(() => expect(createdTaskInputs).toHaveLength(1))
	expect(createdTaskInputs[0]).toMatchObject({
		title: 'Send the invoice',
		contact_id: contactID,
		due_on: today,
		priority: 1,
	})
	const row = await screen.findByRole('listitem', { name: 'Send the invoice' })
	expect(within(row).getByText('High')).toBeInTheDocument()
})

test('adds a task for the contact due on the chosen day', async () => {
	const dueDate = localDate(3)
	renderAt(`/contacts/${contactID}`)
	await screen.findByRole('list', { name: 'Contact tasks' })

	await userEvent.type(screen.getByRole('textbox', { name: 'Task title' }), 'Send the invoice')
	const dueDateField = screen.getByLabelText('Due date')
	await userEvent.clear(dueDateField)
	await userEvent.type(dueDateField, dueDate)
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))

	await waitFor(() => expect(createdTaskInputs).toHaveLength(1))
	expect(createdTaskInputs[0]).toMatchObject({ title: 'Send the invoice', contact_id: contactID, due_on: dueDate })
	const row = await screen.findByRole('listitem', { name: 'Send the invoice' })
	expect(within(row).getByText(dueLabel(dueDate))).toBeInTheDocument()
	expect(screen.getByText('Task added.')).toBeInTheDocument()
	expect(screen.queryByRole('button', { name: 'View' })).not.toBeInTheDocument()
})

test('keeps Add task off while the due date is empty', async () => {
	renderAt(`/contacts/${contactID}`)
	await screen.findByRole('list', { name: 'Contact tasks' })

	await userEvent.type(screen.getByRole('textbox', { name: 'Task title' }), 'Send the invoice')
	await userEvent.clear(screen.getByLabelText('Due date'))

	expect(screen.getByRole('button', { name: 'Add task' })).toHaveAttribute('aria-disabled', 'true')
})

test('adds a task for the contact at the chosen time and shows the time on its row', async () => {
	renderAt(`/contacts/${contactID}`)
	await screen.findByRole('list', { name: 'Contact tasks' })

	await userEvent.type(screen.getByRole('textbox', { name: 'Task title' }), 'Send the invoice')
	await userEvent.type(screen.getByLabelText('Time'), '16:45')
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))

	await waitFor(() => expect(createdTaskInputs).toHaveLength(1))
	expect(createdTaskInputs[0]).toMatchObject({
		title: 'Send the invoice',
		contact_id: contactID,
		due_on: today,
		due_time: '16:45',
	})
	const row = await screen.findByRole('listitem', { name: 'Send the invoice' })
	expect(within(row).getByText('16:45')).toHaveClass('alphone-tasks__time')
	await waitFor(() => expect(screen.getByLabelText('Time')).toHaveValue(''))
})

test('adds a task for the contact with no time while the Time field stays empty', async () => {
	renderAt(`/contacts/${contactID}`)
	await screen.findByRole('list', { name: 'Contact tasks' })

	await userEvent.type(screen.getByRole('textbox', { name: 'Task title' }), 'Send the invoice')
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))

	await waitFor(() => expect(createdTaskInputs).toHaveLength(1))
	expect(createdTaskInputs[0]).not.toHaveProperty('due_time')
})

test(
	'lays the task title, the due date, the time and the priority on one form row, and Add task under it',
	async () => {
		renderAt(`/contacts/${contactID}`)
		await screen.findByRole('list', { name: 'Contact tasks' })
		const titleField = screen.getByRole('textbox', { name: 'Task title' })
		const dueDateField = screen.getByLabelText('Due date')
		const timeField = screen.getByLabelText('Time')
		const priorityField = screen.getByLabelText('Priority')
		const addTaskButton = screen.getByRole('button', { name: 'Add task' })

		const formRow = titleField.closest('.godmin-form__row')
		expect(formRow).not.toBeNull()
		expect(formRow?.parentElement).toHaveClass('godmin-form')
		const cells = [...(formRow as Element).children]
		expect(cells).toHaveLength(4)
		const fieldCells = [titleField, dueDateField, timeField, priorityField].map((field) =>
			cells.find((cell) => cell.contains(field)),
		)
		expect(fieldCells).not.toContain(undefined)
		expect(new Set(fieldCells).size).toBe(4)
		expect(fieldCells.map((cell) => cells.indexOf(cell as Element))).toEqual([0, 1, 2, 3])
		expect(formRow?.contains(addTaskButton)).toBe(false)
		expect(addTaskButton.parentElement).toBe(formRow?.parentElement)
		expect(formRow?.nextElementSibling).toBe(addTaskButton)
	},
)

test('lets the contact task form fill its column as one row', async () => {
	renderAt(`/contacts/${contactID}`)
	await screen.findByRole('list', { name: 'Contact tasks' })

	const form = screen.getByRole('textbox', { name: 'Task title' }).closest('form')
	expect(form).toHaveClass('godmin-form', 'godmin-form--inline', 'alphone-tasks__add', 'alphone-tasks__add--contact')
})

test('gives the contact task title the widest share of the form row', async () => {
	renderAt(`/contacts/${contactID}`)
	await screen.findByRole('list', { name: 'Contact tasks' })
	const titleField = screen.getByRole('textbox', { name: 'Task title' })
	const formRow = titleField.closest('.godmin-form__row') as Element

	expect(formRow.querySelectorAll('.godmin-form__grow')).toHaveLength(1)
	const titleGrowCell = titleField.closest('.godmin-form__grow')
	expect(titleGrowCell).not.toBeNull()
	expect(titleGrowCell?.parentElement).toBe(formRow)
	expect(screen.getByLabelText('Due date').closest('.godmin-form__grow')).toBeNull()
	expect(screen.getByLabelText('Time').closest('.godmin-form__grow')).toBeNull()
})

test('names the contact task title with a visible label and no placeholder', async () => {
	renderAt(`/contacts/${contactID}`)
	await screen.findByRole('list', { name: 'Contact tasks' })

	const label = screen.getByText('Task title', { selector: 'label' })
	expect(label.closest('[data-visually-hidden]')).toBeNull()
	expect(screen.getByRole('textbox', { name: 'Task title' })).not.toHaveAttribute('placeholder')
})

test('starts the next task on today at normal priority after an add', async () => {
	renderAt(`/contacts/${contactID}`)
	await screen.findByRole('list', { name: 'Contact tasks' })

	await userEvent.type(screen.getByRole('textbox', { name: 'Task title' }), 'Send the invoice')
	const dueDateField = screen.getByLabelText('Due date')
	await userEvent.clear(dueDateField)
	await userEvent.type(dueDateField, localDate(3))
	await userEvent.click(screen.getByLabelText('Priority'))
	await userEvent.click(await screen.findByRole('option', { name: 'High' }))
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))

	await waitFor(() => expect(createdTaskInputs).toHaveLength(1))
	await waitFor(() => expect(screen.getByLabelText('Due date')).toHaveValue(today))
	expect(screen.getByLabelText('Priority')).toHaveTextContent('Normal')
	expect(screen.getByRole('textbox', { name: 'Task title' })).toHaveValue('')
})

test('says when a contact has nothing open', async () => {
	tasks = []

	renderAt(`/contacts/${contactID}`)

	expect(await screen.findByText('No open tasks.')).toBeInTheDocument()
})

test('loads more contact tasks through the cursor', async () => {
	server.use(
		graphql.query('ContactDetail', ({ variables }) =>
			HttpResponse.json({
				data: {
					contact: variables.after
						? contactDetail(String(variables.id), [taskRow(quoteID, 'Send the quote', tomorrow)])
						: contactDetail(String(variables.id), [taskRow(callID, 'Call her back', today)], 'CUR1'),
				},
			}),
		),
	)
	renderAt(`/contacts/${contactID}`)
	await screen.findByText('Call her back')

	await userEvent.click(screen.getByRole('button', { name: 'Load more tasks' }))

	expect(await screen.findByText('Send the quote')).toBeInTheDocument()
	expect(screen.getByText('Call her back')).toBeInTheDocument()
})

test('keeps the contact and an unsaved name when a later page of tasks fails, then reads it again', async () => {
	let isLaterPageFailing = true
	server.use(
		graphql.query('ContactDetail', ({ variables }) => {
			if (variables.after && isLaterPageFailing) {
				return HttpResponse.json({
					data: { contact: null },
					errors: [{ message: 'internal error', path: ['contact', 'tasks'] }],
				})
			}
			return HttpResponse.json({
				data: {
					contact: variables.after
						? contactDetail(String(variables.id), [taskRow(quoteID, 'Send the quote', tomorrow)])
						: contactDetail(String(variables.id), [taskRow(callID, 'Call her back', today)], 'CUR1'),
				},
			})
		}),
	)
	renderAt(`/contacts/${contactID}`)
	await screen.findByText('Call her back')
	const contactTasksBlock = screen.getByRole('heading', { level: 3, name: 'Tasks' }).parentElement as HTMLElement
	await userEvent.type(screen.getByLabelText('Name (Required)'), ' Ltd')

	await userEvent.click(screen.getByRole('button', { name: 'Load more tasks' }))

	expect(await within(contactTasksBlock).findByRole('alert')).toHaveTextContent('Tasks could not be loaded.')
	expect(screen.getByText('Call her back')).toBeInTheDocument()
	expect(screen.getByLabelText('Name (Required)')).toHaveValue('Maria Perez Ltd')

	isLaterPageFailing = false
	await userEvent.click(screen.getByRole('button', { name: 'Load more tasks' }))

	expect(await screen.findByText('Send the quote')).toBeInTheDocument()
	expect(within(contactTasksBlock).queryByRole('alert')).not.toBeInTheDocument()
})

test('keeps the contact and an unsaved name when the refresh after an added task fails', async () => {
	let isDetailFailing = false
	server.use(
		graphql.query('ContactDetail', ({ variables }) =>
			isDetailFailing
				? HttpResponse.error()
				: HttpResponse.json({
						data: { contact: contactDetail(String(variables.id), [taskRow(callID, 'Call her back', today)]) },
					}),
		),
	)
	renderAt(`/contacts/${contactID}`)
	await screen.findByText('Call her back')
	const contactTasksBlock = screen.getByRole('heading', { name: 'Tasks' }).parentElement as HTMLElement
	await userEvent.type(screen.getByLabelText('Name (Required)'), ' Ltd')

	isDetailFailing = true
	await userEvent.type(screen.getByRole('textbox', { name: 'Task title' }), 'Send the quote')
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))

	expect(await within(contactTasksBlock).findByRole('alert')).toHaveTextContent('Tasks could not be loaded.')
	expect(screen.getByText('Call her back')).toBeInTheDocument()
	expect(screen.getByLabelText('Name (Required)')).toHaveValue('Maria Perez Ltd')
})

test('draws Load more tasks as the quiet compact button of a long list', async () => {
	server.use(
		graphql.query('ContactDetail', ({ variables }) =>
			HttpResponse.json({
				data: { contact: contactDetail(String(variables.id), [taskRow(callID, 'Call her back', today)], 'CUR1') },
			}),
		),
	)
	renderAt(`/contacts/${contactID}`)
	await screen.findByText('Call her back')

	const more = screen.getByRole('button', { name: 'Load more tasks' })
	expect([...more.classList]).toEqual(buttonClasses('minimal', 'compact', 'neutral'))
})

test('shows a high task added after loading more at the top of the contact tasks', async () => {
	tasks = Array.from({ length: 11 }, (_, at) =>
		taskRow(`0198c000-0000-7000-8000-${String(2000 + at).padStart(12, '0')}`, `Routine task ${at + 1}`, today),
	)
	server.use(
		graphql.query('ContactDetail', ({ variables }) => {
			const sortedRows = tasks.toSorted(serverOrder)
			const pageStart = variables.after ? sortedRows.findIndex((row) => row.id === variables.after) + 1 : 0
			const pageEnd = pageStart + Number(variables.first)
			const pageRows = sortedRows.slice(pageStart, pageEnd)
			const endCursor = pageEnd < sortedRows.length ? (pageRows.at(-1)?.id ?? null) : null
			return HttpResponse.json({ data: { contact: contactDetail(String(variables.id), pageRows, endCursor) } })
		}),
	)
	renderAt(`/contacts/${contactID}`)
	await screen.findByText('Routine task 1')
	await userEvent.click(screen.getByRole('button', { name: 'Load more tasks' }))
	await screen.findByText('Routine task 11')

	await userEvent.type(screen.getByRole('textbox', { name: 'Task title' }), 'Approve the pricing')
	await userEvent.click(screen.getByLabelText('Priority'))
	await userEvent.click(await screen.findByRole('option', { name: 'High' }))
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))

	const contactTasksList = screen.getByRole('list', { name: 'Contact tasks' })
	await waitFor(() => expect(within(contactTasksList).getAllByRole('listitem')).toHaveLength(12))
	expect(within(contactTasksList).getAllByRole('listitem')[0]).toHaveAttribute('aria-label', 'Approve the pricing')
})

test('reports when the contact detail cannot be loaded', async () => {
	server.use(
		graphql.query('ContactDetail', () =>
			HttpResponse.json({ data: null, errors: [{ message: 'internal error' }] }),
		),
	)

	renderAt(`/contacts/${contactID}`)

	expect(await screen.findByRole('alert')).toHaveTextContent(
		'The contact could not be loaded.',
	)
	expect(screen.getByRole('heading', { level: 2, name: 'Contact' })).toBeInTheDocument()
	const breadcrumbs = screen.getByRole('navigation', { name: 'Breadcrumbs' })
	expect(within(breadcrumbs).getByRole('link', { name: 'Contacts' })).toHaveAttribute('href', '/contacts')
})

test('shows under Task title what the server says, with the focus there, until the reader edits it', async () => {
	server.use(
		graphql.mutation('CreateTask', () =>
			HttpResponse.json({
				data: null,
				errors: [{ message: emptyTitleMessage, extensions: { code: 'VALIDATION', reason: 'task_title_required' } }],
			}),
		),
	)
	renderAt(`/contacts/${contactID}`)
	await screen.findByRole('list', { name: 'Contact tasks' })
	const titleField = screen.getByRole('textbox', { name: 'Task title' })

	await userEvent.type(titleField, 'X')
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))

	await screen.findByText(emptyTitleMessage)
	expect(titleField).toHaveAccessibleDescription(emptyTitleMessage)
	expect(titleField).toHaveFocus()
	expect(document.querySelector('.godmin-toast')).toBeNull()

	await userEvent.type(titleField, 'Y')

	await waitFor(() => expect(screen.queryByText(emptyTitleMessage)).not.toBeInTheDocument())
	expect(titleField).toBeValid()
})

test('disables the row control while its update is in flight', async () => {
	const updateAnswerGate = gate()
	server.use(
		graphql.mutation('UpdateTask', async ({ variables }) => {
			await updateAnswerGate.held
			return HttpResponse.json({
				data: {
					updateTask: taskNode(taskRow(String(variables.id), 'Call her back', today)),
				},
			})
		}),
	)
	renderAt(`/contacts/${contactID}`)
	await screen.findByRole('list', { name: 'Contact tasks' })
	const callRow = screen.getByRole('listitem', { name: 'Call her back' })

	await userEvent.click(within(callRow).getByRole('checkbox', { name: 'Complete' }))

	await waitFor(() =>
		expect(within(callRow).getByRole('checkbox', { name: 'Complete' })).toHaveAttribute(
			'aria-disabled',
			'true',
		),
	)
	updateAnswerGate.release()
})

test('says in a toast that the task could not be added when the failure is about no field', async () => {
	server.use(
		graphql.mutation('CreateTask', () =>
			HttpResponse.json({ data: null, errors: [{ message: 'internal error' }] }),
		),
	)
	renderAt(`/contacts/${contactID}`)
	await screen.findByRole('list', { name: 'Contact tasks' })
	const titleField = screen.getByRole('textbox', { name: 'Task title' })

	await userEvent.type(titleField, 'X')
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))

	expect(await screen.findByText('Could not add the task.', { selector: '.godmin-toast' })).toBeInTheDocument()
	expect(screen.queryByText('Task added.')).not.toBeInTheDocument()
	expect(titleField).toHaveValue('X')
})

test('says in a toast that a contact task could not be updated', async () => {
	server.use(
		graphql.mutation('UpdateTask', () =>
			HttpResponse.json({ data: null, errors: [{ message: 'internal error' }] }),
		),
	)
	renderAt(`/contacts/${contactID}`)
	await screen.findByRole('list', { name: 'Contact tasks' })

	const row = screen.getByRole('listitem', { name: 'Call her back' })
	await userEvent.click(within(row).getByRole('button', { name: 'Postpone' }))

	expect(await screen.findByText('Could not update the task.', { selector: '.godmin-toast' })).toBeInTheDocument()
	expect(screen.queryByText(movedToast(tomorrow))).not.toBeInTheDocument()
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

	const queryClient = renderAt(`/contacts/${contactID}`)

	await waitFor(() => expect(queryClient.getQueryData(sessionQueryKey)).toBeNull())
})

test('leaves the list alone when completing a contact task fails', async () => {
	server.use(
		graphql.mutation('UpdateTask', () =>
			HttpResponse.json({ data: null, errors: [{ message: 'internal error' }] }),
		),
	)
	renderAt(`/contacts/${contactID}`)
	await screen.findByRole('list', { name: 'Contact tasks' })

	const row = screen.getByRole('listitem', { name: 'Call her back' })
	await userEvent.click(within(row).getByRole('checkbox', { name: 'Complete' }))

	expect(await screen.findByText('Could not update the task.', { selector: '.godmin-toast' })).toBeInTheDocument()
	expect(screen.getByText('Call her back')).toBeInTheDocument()
})
