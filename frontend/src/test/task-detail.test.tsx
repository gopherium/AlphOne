// SPDX-License-Identifier: AGPL-3.0-or-later

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

import { HttpResponse, graphql, server } from '@alphone/frontend-sdk/testing'
import { getAnnouncement } from '@gopherium/godmin/testing'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, onTestFinished, test } from 'vitest'

import { sessionQueryKey } from '@gopherium/react-auth'
import { gate } from './gate'
import { buttonClasses, compactClasses, renderAt, renderWithRouterAt } from './render'

const taskID = '0198c000-0000-7000-8000-000000000201'
const contactID = '0198c000-0000-7000-8000-000000000202'

/** The words the server answers a task with no title with. */
const emptyTitleMessage = 'task: empty title'

/** The answer the server gives a task with no title. */
const emptyTitleAnswer = {
	data: null,
	errors: [{ message: emptyTitleMessage, extensions: { code: 'VALIDATION', reason: 'task_title_required' } }],
}

/** The answer the server gives a write it cannot finish, naming no field. */
const internalErrorAnswer = { data: null, errors: [{ message: 'internal error' }] }

/** godminStyles is the stylesheet godmin ships. */
const godminStyles = readFileSync(createRequire(import.meta.url).resolve('@gopherium/godmin/base.css'), 'utf8')

/**
 * Returns the breadcrumb that leads to the task list.
 * @returns The link.
 */
async function tasksBreadcrumb() {
	const breadcrumbs = await screen.findByRole('navigation', { name: 'Breadcrumbs' })
	return within(breadcrumbs).getByRole('link', { name: 'Tasks' })
}

/** The rule godmin ships for a title beside breadcrumbs in the bar. */
const TITLE_RULE = /\.godmin-bar__box-trail > \.godmin-page__breadcrumbs \.godmin-page__title \{[^}]*\}/

/**
 * Applies the rule godmin ships for a title beside breadcrumbs in the bar until the test finishes.
 */
function applyTitleRule() {
	const style = document.createElement('style')
	style.textContent = TITLE_RULE.exec(godminStyles)?.[0] ?? ''
	document.head.append(style)
	onTestFinished(() => style.remove())
}

/**
 * Opens the More options menu of the task and presses one of its items.
 * @param itemName - The name of the item.
 */
async function pressMoreOption(itemName: string) {
	await userEvent.click(await screen.findByRole('button', { name: 'More options' }))
	await userEvent.click(await screen.findByRole('menuitem', { name: itemName }))
}

/** Returns the stored task as the node the mocked server answers. */
function taskDetail() {
	return {
		__typename: 'Task',
		id: String(storedTask.id),
		title: String(storedTask.title),
		status: String(storedTask.status),
		priority: Number(storedTask.priority),
		dueOn: String(storedTask.due_on),
		dueTime: storedTask.due_time === null ? null : String(storedTask.due_time),
		contactId: storedTask.contact_id === null ? null : String(storedTask.contact_id),
		contact:
			storedTask.contact_id === null
				? null
				: { __typename: 'Contact', id: String(storedTask.contact_id), name: 'Maria Perez' },
	}
}

let storedTask: Record<string, unknown>
let taskChanges: Record<string, unknown>[] = []

beforeEach(() => {
	taskChanges = []
	storedTask = {
		id: taskID,
		contact_id: null,
		title: 'Call the supplier',
		status: 'open',
		priority: 0,
		due_on: '2026-08-10',
		due_time: null,
	}
	server.use(
		graphql.query('TaskDetail', () => HttpResponse.json({ data: { task: taskDetail() } })),
		graphql.mutation('UpdateTask', ({ variables }) => {
			const input = variables.input as Record<string, unknown>
			const changes = {
				...(input.title === undefined ? {} : { title: input.title }),
				...(input.dueOn === undefined ? {} : { due_on: input.dueOn }),
				...('dueTime' in input ? { due_time: input.dueTime } : {}),
				...(input.status === undefined ? {} : { status: input.status }),
				...(input.priority === undefined ? {} : { priority: input.priority }),
			}
			taskChanges.push(changes)
			storedTask = { ...storedTask, ...changes }
			return HttpResponse.json({ data: { updateTask: taskDetail() } })
		}),

	)
})

test('keeps the page chrome while the task is on its way', async () => {
	server.use(graphql.query('TaskDetail', () => new Promise(() => {})))
	renderAt(`/tasks/${taskID}`)

	expect(await screen.findByRole('heading', { level: 1, name: 'Task' })).toBeInTheDocument()
	const status = screen.getByRole('status')
	expect(status).toHaveTextContent('Loading task…')
	expect(status.closest('.godmin-loading-screen')).not.toBeNull()
})

test('leads the breadcrumb to the list while the task is on its way', async () => {
	server.use(graphql.query('TaskDetail', () => new Promise(() => {})))
	const { router } = renderWithRouterAt(`/tasks/${taskID}`)
	const tasksLink = await tasksBreadcrumb()

	expect(tasksLink).toHaveAttribute('href', '/tasks')
	expect(tasksLink).not.toHaveAttribute('aria-current')
	await userEvent.click(tasksLink)

	await waitFor(() => expect(router.state.location.pathname).toBe('/tasks'))
})

test('leads the breadcrumb back to the day of the task', async () => {
	const { router } = renderWithRouterAt(`/tasks/${taskID}`)
	await screen.findByRole('heading', { level: 1, name: 'Call the supplier' })
	const tasksLink = await tasksBreadcrumb()

	expect(tasksLink).toHaveAttribute('href', '/tasks?date=2026-08-10')
	expect(tasksLink).not.toHaveAttribute('aria-current')
	await userEvent.click(tasksLink)

	expect(await screen.findByRole('heading', { level: 1, name: 'Tasks' })).toBeInTheDocument()
	expect(router.state.location.search).toEqual({ date: '2026-08-10' })
})

test('keeps a long task title on one line beside the breadcrumb, ending in an ellipsis', async () => {
	const title = 'Call the supplier about every late delivery of boxes, labels and tape this quarter'
	storedTask = { ...storedTask, title }
	applyTitleRule()
	renderAt(`/tasks/${taskID}`)

	const heading = await screen.findByRole('heading', { level: 1, name: title })

	expect(heading).toHaveStyle({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' })
})

test('shows the task with its due date and priority', async () => {
	renderAt(`/tasks/${taskID}`)

	expect(await screen.findByRole('heading', { name: 'Call the supplier' })).toBeInTheDocument()
	expect(screen.getByLabelText('Title (Required)')).toHaveValue('Call the supplier')
	expect(screen.getByLabelText('Due date (Required)')).toHaveValue('2026-08-10')
	expect(screen.getByLabelText('Priority')).toHaveTextContent('Normal')
})

test(
	'sets Save in the title box of the bar, then More options, both compact, with Save naming the form of the task fields',
	async () => {
		renderAt(`/tasks/${taskID}`)
		await screen.findByRole('heading', { level: 1, name: 'Call the supplier' })

		const moreOptionsButton = screen.getByRole('button', { name: 'More options' })
		const saveButton = screen.getByRole('button', { name: 'Save changes' })
		const titleBox = saveButton.closest('.godmin-bar__box') as HTMLElement
		expect(titleBox).not.toBeNull()
		expect(within(titleBox).getAllByRole('button').slice(-2)).toEqual([saveButton, moreOptionsButton])
		expect([...moreOptionsButton.classList]).toEqual(
			expect.arrayContaining(buttonClasses('minimal', 'compact', 'neutral')),
		)
		expect([...saveButton.classList]).toEqual(expect.arrayContaining(compactClasses()))
		const taskForm = screen.getByLabelText('Title (Required)').closest('form') as HTMLFormElement
		expect(saveButton).toHaveAttribute('type', 'submit')
		expect(saveButton).toHaveAttribute('form', taskForm.id)
		for (const label of ['Due date (Required)', 'Time', 'Priority']) {
			expect(taskForm).toContainElement(screen.getByLabelText(label))
		}
	},
)

test('reads Save changes on the Save of a task', async () => {
	renderAt(`/tasks/${taskID}`)
	const taskForm = (await screen.findByLabelText('Title (Required)')).closest('form') as HTMLFormElement

	expect(screen.getByRole('button', { name: 'Save changes' })).toHaveAttribute('form', taskForm.id)
})

test('says Saving changes to a screen reader while the task saves', async () => {
	server.use(graphql.mutation('UpdateTask', () => new Promise(() => {})))
	renderAt(`/tasks/${taskID}`)
	const taskForm = (await screen.findByLabelText('Title (Required)')).closest('form') as HTMLFormElement
	const saveButton = screen.getAllByRole('button').find((button) => button.getAttribute('form') === taskForm.id)

	await userEvent.click(saveButton as HTMLElement)

	await waitFor(() => expect(getAnnouncement()).toContain('Saving changes'))
})

test('shows an unmapped priority as normal', async () => {
	storedTask = { ...storedTask, priority: 5 }

	renderAt(`/tasks/${taskID}`)

	expect(await screen.findByLabelText('Priority')).toHaveTextContent('Normal')
})

test('renames a task', async () => {
	renderAt(`/tasks/${taskID}`)
	const titleField = await screen.findByLabelText('Title (Required)')

	await userEvent.clear(titleField)
	await userEvent.type(titleField, 'Call the supplier back')
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

	await waitFor(() => expect(taskChanges).toHaveLength(1))
	expect(taskChanges[0]).toMatchObject({ title: 'Call the supplier back' })
	expect(
		await screen.findByRole('heading', { name: 'Call the supplier back' }),
	).toBeInTheDocument()
	expect(screen.getByText('Task saved.')).toBeInTheDocument()
})

test('reschedules a task from the date field', async () => {
	renderAt(`/tasks/${taskID}`)
	const dueDateField = await screen.findByLabelText('Due date (Required)')

	await userEvent.clear(dueDateField)
	await userEvent.type(dueDateField, '2026-08-20')
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

	await waitFor(() => expect(taskChanges).toHaveLength(1))
	expect(taskChanges[0]).toMatchObject({ due_on: '2026-08-20' })
})

test('marks Title and Due date as required in their labels', async () => {
	renderAt(`/tasks/${taskID}`)

	expect(await screen.findByLabelText('Title (Required)')).toBeRequired()
	expect(screen.getByLabelText('Due date (Required)')).toBeRequired()
})

test(
	'leaves Save changes on while the title is empty, and shows the words under Title once it is pressed',
	async () => {
		renderAt(`/tasks/${taskID}`)
		const titleField = await screen.findByLabelText('Title (Required)')
		const saveButton = screen.getByRole('button', { name: 'Save changes' })

		await userEvent.clear(titleField)

		expect(saveButton).not.toHaveAttribute('aria-disabled', 'true')
		expect(titleField).toHaveAccessibleDescription('')

		await userEvent.click(saveButton)

		await waitFor(() => expect(titleField).toHaveAccessibleDescription('A task needs a title.'))
		expect(titleField).toHaveFocus()
		expect(screen.getByLabelText('Due date (Required)')).toHaveAccessibleDescription('')
		expect(taskChanges).toEqual([])
	},
)

test('shows the words under an empty Due date once Save changes is pressed, and sends nothing', async () => {
	renderAt(`/tasks/${taskID}`)
	const dueDateField = await screen.findByLabelText('Due date (Required)')

	await userEvent.clear(dueDateField)
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

	await waitFor(() => expect(dueDateField).toHaveAccessibleDescription('A task needs a due date.'))
	expect(dueDateField).toHaveFocus()
	expect(taskChanges).toEqual([])
})

test('shows the time of a task in the Time field next to the due date', async () => {
	storedTask = { ...storedTask, due_time: '09:30' }

	renderAt(`/tasks/${taskID}`)

	const timeField = await screen.findByLabelText('Time')
	expect(timeField).toHaveValue('09:30')
	expect(timeField).toHaveAttribute('type', 'time')
	const dueDateField = screen.getByLabelText('Due date (Required)')
	expect(dueDateField.compareDocumentPosition(timeField) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
	expect(
		timeField.compareDocumentPosition(screen.getByLabelText('Priority')) & Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy()
})

test('leaves the Time field empty on a task with no time', async () => {
	renderAt(`/tasks/${taskID}`)

	expect(await screen.findByLabelText('Time')).toHaveValue('')
})

test('sets a time on a task that had none', async () => {
	renderAt(`/tasks/${taskID}`)

	await userEvent.type(await screen.findByLabelText('Time'), '14:15')
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

	await waitFor(() => expect(taskChanges).toHaveLength(1))
	expect(taskChanges[0]).toMatchObject({ due_time: '14:15' })
	expect(await screen.findByText('Task saved.')).toBeInTheDocument()
})

test('changes the time of a task', async () => {
	storedTask = { ...storedTask, due_time: '09:30' }
	renderAt(`/tasks/${taskID}`)
	const timeField = await screen.findByLabelText('Time')

	await userEvent.clear(timeField)
	await userEvent.type(timeField, '11:00')
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

	await waitFor(() => expect(taskChanges).toHaveLength(1))
	expect(taskChanges[0]).toMatchObject({ due_time: '11:00' })
})

test('clears the time of a task the reader empties, sending a null time', async () => {
	storedTask = { ...storedTask, due_time: '09:30' }
	renderAt(`/tasks/${taskID}`)

	await userEvent.clear(await screen.findByLabelText('Time'))
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

	await waitFor(() => expect(taskChanges).toHaveLength(1))
	expect(taskChanges[0]).toHaveProperty('due_time', null)
	await waitFor(() => expect(screen.getByLabelText('Time')).toHaveValue(''))
})

test('keeps the time of a task a save leaves alone', async () => {
	storedTask = { ...storedTask, due_time: '09:30' }
	renderAt(`/tasks/${taskID}`)
	const titleField = await screen.findByLabelText('Title (Required)')

	await userEvent.type(titleField, ' back')
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

	await waitFor(() => expect(taskChanges).toHaveLength(1))
	expect(taskChanges[0]).toMatchObject({ title: 'Call the supplier back', due_time: '09:30' })
})

test('sends no time for a task that had none when the field stays empty', async () => {
	renderAt(`/tasks/${taskID}`)
	const titleField = await screen.findByLabelText('Title (Required)')

	await userEvent.type(titleField, ' back')
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

	await waitFor(() => expect(taskChanges).toHaveLength(1))
	expect(taskChanges[0]).not.toHaveProperty('due_time')
})

test('shows a time changed elsewhere once the task is read again', async () => {
	storedTask = { ...storedTask, due_time: '09:30' }
	renderAt(`/tasks/${taskID}`)
	expect(await screen.findByLabelText('Time')).toHaveValue('09:30')
	storedTask = { ...storedTask, due_time: '11:00' }

	await pressMoreOption('Complete')

	await waitFor(() => expect(screen.getByLabelText('Time')).toHaveValue('11:00'))
})

test('raises the priority of a task', async () => {
	renderAt(`/tasks/${taskID}`)

	await userEvent.click(await screen.findByLabelText('Priority'))
	await userEvent.click(await screen.findByRole('option', { name: 'High' }))
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

	await waitFor(() => expect(taskChanges).toHaveLength(1))
	expect(taskChanges[0]).toMatchObject({ priority: 1 })
})

test('completes and reopens a task from its detail', async () => {
	renderAt(`/tasks/${taskID}`)

	await pressMoreOption('Complete')

	await waitFor(() => expect(taskChanges).toHaveLength(1))
	expect(taskChanges[0]).toMatchObject({ status: 'done' })
	expect(await screen.findByText('Task completed.')).toBeInTheDocument()

	await pressMoreOption('Reopen')

	await waitFor(() => expect(taskChanges).toHaveLength(2))
	expect(taskChanges[1]).toMatchObject({ status: 'open' })
	expect(await screen.findByText('Task reopened.')).toBeInTheDocument()
	expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument()
})

test('turns Complete off in the menu while the task completes, so a second press sends nothing', async () => {
	const updateAnswerGate = gate()
	server.use(graphql.mutation('UpdateTask', () => updateAnswerGate.held))
	renderAt(`/tasks/${taskID}`)
	await pressMoreOption('Complete')

	await pressMoreOption('Complete')

	expect(screen.getByRole('menuitem', { name: 'Complete' })).toHaveAttribute('aria-disabled', 'true')
	updateAnswerGate.release()
	expect(await screen.findByText('Task completed.')).toBeInTheDocument()
	expect(taskChanges).toHaveLength(1)
})

test('links a task to the contact it belongs to', async () => {
	storedTask = { ...storedTask, contact_id: contactID }

	renderAt(`/tasks/${taskID}`)

	const link = await screen.findByRole('link', { name: 'Maria Perez' })
	expect(link).toHaveAttribute('href', `/contacts/${contactID}`)
})

test('shows no contact link for an unlinked task', async () => {
	renderAt(`/tasks/${taskID}`)

	await screen.findByRole('heading', { name: 'Call the supplier' })
	expect(screen.queryByRole('link', { name: 'Maria Perez' })).not.toBeInTheDocument()
})

test('reaches the detail from the day list', async () => {
	server.use(
		graphql.query('DayTasks', ({ variables }) =>
			HttpResponse.json({
				data: {
					tasks: {
						__typename: 'TaskConnection',
						edges: variables.status === 'open'
							? [{
								__typename: 'TaskEdge',
								node: {
									__typename: 'Task',
									id: taskID,
									title: 'Call the supplier',
									status: 'open',
									priority: 0,
									dueOn: '2026-08-10',
									dueTime: null,
									contact: null,
								},
								cursor: taskID,
							}]
							: [],
						pageInfo: { __typename: 'PageInfo', hasNextPage: false, endCursor: null },
					},
				},
			}),
		),
	)
	renderAt('/tasks')

	await userEvent.click(await screen.findByRole('link', { name: 'Call the supplier' }))

	expect(
		await screen.findByRole('heading', { name: 'Call the supplier' }),
	).toBeInTheDocument()
})

test('reports when the task cannot be loaded', async () => {
	server.use(
		graphql.query('TaskDetail', () =>
			HttpResponse.json({
				data: { task: null },
				errors: [{ message: 'task: not found', extensions: { code: 'NOT_FOUND' } }],
			}),
		),
	)

	renderAt(`/tasks/${taskID}`)

	expect(await screen.findByRole('alert')).toHaveTextContent(
		'The task could not be loaded.',
	)
	expect(screen.getByRole('heading', { level: 1, name: 'Task' })).toBeInTheDocument()
	expect(await tasksBreadcrumb()).toHaveAttribute('href', '/tasks')
})

test('shows under Title what the server says about it, with the focus there, until the reader edits it', async () => {
	server.use(graphql.mutation('UpdateTask', () => HttpResponse.json(emptyTitleAnswer)))
	renderAt(`/tasks/${taskID}`)
	const titleField = await screen.findByLabelText('Title (Required)')

	await userEvent.type(titleField, ' back')
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

	await screen.findByText(emptyTitleMessage)
	expect(titleField).toHaveAccessibleDescription(emptyTitleMessage)
	expect(titleField).toHaveFocus()
	expect(document.querySelector('.godmin-toast')).toBeNull()

	await userEvent.type(titleField, ' soon')

	await waitFor(() => expect(screen.queryByText(emptyTitleMessage)).not.toBeInTheDocument())
	expect(titleField).toBeValid()
})

test('says aloud what the server said about the title as the focus moves there', async () => {
	server.use(graphql.mutation('UpdateTask', () => HttpResponse.json(emptyTitleAnswer)))
	renderAt(`/tasks/${taskID}`)
	const titleField = await screen.findByLabelText('Title (Required)')

	await userEvent.type(titleField, ' back')
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

	await screen.findByText(emptyTitleMessage)
	expect(titleField).toHaveFocus()
	await waitFor(() => expect(getAnnouncement('assertive')).toContain(emptyTitleMessage))
})

test('shows nothing when a title the server turned down before a save is typed again', async () => {
	server.use(
		graphql.mutation('UpdateTask', ({ variables }) =>
			(variables.input as { title?: string }).title === 'Call the supplier back'
				? HttpResponse.json(emptyTitleAnswer)
				: undefined,
		),
	)
	renderAt(`/tasks/${taskID}`)
	const titleField = await screen.findByLabelText('Title (Required)')
	await userEvent.type(titleField, ' back')
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
	await screen.findByText(emptyTitleMessage)
	await userEvent.clear(titleField)
	await userEvent.type(titleField, 'Call the supplier')
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
	await screen.findByText('Task saved.')

	await userEvent.type(titleField, ' back')

	expect(titleField).toHaveValue('Call the supplier back')
	expect(titleField).toBeValid()
	expect(screen.queryByText(emptyTitleMessage)).not.toBeInTheDocument()
})

test('says in a toast that the task could not be saved when the failure is about no field', async () => {
	let saveCount = 0
	server.use(
		graphql.mutation('UpdateTask', () => {
			saveCount += 1
			return HttpResponse.json(internalErrorAnswer)
		}),
	)
	renderAt(`/tasks/${taskID}`)
	const titleField = await screen.findByLabelText('Title (Required)')

	await userEvent.type(titleField, ' back')
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

	expect(await screen.findByText('Could not save the task.', { selector: '.godmin-toast' })).toBeInTheDocument()
	expect(screen.queryByText('Task saved.')).not.toBeInTheDocument()
	expect(titleField).toHaveValue('Call the supplier back')
	expect(screen.getByRole('button', { name: 'Save changes' })).not.toHaveAttribute('aria-disabled', 'true')

	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

	await waitFor(() => expect(saveCount).toBe(2))
})

test('says in a toast what the server says about anything but the title', async () => {
	server.use(
		graphql.mutation('UpdateTask', () =>
			HttpResponse.json({
				data: null,
				errors: [
					{ message: 'task: invalid priority', extensions: { code: 'VALIDATION', reason: 'task_priority_unknown' } },
				],
			}),
		),
	)
	renderAt(`/tasks/${taskID}`)
	const titleField = await screen.findByLabelText('Title (Required)')

	await userEvent.type(titleField, ' back')
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

	expect(
		await screen.findByText('Could not save the task. task: invalid priority', { selector: '.godmin-toast' }),
	).toBeInTheDocument()
	expect(titleField).toBeValid()
})

test('says in a toast what the server said about a title the reader has changed since', async () => {
	const saveAnswerGate = gate()
	server.use(
		graphql.mutation('UpdateTask', async () => {
			await saveAnswerGate.held
			return HttpResponse.json(emptyTitleAnswer)
		}),
	)
	renderAt(`/tasks/${taskID}`)
	const titleField = await screen.findByLabelText('Title (Required)')
	await userEvent.type(titleField, ' back')
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

	await userEvent.type(titleField, ' soon')
	saveAnswerGate.release()

	expect(
		await screen.findByText(`Could not save the task. ${emptyTitleMessage}`, { selector: '.godmin-toast' }),
	).toBeInTheDocument()
	expect(titleField).toBeValid()
})

test('says in a toast when completing from the detail fails', async () => {
	server.use(graphql.mutation('UpdateTask', () => HttpResponse.json(internalErrorAnswer)))
	renderAt(`/tasks/${taskID}`)

	await pressMoreOption('Complete')

	expect(await screen.findByText('Could not save the task.', { selector: '.godmin-toast' })).toBeInTheDocument()
	expect(screen.queryByText('Task completed.')).not.toBeInTheDocument()
})

test('says in a toast when reopening from the detail fails', async () => {
	storedTask = { ...storedTask, status: 'done' }
	server.use(graphql.mutation('UpdateTask', () => HttpResponse.json(internalErrorAnswer)))
	renderAt(`/tasks/${taskID}`)

	await pressMoreOption('Reopen')

	expect(await screen.findByText('Could not save the task.', { selector: '.godmin-toast' })).toBeInTheDocument()
	expect(screen.queryByText('Task reopened.')).not.toBeInTheDocument()
})

test('keeps a failed Complete in a toast, whatever field the server names', async () => {
	server.use(graphql.mutation('UpdateTask', () => HttpResponse.json(emptyTitleAnswer)))
	renderAt(`/tasks/${taskID}`)

	await pressMoreOption('Complete')

	expect(
		await screen.findByText(`Could not save the task. ${emptyTitleMessage}`, { selector: '.godmin-toast' }),
	).toBeInTheDocument()
	expect(screen.getByLabelText('Title (Required)')).toBeValid()
})

test('drops the session when the task detail is unauthorized', async () => {
	server.use(
		graphql.query('TaskDetail', () =>
			HttpResponse.json({
				data: null,
				errors: [{ message: 'no session', extensions: { code: 'UNAUTHENTICATED' } }],
			}),
		),
	)

	const queryClient = renderAt(`/tasks/${taskID}`)

	await waitFor(() => expect(queryClient.getQueryData(sessionQueryKey)).toBeNull())
})
