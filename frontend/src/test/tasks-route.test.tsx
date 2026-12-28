// SPDX-License-Identifier: AGPL-3.0-or-later

import { chevronDown, rememberFormatLocale } from '@alphone/frontend-sdk'
import { HttpResponse, graphql, http, server, textClasses } from '@alphone/frontend-sdk/testing'
import { getAnnouncement } from '@gopherium/godmin/testing'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test } from 'vitest'

import { sessionQueryKey } from '@gopherium/react-auth'
import { configureAppErrorText } from '../i18n/errors'
import { gate } from './gate'
import { busyClasses, buttonClasses, buttonLinkClasses, compactClasses, liveStream, renderAt } from './render'
import {
	addedToast,
	callID,
	contactID,
	dayTasks,
	doneID,
	dueLabel,
	linkedContact,
	localDate,
	movedToast,
	newTaskID,
	oldID,
	pickDueDate,
	pickHighPriority,
	pickTime,
	quoteID,
	refileID,
	taskNode,
	taskPage,
	taskRow,
	taskServer,
	today,
	tomorrow,
	yesterday,
} from './tasksScreen'
import type { TaskRow } from './tasksScreen'

/** The words the server answers a task with no title with. */
const emptyTitleMessage = 'task: empty title'

/** The answer the server gives a task with no title. */
const emptyTitleAnswer = {
	data: null,
	errors: [{ message: emptyTitleMessage, extensions: { code: 'VALIDATION', reason: 'task_title_required' } }],
}

/** tooltipWait is how long a wait lasts for a tooltip to open. */
const tooltipWait = { timeout: 3000 }

let tasks: TaskRow[] = []
let overdueTasks: TaskRow[] = []
const {
	createdTaskInputs,
	dueBeforeDates,
	listedDates,
	serveDay,
	servePerDay,
	serveRankedPages,
	taskChanges,
} = taskServer(
	() => tasks,
	() => overdueTasks,
)

beforeEach(() => {
	overdueTasks = []
	tasks = dayTasks()
	serveDay()
})

test('shows the add button busy and still refuses a second submit', async () => {
	const busyClassNames = busyClasses()
	expect(busyClassNames.length).toBeGreaterThan(0)
	server.use(graphql.mutation('CreateTask', () => new Promise(() => {})))
	renderAt('/tasks')
	await screen.findByRole('heading', { level: 2, name: 'Tasks' })
	await userEvent.type(screen.getByRole('textbox', { name: 'Task title' }), 'Call Maria Perez')

	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))

	const addTaskButton = screen.getByRole('button', { name: 'Add task' })
	await waitFor(() => {
		for (const token of busyClassNames) {
			expect([...addTaskButton.classList]).toContain(token)
		}
	})
	expect(addTaskButton).toHaveAttribute('aria-disabled', 'true')
})

test('shows a spinner while the day of tasks arrives', async () => {
	server.use(graphql.query('DayTasks', () => new Promise(() => {})))
	renderAt('/tasks')

	const status = await screen.findByRole('status')
	expect(status).toHaveTextContent('Loading tasks…')
	expect(status.closest('.godmin-loading-screen')).not.toBeNull()
})

test('serves the tasks screen at /tasks', async () => {
	renderAt('/tasks')

	expect(await screen.findByRole('heading', { name: 'Tasks' })).toBeInTheDocument()
	expect(await screen.findByText('Call the supplier')).toBeInTheDocument()
	expect(screen.getByText('Send the quote')).toBeInTheDocument()
})

test('draws every header control compact, as a WordPress page header does', async () => {
	renderAt(`/tasks?date=${tomorrow}`)

	const addTaskLink = await screen.findByRole('link', { name: 'Add Task' })
	expect([...addTaskLink.classList]).toEqual(buttonLinkClasses('solid', 'compact'))
	for (const name of ['Previous day', 'Today', 'Next day']) {
		expect([...screen.getByRole('link', { name }).classList]).toEqual(expect.arrayContaining(compactClasses()))
	}
	for (const name of ['Previous day', 'Next day']) {
		expect(screen.getByRole('link', { name })).toHaveClass('alphone-tasks__day-navigation-link')
	}
})

test('names each day arrow in a tooltip while the pointer rests on it', async () => {
	renderAt(`/tasks?date=${tomorrow}`)

	const previousDayLink = await screen.findByRole('link', { name: 'Previous day' })
	await userEvent.hover(previousDayLink)
	expect(await screen.findByText('Previous day', {}, tooltipWait)).toBeVisible()

	const nextDayLink = screen.getByRole('link', { name: 'Next day' })
	await userEvent.unhover(previousDayLink)
	await userEvent.hover(nextDayLink)
	expect(await screen.findByText('Next day', {}, tooltipWait)).toBeVisible()
})

test('links each day arrow to the day before or after the day shown', async () => {
	renderAt(`/tasks?date=${tomorrow}`)

	await screen.findByRole('heading', { name: 'Tasks' })
	expect(screen.getByRole('link', { name: 'Previous day' })).toHaveAttribute('href', `/tasks?date=${today}`)
	expect(screen.getByRole('link', { name: 'Next day' })).toHaveAttribute('href', `/tasks?date=${localDate(2)}`)
	expect(screen.queryByRole('button', { name: 'Previous day' })).not.toBeInTheDocument()
})

test('asks the backend for today', async () => {
	renderAt('/tasks')

	await screen.findByText('Call the supplier')
	expect(listedDates).toContain(today)
})

test('navigates to the tasks screen from the main menu', async () => {
	renderAt('/')

	await userEvent.click(await screen.findByRole('link', { name: 'Tasks' }))

	expect(await screen.findByRole('heading', { name: 'Tasks' })).toBeInTheDocument()
})

test('keeps done tasks out of the open list until the group is opened', async () => {
	renderAt('/tasks')
	await screen.findByText('Call the supplier')
	const openTasksList = screen.getByRole('list', { name: 'Open tasks' })

	expect(within(openTasksList).queryByText('Book the courier')).not.toBeInTheDocument()

	await userEvent.click(screen.getByRole('button', { name: 'Done (1)' }))

	expect(await screen.findByText('Book the courier')).toBeInTheDocument()
})

test('draws a chevron hidden from screen readers in the Done toggle, which says when the group is open', async () => {
	const chevronPath = render(chevronDown).container.querySelector('path')?.getAttribute('d')
	renderAt('/tasks')
	const doneToggle = await screen.findByRole('button', { name: 'Done (1)' })

	expect(doneToggle.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
	expect(doneToggle.querySelector('svg path')).toHaveAttribute('d', chevronPath)
	expect(doneToggle).toHaveAttribute('aria-expanded', 'false')

	await userEvent.click(doneToggle)

	expect(doneToggle).toHaveAttribute('aria-expanded', 'true')
})

test('completes a task and moves it into the done group', async () => {
	renderAt('/tasks')
	await screen.findByText('Call the supplier')

	const row = screen.getByRole('listitem', { name: 'Call the supplier' })
	await userEvent.click(within(row).getByRole('checkbox', { name: 'Complete' }))

	await waitFor(() =>
		expect(screen.getByRole('button', { name: 'Done (2)' })).toBeInTheDocument(),
	)
	const openTasksList = screen.getByRole('list', { name: 'Open tasks' })
	expect(within(openTasksList).queryByText('Call the supplier')).not.toBeInTheDocument()
	expect(screen.getByText('Task completed.')).toBeInTheDocument()
})

test('undoes a completion from its toast', async () => {
	renderAt('/tasks')
	await screen.findByText('Call the supplier')
	const row = screen.getByRole('listitem', { name: 'Call the supplier' })
	await userEvent.click(within(row).getByRole('checkbox', { name: 'Complete' }))
	await screen.findByText('Task completed.')

	await userEvent.click(screen.getByRole('button', { name: 'Undo' }))

	await waitFor(() => expect(taskChanges).toHaveLength(2))
	expect(taskChanges[1]).toEqual({ id: callID, body: { status: 'open', due_on: undefined } })
	await waitFor(() => {
		const openTasksList = screen.getByRole('list', { name: 'Open tasks' })
		expect(within(openTasksList).getByText('Call the supplier')).toBeInTheDocument()
	})
})

test('reopens a done task', async () => {
	renderAt('/tasks')
	await screen.findByText('Call the supplier')
	await userEvent.click(screen.getByRole('button', { name: 'Done (1)' }))

	const row = await screen.findByRole('listitem', { name: 'Book the courier' })
	await userEvent.click(within(row).getByRole('checkbox', { name: 'Reopen' }))

	await waitFor(() => {
		const openTasksList = screen.getByRole('list', { name: 'Open tasks' })
		expect(within(openTasksList).getByText('Book the courier')).toBeInTheDocument()
	})
	expect(screen.getByText('Task reopened.')).toBeInTheDocument()
})

test('undoes a reopen from its toast', async () => {
	renderAt('/tasks')
	await screen.findByText('Call the supplier')
	await userEvent.click(screen.getByRole('button', { name: 'Done (1)' }))
	const row = await screen.findByRole('listitem', { name: 'Book the courier' })
	await userEvent.click(within(row).getByRole('checkbox', { name: 'Reopen' }))
	await screen.findByText('Task reopened.')

	await userEvent.click(screen.getByRole('button', { name: 'Undo' }))

	await waitFor(() => expect(taskChanges).toHaveLength(2))
	expect(taskChanges[1]).toEqual({ id: doneID, body: { status: 'done', due_on: undefined } })
})

test('says in a toast that undoing a completion failed', async () => {
	renderAt('/tasks')
	await screen.findByText('Call the supplier')
	const row = screen.getByRole('listitem', { name: 'Call the supplier' })
	await userEvent.click(within(row).getByRole('checkbox', { name: 'Complete' }))
	await screen.findByText('Task completed.')
	server.use(
		graphql.mutation('UpdateTask', () =>
			HttpResponse.json({ data: null, errors: [{ message: 'internal error' }] }),
		),
	)

	await userEvent.click(screen.getByRole('button', { name: 'Undo' }))

	expect(await screen.findByText('Could not update the task.', { selector: '.godmin-toast' })).toBeInTheDocument()
})

test('says in a toast that undoing a postpone failed', async () => {
	renderAt('/tasks')
	await screen.findByText('Call the supplier')
	const row = screen.getByRole('listitem', { name: 'Call the supplier' })
	await userEvent.click(within(row).getByRole('button', { name: 'Postpone' }))
	await screen.findByText(movedToast(tomorrow))
	server.use(
		graphql.mutation('UpdateTask', () =>
			HttpResponse.json({ data: null, errors: [{ message: 'internal error' }] }),
		),
	)

	await userEvent.click(screen.getByRole('button', { name: 'Undo' }))

	expect(await screen.findByText('Could not update the task.', { selector: '.godmin-toast' })).toBeInTheDocument()
})

test('marks a raised priority on the row', async () => {
	tasks = [taskRow(callID, 'Call the supplier', 'open', 1)]

	renderAt('/tasks')

	const row = await screen.findByRole('listitem', { name: 'Call the supplier' })
	expect(within(row).getByText('High')).toBeInTheDocument()
})

test('opens the linked contact from its name after the task title', async () => {
	tasks = [{ ...taskRow(callID, 'Call the supplier'), contact: linkedContact }]
	server.use(
		graphql.query('ContactDetail', () =>
			HttpResponse.json({
				data: {
					contact: {
						__typename: 'Contact',
						...linkedContact,
						createdAt: '2026-07-06T10:00:00Z',
						identities: [],
						tasks: taskPage([]),
					},
				},
			}),
		),
	)
	renderAt('/tasks')
	const row = await screen.findByRole('listitem', { name: 'Call the supplier' })

	const contactLink = within(row).getByRole('link', { name: 'Maria Perez' })
	expect(contactLink).toHaveAttribute('href', `/contacts/${contactID}`)
	await userEvent.click(contactLink)

	expect(await screen.findByRole('heading', { level: 2, name: 'Maria Perez' })).toBeInTheDocument()
})

test('shows the contact name only on a task linked to a contact', async () => {
	tasks = [{ ...taskRow(callID, 'Call the supplier'), contact: linkedContact }, taskRow(quoteID, 'Send the quote')]

	renderAt('/tasks')

	const rowWithContact = await screen.findByRole('listitem', { name: 'Call the supplier' })
	expect(within(rowWithContact).getByRole('link', { name: 'Maria Perez' })).toBeInTheDocument()
	const rowWithoutContact = screen.getByRole('listitem', { name: 'Send the quote' })
	expect(within(rowWithoutContact).getAllByRole('link')).toHaveLength(1)
	expect(within(rowWithoutContact).getByRole('link', { name: 'Send the quote' })).toBeInTheDocument()
})

test('sets the contact name right after the task title, as a small quiet button with the person icon', async () => {
	const smallSizeClasses = buttonClasses('solid', 'small').filter((token) => !buttonClasses('solid').includes(token))
	const minimalVariantClasses = buttonClasses('minimal', 'small').filter(
		(token) => !buttonClasses('solid', 'small').includes(token),
	)
	tasks = [{ ...taskRow(callID, 'Call the supplier'), contact: linkedContact }]

	renderAt('/tasks')

	const row = await screen.findByRole('listitem', { name: 'Call the supplier' })
	const titleLink = within(row).getByRole('link', { name: 'Call the supplier' })
	const contactLink = within(row).getByRole('link', { name: 'Maria Perez' })
	const titleCell = row.querySelector('.alphone-tasks__title')
	expect(titleCell).toContainElement(titleLink)
	expect(titleCell).toContainElement(contactLink)
	expect(titleLink).toHaveClass('alphone-tasks__title-link')
	expect(titleLink).not.toContainElement(contactLink)
	expect(titleLink.compareDocumentPosition(contactLink) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
	expect(smallSizeClasses.length).toBeGreaterThan(0)
	expect(minimalVariantClasses.length).toBeGreaterThan(0)
	expect([...contactLink.classList]).toEqual(expect.arrayContaining([...smallSizeClasses, ...minimalVariantClasses]))
	expect(contactLink).toHaveClass('alphone-tasks__open-contact')
	expect(contactLink.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
	expect(contactLink.querySelector('svg')?.compareDocumentPosition(within(contactLink).getByText('Maria Perez'))).toBe(
		Node.DOCUMENT_POSITION_FOLLOWING,
	)
})

test('writes the contact name in a part that keeps a long name on one line', async () => {
	tasks = [{ ...taskRow(callID, 'Call the supplier'), contact: linkedContact }]

	renderAt('/tasks')

	const row = await screen.findByRole('listitem', { name: 'Call the supplier' })
	const contactLink = within(row).getByRole('link', { name: 'Maria Perez' })
	expect(within(contactLink).getByText('Maria Perez')).toHaveClass('alphone-tasks__contact-name')
})

test('shows the contact name on overdue work linked to a contact', async () => {
	overdueTasks = [{ ...taskRow(oldID, 'Chase the invoice'), due_on: yesterday, contact: linkedContact }]

	renderAt('/tasks')

	const row = await screen.findByRole('listitem', { name: 'Chase the invoice' })
	expect(within(row).getByRole('link', { name: 'Maria Perez' })).toHaveAttribute(
		'href',
		`/contacts/${contactID}`,
	)
})

test('adds a task from the quick add field', async () => {
	renderAt('/tasks')
	await screen.findByText('Call the supplier')

	await userEvent.type(
		screen.getByRole('textbox', { name: 'Task title' }),
		'Order more boxes',
	)
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))

	expect(await screen.findByText('Order more boxes')).toBeInTheDocument()
	expect(screen.getByRole('textbox', { name: 'Task title' })).toHaveValue('')
	expect(screen.getByText('Task added.')).toBeInTheDocument()
})

test('starts the quick add on the day shown at normal priority', async () => {
	renderAt(`/tasks?date=${tomorrow}`)
	await screen.findByText('Call the supplier')

	expect(screen.getByLabelText('Due date')).toHaveValue(tomorrow)
	expect(screen.getByLabelText('Priority')).toHaveTextContent('Normal')
})

test('names the quick add fields as the Add Task screen does', async () => {
	renderAt('/tasks')
	await screen.findByText('Call the supplier')

	expect(screen.getByText('Due date', { selector: 'label' })).toBeInTheDocument()
	expect(screen.getByText('Time', { selector: 'label' })).toBeInTheDocument()
	expect(screen.getByText('Priority', { selector: 'label' })).toBeInTheDocument()
})

test('adds a task on the day shown at normal priority', async () => {
	renderAt(`/tasks?date=${tomorrow}`)
	await screen.findByText('Call the supplier')

	await userEvent.type(screen.getByRole('textbox', { name: 'Task title' }), 'Order more boxes')
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))

	await waitFor(() => expect(createdTaskInputs).toHaveLength(1))
	expect(createdTaskInputs[0]).toEqual({ title: 'Order more boxes', dueOn: tomorrow, priority: 0 })
	expect(await screen.findByText('Task added.')).toBeInTheDocument()
	expect(screen.queryByRole('button', { name: 'View' })).not.toBeInTheDocument()
})

test('adds a task on the chosen day at the chosen priority', async () => {
	servePerDay()
	renderAt('/tasks')
	await screen.findByText('Call the supplier')

	await userEvent.type(screen.getByRole('textbox', { name: 'Task title' }), 'Order more boxes')
	await pickDueDate(today)
	await pickHighPriority()
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))

	await waitFor(() => expect(createdTaskInputs).toHaveLength(1))
	expect(createdTaskInputs[0]).toEqual({ title: 'Order more boxes', dueOn: today, priority: 1 })
	const row = await screen.findByRole('listitem', { name: 'Order more boxes' })
	expect(within(row).getByText('High')).toBeInTheDocument()
})

test('names the day a task was added for, keeps it out of the day shown and opens its day from the toast', async () => {
	servePerDay()
	renderAt('/tasks')
	await screen.findByText('Call the supplier')
	await userEvent.click(screen.getByRole('link', { name: 'Next day' }))
	await screen.findByText('Nothing due today')
	await userEvent.click(await screen.findByRole('link', { name: 'Today' }))
	await screen.findByText('Call the supplier')

	await userEvent.type(screen.getByRole('textbox', { name: 'Task title' }), 'Order more boxes')
	await pickDueDate(tomorrow)
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))

	expect(await screen.findByText(addedToast(tomorrow))).toBeInTheDocument()
	expect(screen.queryByText('Task added.')).not.toBeInTheDocument()
	const openTasksList = screen.getByRole('list', { name: 'Open tasks' })
	expect(within(openTasksList).queryByText('Order more boxes')).not.toBeInTheDocument()

	await userEvent.click(screen.getByRole('button', { name: 'View' }))

	expect(await screen.findByRole('listitem', { name: 'Order more boxes' })).toBeInTheDocument()
	expect(screen.getByRole('link', { name: 'Today' })).toBeInTheDocument()
})

test('returns focus to the task title after an add', async () => {
	renderAt('/tasks')
	await screen.findByText('Call the supplier')
	const titleField = screen.getByRole('textbox', { name: 'Task title' })

	await userEvent.type(titleField, 'Order more boxes')
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))

	await waitFor(() => expect(createdTaskInputs).toHaveLength(1))
	await waitFor(() => expect(titleField).toHaveFocus())
})

test('confirms an add that lands after the screen was left', async () => {
	const addAnswerGate = gate()
	server.use(
		graphql.mutation('CreateTask', async ({ variables }) => {
			await addAnswerGate.held
			const input = variables.input as { title: string; dueOn: string }
			const row = { ...taskRow(newTaskID, input.title), due_on: input.dueOn }
			return HttpResponse.json({
				data: { createTask: { __typename: 'CreateTaskPayload', task: taskNode(row), replay: false } },
			})
		}),
	)
	renderAt('/tasks')
	await screen.findByText('Call the supplier')

	await userEvent.type(screen.getByRole('textbox', { name: 'Task title' }), 'Order more boxes')
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))
	await userEvent.click(screen.getByRole('link', { name: 'Add Task' }))
	await screen.findByRole('heading', { level: 2, name: 'Add Task' })
	addAnswerGate.release()

	expect(await screen.findByText('Task added.')).toBeInTheDocument()
})

test('names the day of an add that lands after the day shown changed', async () => {
	servePerDay()
	const addAnswerGate = gate()
	server.use(
		graphql.mutation('CreateTask', async ({ variables }) => {
			await addAnswerGate.held
			const input = variables.input as { title: string; dueOn: string }
			const row = { ...taskRow(newTaskID, input.title), due_on: input.dueOn }
			return HttpResponse.json({
				data: { createTask: { __typename: 'CreateTaskPayload', task: taskNode(row), replay: false } },
			})
		}),
	)
	renderAt('/tasks')
	await screen.findByText('Call the supplier')

	await userEvent.type(screen.getByRole('textbox', { name: 'Task title' }), 'Order more boxes')
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))
	await userEvent.click(screen.getByRole('link', { name: 'Next day' }))
	await screen.findByText('Nothing due today')
	addAnswerGate.release()

	expect(await screen.findByText(addedToast(today))).toBeInTheDocument()
	expect(screen.queryByText('Task added.')).not.toBeInTheDocument()
	expect(screen.getByRole('button', { name: 'View' })).toBeInTheDocument()
})

test('starts the next task on the day shown at normal priority after an add', async () => {
	renderAt('/tasks')
	await screen.findByText('Call the supplier')

	await userEvent.type(screen.getByRole('textbox', { name: 'Task title' }), 'Order more boxes')
	await pickDueDate(localDate(3))
	await pickHighPriority()
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))

	await waitFor(() => expect(createdTaskInputs).toHaveLength(1))
	await waitFor(() => expect(screen.getByRole('textbox', { name: 'Task title' })).toHaveValue(''))
	expect(screen.getByLabelText('Due date')).toHaveValue(today)
	expect(screen.getByLabelText('Priority')).toHaveTextContent('Normal')
})

test('keeps a title typed while a quick add runs once the task is added', async () => {
	const addAnswerGate = gate()
	server.use(
		graphql.mutation('CreateTask', async () => {
			await addAnswerGate.held
		}),
	)
	renderAt('/tasks')
	await screen.findByText('Call the supplier')
	const titleField = screen.getByRole('textbox', { name: 'Task title' })
	await userEvent.type(titleField, 'Order more boxes')
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))

	await userEvent.clear(titleField)
	await userEvent.type(titleField, 'Call Maria Perez')
	addAnswerGate.release()

	expect(await screen.findByText('Task added.')).toBeInTheDocument()
	expect(createdTaskInputs).toEqual([expect.objectContaining({ title: 'Order more boxes' })])
	expect(titleField).toHaveValue('Call Maria Perez')
})

test('keeps a due date, a time and a priority picked while a quick add runs once the task is added', async () => {
	const addAnswerGate = gate()
	server.use(
		graphql.mutation('CreateTask', async () => {
			await addAnswerGate.held
		}),
	)
	renderAt('/tasks')
	await screen.findByText('Call the supplier')
	await userEvent.type(screen.getByRole('textbox', { name: 'Task title' }), 'Order more boxes')
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))

	await pickDueDate(localDate(3))
	await pickTime('09:30')
	await pickHighPriority()
	addAnswerGate.release()

	expect(await screen.findByText('Task added.')).toBeInTheDocument()
	expect(createdTaskInputs).toEqual([expect.objectContaining({ dueOn: today, priority: 0 })])
	expect(screen.getByLabelText('Due date')).toHaveValue(localDate(3))
	expect(screen.getByLabelText('Time')).toHaveValue('09:30')
	expect(screen.getByLabelText('Priority')).toHaveTextContent('High')
})

test('forgets a due date picked on another day once a task is added', async () => {
	renderAt('/tasks')
	await screen.findByText('Call the supplier')
	await pickDueDate(localDate(3))
	await userEvent.click(screen.getByRole('link', { name: 'Next day' }))
	await waitFor(() => expect(screen.getByLabelText('Due date')).toHaveValue(tomorrow))

	await userEvent.type(screen.getByRole('textbox', { name: 'Task title' }), 'Order more boxes')
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))
	await waitFor(() => expect(createdTaskInputs).toEqual([expect.objectContaining({ dueOn: tomorrow })]))
	await waitFor(() => expect(screen.getByRole('textbox', { name: 'Task title' })).toHaveValue(''))
	await userEvent.click(screen.getByRole('link', { name: 'Previous day' }))

	await waitFor(() => expect(screen.getByLabelText('Due date')).toHaveValue(today))
})

test('moves the quick add due date along with the day shown and keeps a typed title', async () => {
	renderAt('/tasks')
	await screen.findByText('Call the supplier')
	await userEvent.type(screen.getByRole('textbox', { name: 'Task title' }), 'Order more boxes')
	await pickDueDate(localDate(3))

	await userEvent.click(screen.getByRole('link', { name: 'Next day' }))

	await waitFor(() => expect(screen.getByLabelText('Due date')).toHaveValue(tomorrow))
	expect(screen.getByRole('textbox', { name: 'Task title' })).toHaveValue('Order more boxes')
})

test('keeps Add task off while the quick add due date is empty', async () => {
	renderAt('/tasks')
	await screen.findByText('Call the supplier')

	await userEvent.type(screen.getByRole('textbox', { name: 'Task title' }), 'Order more boxes')
	await userEvent.clear(screen.getByLabelText('Due date'))

	expect(screen.getByRole('button', { name: 'Add task' })).toHaveAttribute('aria-disabled', 'true')
})

test('does not add a task without a title', async () => {
	renderAt('/tasks')
	await screen.findByText('Call the supplier')

	expect(screen.getByRole('button', { name: 'Add task' })).toHaveAttribute(
		'aria-disabled',
		'true',
	)
})

test(
	'lays the task title, the due date, the time and the priority on one form row, and Add task under it',
	async () => {
		renderAt('/tasks')
		await screen.findByText('Call the supplier')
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

test('lets the quick add form fill its column as one row', async () => {
	renderAt('/tasks')
	await screen.findByText('Call the supplier')

	const form = screen.getByRole('textbox', { name: 'Task title' }).closest('form')
	expect(form).toHaveClass('godmin-form', 'godmin-form--inline', 'alphone-tasks__add')
})

test('gives the task title the widest share of the form row', async () => {
	renderAt('/tasks')
	await screen.findByText('Call the supplier')
	const titleField = screen.getByRole('textbox', { name: 'Task title' })
	const formRow = titleField.closest('.godmin-form__row') as Element

	expect(formRow.querySelectorAll('.godmin-form__grow')).toHaveLength(1)
	const titleGrowCell = titleField.closest('.godmin-form__grow')
	expect(titleGrowCell).not.toBeNull()
	expect(titleGrowCell?.parentElement).toBe(formRow)
})

test('names the task title with a visible label and no placeholder', async () => {
	renderAt('/tasks')
	await screen.findByText('Call the supplier')

	const label = screen.getByText('Task title', { selector: 'label' })
	expect(label.closest('[data-visually-hidden]')).toBeNull()
	expect(screen.getByRole('textbox', { name: 'Task title' })).not.toHaveAttribute('placeholder')
})

test('shows an empty state when the day has no tasks', async () => {
	server.use(
		graphql.query('DayTasks', () => HttpResponse.json({ data: { tasks: taskPage([]) } })),
	)

	renderAt('/tasks')

	expect(await screen.findByText('Nothing due today')).toBeInTheDocument()
	expect(screen.getByRole('heading', { level: 3, name: 'Nothing due today' })).toBeInTheDocument()
	expect(screen.getByText('Add a task above, or open a contact and create one from their page.')).toBeInTheDocument()
})

test('loads more tasks through the cursor', async () => {
	server.use(
		graphql.query('DayTasks', ({ variables }) =>
			HttpResponse.json({
				data: {
					tasks: variables.after
						? taskPage([taskRow(quoteID, 'Send the quote')])
						: taskPage([taskRow(callID, 'Call the supplier')], 'CUR1'),
				},
			}),
		),
	)
	renderAt('/tasks')
	await screen.findByText('Call the supplier')

	await userEvent.click(screen.getByRole('button', { name: 'Load more' }))

	expect(await screen.findByText('Send the quote')).toBeInTheDocument()
})

/**
 * Lists the given number of open routine tasks due today.
 * @param count - How many tasks to list.
 * @returns The task rows.
 */
function routineTasks(count: number) {
	return Array.from({ length: count }, (_, at) =>
		taskRow(`0198c000-0000-7000-8000-${String(1000 + at).padStart(12, '0')}`, `Routine task ${at + 1}`),
	)
}

test('shows a high task added after loading more at the top of the day', async () => {
	tasks = routineTasks(51)
	serveRankedPages()
	renderAt('/tasks')
	await screen.findByText('Routine task 1')
	await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
	await screen.findByText('Routine task 51')

	await userEvent.type(screen.getByRole('textbox', { name: 'Task title' }), 'Approve the pricing')
	await pickHighPriority()
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))

	const openTasksList = screen.getByRole('list', { name: 'Open tasks' })
	await waitFor(() => expect(within(openTasksList).getAllByRole('listitem')).toHaveLength(52))
	expect(within(openTasksList).getAllByRole('listitem')[0]).toHaveAttribute('aria-label', 'Approve the pricing')
})

test('shows open work even when finished tasks fill the first page, counting them in the format locale', async () => {
	rememberFormatLocale('es-ES-u-nu-deva')
	const doneTasks = [
		taskRow(doneID, 'Book the courier', 'done'),
		taskRow(oldID, 'File the customs form', 'done'),
	]
	server.use(
		graphql.query('DayTasks', ({ variables }) =>
			HttpResponse.json({
				data: {
					tasks: variables.status === 'open'
						? taskPage([taskRow(callID, 'Reply to the imported enquiry')])
						: taskPage(doneTasks),
				},
			}),
		),
	)

	renderAt('/tasks')

	expect(await screen.findByText('Reply to the imported enquiry')).toBeInTheDocument()
	expect(screen.getByRole('button', { name: 'Done (२)' })).toBeInTheDocument()
})

test('keeps the day usable when the done group cannot be loaded', async () => {
	server.use(
		graphql.query('DayTasks', ({ variables }) =>
			variables.status === 'done'
				? HttpResponse.json({ data: null, errors: [{ message: 'internal error' }] })
				: HttpResponse.json({
					data: { tasks: taskPage([taskRow(callID, 'Call the supplier')]) },
				}),
		),
	)

	renderAt('/tasks')

	expect(await screen.findByText('Call the supplier')).toBeInTheDocument()
	expect(screen.queryByRole('button', { name: /^Done \(/ })).not.toBeInTheDocument()
})

test('loads more done tasks through their own cursor', async () => {
	server.use(
		graphql.query('DayTasks', ({ variables }) => {
			if (variables.status !== 'done') {
				return HttpResponse.json({ data: { tasks: taskPage([]) } })
			}
			return HttpResponse.json({
				data: {
					tasks: variables.after
						? taskPage([taskRow(oldID, 'File the customs form', 'done')])
						: taskPage([taskRow(doneID, 'Book the courier', 'done')], 'D1'),
				},
			})
		}),
	)
	renderAt('/tasks')

	await userEvent.click(await screen.findByRole('button', { name: 'Done (1+)' }))
	await userEvent.click(screen.getByRole('button', { name: 'Load more done' }))

	expect(await screen.findByText('File the customs form')).toBeInTheDocument()
	expect(await screen.findByRole('button', { name: 'Done (2)' })).toBeInTheDocument()
})

test('shows a task created elsewhere when the live stream announces it', async () => {
	const eventAnnouncer = liveStream()
	renderAt('/tasks')
	await screen.findByText('Call the supplier')

	tasks = [...tasks, taskRow(newTaskID, 'Created by an automation')]
	await eventAnnouncer.announce('task.created')

	expect(await screen.findByText('Created by an automation')).toBeInTheDocument()
})

test('reports when the tasks cannot be loaded', async () => {
	server.use(
		graphql.query('DayTasks', () =>
			HttpResponse.json({ data: null, errors: [{ message: 'internal error' }] }),
		),
	)

	renderAt('/tasks')

	expect(await screen.findByRole('alert')).toHaveTextContent(
		'Tasks could not be loaded.',
	)
})

test('shows under Task title what the server says, with the focus there, until the reader edits it', async () => {
	server.use(graphql.mutation('CreateTask', () => HttpResponse.json(emptyTitleAnswer)))
	renderAt('/tasks')
	await screen.findByText('Call the supplier')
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

test('says aloud what the server said about the title as the focus moves there', async () => {
	server.use(graphql.mutation('CreateTask', () => HttpResponse.json(emptyTitleAnswer)))
	renderAt('/tasks')
	await screen.findByText('Call the supplier')
	const titleField = screen.getByRole('textbox', { name: 'Task title' })

	await userEvent.type(titleField, 'X')
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))

	await screen.findByText(emptyTitleMessage)
	expect(titleField).toHaveFocus()
	await waitFor(() => expect(getAnnouncement('assertive')).toContain(emptyTitleMessage))
})

test('shows nothing when a title the server turned down before an add is typed again', async () => {
	server.use(
		graphql.mutation('CreateTask', ({ variables }) =>
			(variables.input as { title: string }).title === 'X' ? HttpResponse.json(emptyTitleAnswer) : undefined,
		),
	)
	renderAt('/tasks')
	await screen.findByText('Call the supplier')
	const titleField = screen.getByRole('textbox', { name: 'Task title' })
	await userEvent.type(titleField, 'X')
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))
	await screen.findByText(emptyTitleMessage)
	await userEvent.clear(titleField)
	await userEvent.type(titleField, 'Call Maria Perez')
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))
	await screen.findByText('Task added.')

	await userEvent.type(titleField, 'X')

	expect(titleField).toHaveValue('X')
	expect(titleField).toBeValid()
	expect(screen.queryByText(emptyTitleMessage)).not.toBeInTheDocument()
})

test('says in a toast what the server said about a title the reader has changed since', async () => {
	const addAnswerGate = gate()
	server.use(
		graphql.mutation('CreateTask', async () => {
			await addAnswerGate.held
			return HttpResponse.json(emptyTitleAnswer)
		}),
	)
	renderAt('/tasks')
	await screen.findByText('Call the supplier')
	const titleField = screen.getByRole('textbox', { name: 'Task title' })
	await userEvent.type(titleField, 'X')
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))

	await userEvent.type(titleField, 'Y')
	addAnswerGate.release()

	expect(
		await screen.findByText(`Could not add the task. ${emptyTitleMessage}`, { selector: '.godmin-toast' }),
	).toBeInTheDocument()
	expect(titleField).toBeValid()
})

test('says in a toast that the task could not be added when the failure is about no field', async () => {
	server.use(
		graphql.mutation('CreateTask', () =>
			HttpResponse.json({ data: null, errors: [{ message: 'internal error' }] }),
		),
	)
	renderAt('/tasks')
	await screen.findByText('Call the supplier')
	const titleField = screen.getByRole('textbox', { name: 'Task title' })

	await userEvent.type(titleField, 'X')
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))

	expect(await screen.findByText('Could not add the task.', { selector: '.godmin-toast' })).toBeInTheDocument()
	expect(screen.queryByText('Task added.')).not.toBeInTheDocument()
	expect(titleField).toHaveValue('X')
	expect(screen.getByRole('button', { name: 'Add task' })).not.toHaveAttribute('aria-disabled', 'true')
})

test('tells the reader why the add was refused as a write from another site', async () => {
	configureAppErrorText()
	server.use(
		http.post('/api/graphql', async ({ request }) => {
			const { operationName } = (await request.clone().json()) as { operationName?: string }
			return operationName === 'CreateTask'
				? HttpResponse.json({ error: 'cross-origin request refused', code: 'request_cross_origin' }, { status: 403 })
				: undefined
		}),
	)
	renderAt('/tasks')
	await screen.findByText('Call the supplier')

	await userEvent.type(screen.getByRole('textbox', { name: 'Task title' }), 'X')
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))

	expect(await screen.findByText(
		'Could not add the task. '
			+ 'This request came from a page on another site, so it was refused. Open the admin on this site and try again.',
		{ selector: '.godmin-toast' },
	)).toBeInTheDocument()
})

test('says in a toast that a task could not be updated', async () => {
	server.use(
		graphql.mutation('UpdateTask', () =>
			HttpResponse.json({ data: null, errors: [{ message: 'internal error' }] }),
		),
	)
	renderAt('/tasks')
	await screen.findByText('Call the supplier')

	const row = screen.getByRole('listitem', { name: 'Call the supplier' })
	await userEvent.click(within(row).getByRole('checkbox', { name: 'Complete' }))

	expect(await screen.findByText('Could not update the task.', { selector: '.godmin-toast' })).toBeInTheDocument()
	expect(screen.queryByText('Task completed.')).not.toBeInTheDocument()
})

test('says in a toast what the server says when an update is rejected', async () => {
	server.use(
		graphql.mutation('UpdateTask', () =>
			HttpResponse.json({
				data: null,
				errors: [{ message: 'task: invalid status', extensions: { code: 'VALIDATION' } }],
			}),
		),
	)
	renderAt('/tasks')
	await screen.findByText('Call the supplier')

	const row = screen.getByRole('listitem', { name: 'Call the supplier' })
	await userEvent.click(within(row).getByRole('checkbox', { name: 'Complete' }))

	expect(
		await screen.findByText('Could not update the task. task: invalid status', { selector: '.godmin-toast' }),
	).toBeInTheDocument()
})



test('disables the row control while its update is in flight', async () => {
	const updateAnswerGate = gate()
	server.use(
		graphql.mutation('UpdateTask', async ({ variables }) => {
			await updateAnswerGate.held
			const id = String(variables.id)
			const storedRow = tasks.find((row) => row.id === id) ?? taskRow(id, 'Call the supplier')
			return HttpResponse.json({
				data: { updateTask: taskNode({ ...storedRow, status: 'done' }) },
			})
		}),
	)
	renderAt('/tasks')
	await screen.findByText('Call the supplier')
	const callRow = screen.getByRole('listitem', { name: 'Call the supplier' })

	await userEvent.click(within(callRow).getByRole('checkbox', { name: 'Complete' }))

	await waitFor(() =>
		expect(within(callRow).getByRole('checkbox', { name: 'Complete' })).toHaveAttribute(
			'aria-disabled',
			'true',
		),
	)
	const quoteRow = screen.getByRole('listitem', { name: 'Send the quote' })
	expect(within(quoteRow).getByRole('checkbox', { name: 'Complete' })).not.toHaveAttribute(
		'aria-disabled',
		'true',
	)
	updateAnswerGate.release()
})

test('lists the day named by the date search param', async () => {
	renderAt(`/tasks?date=${tomorrow}`)

	await screen.findByText('Call the supplier')
	expect(listedDates).toContain(tomorrow)
	expect(listedDates).not.toContain(today)
})

test('falls back to today when the date search param is unusable', async () => {
	renderAt('/tasks?date=not-a-date')

	await screen.findByText('Call the supplier')
	expect(listedDates).toContain(today)
})

test('walks to the next and previous day', async () => {
	server.use(
		graphql.query('DayTasks', ({ variables }) =>
			HttpResponse.json({
				data: {
					tasks: variables.status === 'open'
						? taskPage([taskRow(callID, `Work due ${String(variables.date)}`)])
						: taskPage([]),
				},
			}),
		),
	)
	renderAt(`/tasks?date=${tomorrow}`)
	await screen.findByText(`Work due ${tomorrow}`)

	await userEvent.click(screen.getByRole('link', { name: 'Next day' }))

	expect(await screen.findByText(`Work due ${localDate(2)}`)).toBeInTheDocument()

	await userEvent.click(screen.getByRole('link', { name: 'Previous day' }))

	expect(await screen.findByText(`Work due ${tomorrow}`)).toBeInTheDocument()
})

test('offers a way back to today only when looking at another day', async () => {
	renderAt('/tasks')
	await screen.findByText('Call the supplier')

	const disabledToday = screen.getByRole('button', { name: 'Today' })
	expect(disabledToday).toHaveAttribute('aria-disabled', 'true')
	expect([...disabledToday.classList]).toEqual(expect.arrayContaining(compactClasses()))
	expect(screen.queryByRole('link', { name: 'Today' })).not.toBeInTheDocument()
	await userEvent.click(disabledToday)
	expect(screen.getByText('Call the supplier')).toBeInTheDocument()

	await userEvent.click(screen.getByRole('link', { name: 'Next day' }))
	await waitFor(() => expect(listedDates).toContain(tomorrow))
	const todayLink = await screen.findByRole('link', { name: 'Today' })
	expect(screen.queryByRole('button', { name: 'Today' })).not.toBeInTheDocument()
	await userEvent.click(todayLink)

	expect(await screen.findByRole('button', { name: 'Today' })).toHaveAttribute('aria-disabled', 'true')
	expect(screen.queryByRole('link', { name: 'Today' })).not.toBeInTheDocument()
})

test('shows overdue work above the day, with its original due date', async () => {
	overdueTasks = [{ ...taskRow(oldID, 'Chase the invoice'), due_on: yesterday }]

	renderAt('/tasks')

	const row = await screen.findByRole('listitem', { name: 'Chase the invoice' })
	expect(within(row).getByText(dueLabel(yesterday))).toBeInTheDocument()
	expect(dueBeforeDates).toContain(today)
})

test('sets the overdue heading a size above the field labels', async () => {
	const largeHeadingClasses = textClasses('heading-lg')
	overdueTasks = [{ ...taskRow(oldID, 'Chase the invoice'), due_on: yesterday }]

	renderAt('/tasks')

	const heading = await screen.findByRole('heading', { level: 3, name: 'Overdue' })
	expect([...heading.classList]).toEqual(expect.arrayContaining(largeHeadingClasses))
})

test('keeps overdue work out of other days', async () => {
	overdueTasks = [{ ...taskRow(oldID, 'Chase the invoice'), due_on: yesterday }]

	renderAt(`/tasks?date=${tomorrow}`)

	await screen.findByText('Call the supplier')
	expect(screen.queryByText('Chase the invoice')).not.toBeInTheDocument()
	expect(dueBeforeDates).toHaveLength(0)
})

test('says nothing about overdue work when there is none', async () => {
	renderAt('/tasks')

	await screen.findByText('Call the supplier')
	expect(screen.queryByRole('list', { name: 'Overdue tasks' })).not.toBeInTheDocument()
})

test('pushes a task to tomorrow', async () => {
	renderAt('/tasks')
	await screen.findByText('Call the supplier')

	const row = screen.getByRole('listitem', { name: 'Call the supplier' })
	await userEvent.click(within(row).getByRole('button', { name: 'Postpone' }))

	await waitFor(() => expect(taskChanges).toHaveLength(1))
	expect(taskChanges[0]).toEqual({ id: callID, body: { due_on: tomorrow } })
	expect(await screen.findByText(movedToast(tomorrow))).toBeInTheDocument()
})

test('undoes a postpone from its toast with the day the task held', async () => {
	overdueTasks = [{ ...taskRow(oldID, 'Chase the invoice'), due_on: localDate(-5) }]
	renderAt('/tasks')
	const row = await screen.findByRole('listitem', { name: 'Chase the invoice' })
	await userEvent.click(within(row).getByRole('button', { name: 'Postpone' }))
	await screen.findByText(movedToast(tomorrow))
	await waitFor(() => expect(screen.queryByRole('listitem', { name: 'Chase the invoice' })).not.toBeInTheDocument())

	await userEvent.click(screen.getByRole('button', { name: 'Undo' }))

	await waitFor(() => {
		expect(screen.queryByRole('alert')).not.toBeInTheDocument()
		expect(screen.getByRole('listitem', { name: 'Chase the invoice' })).toBeInTheDocument()
	})
	expect(taskChanges[1]).toEqual({ id: oldID, body: { due_on: localDate(-5) } })
})

test('pushes an overdue task to tomorrow rather than to the day after it was due', async () => {
	overdueTasks = [{ ...taskRow(oldID, 'Chase the invoice'), due_on: localDate(-5) }]
	renderAt('/tasks')
	const row = await screen.findByRole('listitem', { name: 'Chase the invoice' })

	await userEvent.click(within(row).getByRole('button', { name: 'Postpone' }))

	await waitFor(() => expect(taskChanges).toHaveLength(1))
	expect(taskChanges[0]).toEqual({ id: oldID, body: { due_on: tomorrow } })
})

test('pushes a task on a future day to the day after it', async () => {
	tasks = [{ ...taskRow(callID, 'Call the supplier'), due_on: tomorrow }]
	renderAt(`/tasks?date=${tomorrow}`)
	await screen.findByText('Call the supplier')

	const row = screen.getByRole('listitem', { name: 'Call the supplier' })
	await userEvent.click(within(row).getByRole('button', { name: 'Postpone' }))

	await waitFor(() => expect(taskChanges).toHaveLength(1))
	expect(taskChanges[0]).toEqual({ id: callID, body: { due_on: localDate(2) } })
})

test('loads more overdue work through the cursor', async () => {
	server.use(
		graphql.query('OverdueTasks', ({ variables }) =>
			HttpResponse.json({
				data: {
					tasks: variables.after
						? taskPage([{ ...taskRow(refileID, 'Refile the paperwork'), due_on: yesterday }])
						: taskPage([{ ...taskRow(oldID, 'Chase the invoice'), due_on: yesterday }], 'CUR1'),
				},
			}),
		),
	)
	renderAt('/tasks')
	await screen.findByText('Chase the invoice')

	await userEvent.click(screen.getByRole('button', { name: 'Load more overdue' }))

	expect(await screen.findByText('Refile the paperwork')).toBeInTheDocument()
})

test('leaves done tasks without a push control', async () => {
	renderAt('/tasks')
	await screen.findByText('Call the supplier')
	await userEvent.click(screen.getByRole('button', { name: 'Done (1)' }))

	const row = await screen.findByRole('listitem', { name: 'Book the courier' })
	expect(within(row).queryByRole('button', { name: 'Postpone' })).not.toBeInTheDocument()
})

test('reports when overdue work cannot be loaded', async () => {
	server.use(
		graphql.query('OverdueTasks', () =>
			HttpResponse.json({ data: null, errors: [{ message: 'internal error' }] }),
		),
	)

	renderAt('/tasks')

	expect(await screen.findByRole('alert')).toHaveTextContent(
		'Overdue tasks could not be loaded.',
	)
})

test('drops the session when the overdue list is unauthorized', async () => {
	server.use(
		graphql.query('OverdueTasks', () =>
			HttpResponse.json({
				data: null,
				errors: [{ message: 'no session', extensions: { code: 'UNAUTHENTICATED' } }],
			}),
		),
	)

	const queryClient = renderAt('/tasks')

	await waitFor(() => expect(queryClient.getQueryData(sessionQueryKey)).toBeNull())
})

test('drops the session when the list is unauthorized', async () => {
	server.use(
		graphql.query('DayTasks', () =>
			HttpResponse.json({
				data: null,
				errors: [{ message: 'no session', extensions: { code: 'UNAUTHENTICATED' } }],
			}),
		),
	)

	const queryClient = renderAt('/tasks')

	await waitFor(() => expect(queryClient.getQueryData(sessionQueryKey)).toBeNull())
})

test('drops the session when adding is unauthorized', async () => {
	server.use(
		graphql.mutation('CreateTask', () =>
			HttpResponse.json({
				data: null,
				errors: [{ message: 'no session', extensions: { code: 'UNAUTHENTICATED' } }],
			}),
		),
	)
	const queryClient = renderAt('/tasks')
	await screen.findByText('Call the supplier')

	await userEvent.type(screen.getByRole('textbox', { name: 'Task title' }), 'X')
	await userEvent.click(screen.getByRole('button', { name: 'Add task' }))

	await waitFor(() => expect(queryClient.getQueryData(sessionQueryKey)).toBeNull())
})

test('drops the session when updating is unauthorized', async () => {
	server.use(
		graphql.mutation('UpdateTask', () =>
			HttpResponse.json({
				data: null,
				errors: [{ message: 'no session', extensions: { code: 'UNAUTHENTICATED' } }],
			}),
		),
	)
	const queryClient = renderAt('/tasks')
	await screen.findByText('Call the supplier')

	const row = screen.getByRole('listitem', { name: 'Call the supplier' })
	await userEvent.click(within(row).getByRole('checkbox', { name: 'Complete' }))

	await waitFor(() => expect(queryClient.getQueryData(sessionQueryKey)).toBeNull())
})

test('leaves the day alone when pushing a task fails', async () => {
	server.use(
		graphql.mutation('UpdateTask', () =>
			HttpResponse.json({ data: null, errors: [{ message: 'internal error' }] }),
		),
	)
	renderAt('/tasks')
	await screen.findByText('Call the supplier')

	const row = screen.getByRole('listitem', { name: 'Call the supplier' })
	await userEvent.click(within(row).getByRole('button', { name: 'Postpone' }))

	expect(await screen.findByText('Could not update the task.', { selector: '.godmin-toast' })).toBeInTheDocument()
	expect(screen.getByText('Call the supplier')).toBeInTheDocument()
	expect(screen.queryByText(movedToast(tomorrow))).not.toBeInTheDocument()
})
