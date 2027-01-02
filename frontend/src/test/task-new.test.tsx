// SPDX-License-Identifier: AGPL-3.0-or-later

import { HttpResponse, graphql, server } from '@alphone/frontend-sdk/testing'
import { getAnnouncement } from '@gopherium/godmin/testing'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test } from 'vitest'

import { sessionQueryKey } from '@gopherium/react-auth'
import { createAppRouter } from '../router'
import { gate } from './gate'
import { compactClasses, renderAt, renderWithRouterAt } from './render'

const createdID = '0198c000-0000-7000-8000-000000000301'
const contactID = '0198c000-0000-7000-8000-000000000302'

/** The words the server answers a task with no title with. */
const emptyTitleMessage = 'task: empty title'

/** The answer the server gives a task with no title. */
const emptyTitleAnswer = {
	data: null,
	errors: [{ message: emptyTitleMessage, extensions: { code: 'VALIDATION', reason: 'task_title_required' } }],
}

// today is computed independently of the screen's own date helper.
const today = new Date().toLocaleDateString('en-CA')

let createdTaskInputs: Record<string, unknown>[] = []
let searches: string[] = []

function contactSearchPage(contactRows: [string, string][]) {
	return {
		__typename: 'ContactConnection',
		edges: contactRows.map(([id, name]) => ({
			__typename: 'ContactEdge',
			node: { __typename: 'Contact', id, name, createdAt: '2026-07-06T10:00:00Z' },
			cursor: id,
		})),
		pageInfo: { __typename: 'PageInfo', hasNextPage: false, endCursor: null },
	}
}

beforeEach(() => {
	createdTaskInputs = []
	searches = []
	server.use(
		graphql.mutation('CreateTask', ({ variables }) => {
			const input = variables.input as Record<string, unknown>
			createdTaskInputs.push({
				title: input.title,
				due_on: input.dueOn,
				priority: input.priority,
				...('dueTime' in input ? { due_time: input.dueTime } : {}),
				...(input.contactId === undefined ? {} : { contact_id: input.contactId }),
			})
			return HttpResponse.json({
				data: {
					createTask: {
						__typename: 'CreateTaskPayload',
						task: {
							__typename: 'Task',
							id: createdID,
							title: String(input.title),
							status: 'open',
							priority: Number(input.priority ?? 0),
							dueOn: String(input.dueOn),
							dueTime: typeof input.dueTime === 'string' ? input.dueTime : null,
						},
						replay: false,
					},
				},
			})
		}),
		graphql.query('TaskDetail', () =>
			HttpResponse.json({
				data: {
					task: {
						__typename: 'Task',
						id: createdID,
						title: String(createdTaskInputs.at(-1)?.title ?? 'Order more boxes'),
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
		graphql.query('Contacts', ({ variables }) => {
			const searchText = (variables.q as string | null) ?? ''
			searches.push(searchText)
			if (searchText === '') {
				return HttpResponse.json({ data: { contacts: contactSearchPage([]) } })
			}
			return HttpResponse.json({
				data: { contacts: contactSearchPage([[contactID, 'Maria Perez']]) },
			})
		}),
	)
})

test('offers the new task form from the day list', async () => {
	renderAt('/tasks')

	await userEvent.click(await screen.findByRole('link', { name: 'Add Task' }))

	expect(await screen.findByRole('heading', { name: 'Add Task' })).toBeInTheDocument()
})

test('starts the form on the day being viewed', async () => {
	renderAt('/tasks/new?date=2026-08-10')

	expect(await screen.findByLabelText('Due date (Required)')).toHaveValue('2026-08-10')
})

test('starts the form on today when no day is given', async () => {
	renderAt('/tasks/new')

	expect(await screen.findByLabelText('Due date (Required)')).toHaveValue(today)
})

test('leads the breadcrumb back to the day being viewed', async () => {
	const { router } = renderWithRouterAt('/tasks/new?date=2026-08-10')
	const breadcrumbs = await screen.findByRole('navigation', { name: 'Breadcrumbs' })
	const tasksLink = within(breadcrumbs).getByRole('link', { name: 'Tasks' })

	expect(tasksLink).toHaveAttribute('href', '/tasks?date=2026-08-10')
	expect(tasksLink).not.toHaveAttribute('aria-current')
	await userEvent.click(tasksLink)

	expect(await screen.findByRole('heading', { level: 1, name: 'Tasks' })).toBeInTheDocument()
	expect(router.state.location.search).toEqual({ date: '2026-08-10' })
})

test('sets Create task last in the title box of the bar, compact, naming the form of the task fields', async () => {
	renderAt('/tasks/new')

	const createButton = await screen.findByRole('button', { name: 'Create task' })
	const titleBox = createButton.closest('.godmin-bar__box') as HTMLElement
	expect(titleBox).not.toBeNull()
	expect(within(titleBox).getAllByRole('button').at(-1)).toBe(createButton)
	expect([...createButton.classList]).toEqual(expect.arrayContaining(compactClasses()))
	const taskForm = screen.getByLabelText('Title (Required)').closest('form') as HTMLFormElement
	expect(createButton).toHaveAttribute('type', 'submit')
	expect(createButton).toHaveAttribute('form', taskForm.id)
	for (const label of ['Due date (Required)', 'Time', 'Priority', 'Link a contact']) {
		expect(taskForm).toContainElement(screen.getByLabelText(label))
	}
})

test('creates a task and opens its detail', async () => {
	renderAt('/tasks/new')
	await userEvent.type(await screen.findByLabelText('Title (Required)'), 'Order more boxes')

	await userEvent.click(screen.getByRole('button', { name: 'Create task' }))

	await waitFor(() => expect(createdTaskInputs).toHaveLength(1))
	expect(createdTaskInputs[0]).toMatchObject({ title: 'Order more boxes', due_on: today, priority: 0 })
	expect(
		await screen.findByRole('heading', { name: 'Order more boxes' }),
	).toBeInTheDocument()
	expect(screen.getByText('Task added.')).toBeInTheDocument()
})

test('creates a task on a day chosen in the form', async () => {
	renderAt('/tasks/new')
	await userEvent.type(await screen.findByLabelText('Title (Required)'), 'Order more boxes')

	const dueDateField = screen.getByLabelText('Due date (Required)')
	await userEvent.clear(dueDateField)
	await userEvent.type(dueDateField, '2026-09-01')
	await userEvent.click(screen.getByRole('button', { name: 'Create task' }))

	await waitFor(() => expect(createdTaskInputs).toHaveLength(1))
	expect(createdTaskInputs[0]).toMatchObject({ due_on: '2026-09-01' })
})

test('starts the Time field empty, next to the due date', async () => {
	renderAt('/tasks/new')

	const timeField = await screen.findByLabelText('Time')
	expect(timeField).toHaveValue('')
	expect(timeField).toHaveAttribute('type', 'time')
	expect(
		screen.getByLabelText('Due date (Required)').compareDocumentPosition(timeField) & Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy()
	expect(
		timeField.compareDocumentPosition(screen.getByLabelText('Priority')) & Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy()
})

test('creates a task at the time chosen in the form', async () => {
	renderAt('/tasks/new')
	await userEvent.type(await screen.findByLabelText('Title (Required)'), 'Order more boxes')

	await userEvent.type(screen.getByLabelText('Time'), '09:30')
	await userEvent.click(screen.getByRole('button', { name: 'Create task' }))

	await waitFor(() => expect(createdTaskInputs).toHaveLength(1))
	expect(createdTaskInputs[0]).toMatchObject({ title: 'Order more boxes', due_on: today, due_time: '09:30' })
})

test('creates a task with no time when the Time field stays empty', async () => {
	renderAt('/tasks/new')
	await userEvent.type(await screen.findByLabelText('Title (Required)'), 'Order more boxes')

	await userEvent.click(screen.getByRole('button', { name: 'Create task' }))

	await waitFor(() => expect(createdTaskInputs).toHaveLength(1))
	expect(createdTaskInputs[0]).not.toHaveProperty('due_time')
})

test('creates a task with no time once the reader empties the Time field', async () => {
	renderAt('/tasks/new')
	await userEvent.type(await screen.findByLabelText('Title (Required)'), 'Order more boxes')
	const timeField = screen.getByLabelText('Time')
	await userEvent.type(timeField, '09:30')

	await userEvent.clear(timeField)
	await userEvent.click(screen.getByRole('button', { name: 'Create task' }))

	await waitFor(() => expect(createdTaskInputs).toHaveLength(1))
	expect(createdTaskInputs[0]).not.toHaveProperty('due_time')
})

test('creates a task with a raised priority', async () => {
	renderAt('/tasks/new')
	await userEvent.type(await screen.findByLabelText('Title (Required)'), 'Order more boxes')

	await userEvent.click(screen.getByLabelText('Priority'))
	await userEvent.click(await screen.findByRole('option', { name: 'High' }))
	await userEvent.click(screen.getByRole('button', { name: 'Create task' }))

	await waitFor(() => expect(createdTaskInputs).toHaveLength(1))
	expect(createdTaskInputs[0]).toMatchObject({ priority: 1 })
})

test('links the new task to a contact found by search', async () => {
	renderAt('/tasks/new')
	await userEvent.type(await screen.findByLabelText('Title (Required)'), 'Call her back')

	await userEvent.type(screen.getByLabelText('Link a contact'), 'maria')
	await userEvent.click(await screen.findByRole('button', { name: 'Maria Perez' }))
	await userEvent.click(screen.getByRole('button', { name: 'Create task' }))

	await waitFor(() => expect(createdTaskInputs).toHaveLength(1))
	expect(createdTaskInputs[0]).toMatchObject({ contact_id: contactID })
})

/**
 * Serves the contact the address names by its name.
 * @param contact - The contact the query answers, or null when none is found.
 * @returns The contacts the query was asked for.
 */
function serveContactName(contact: { id: string; name: string } | null) {
	const askedContactIds: string[] = []
	server.use(
		graphql.query('ContactName', ({ variables }) => {
			askedContactIds.push(String(variables.id))
			return HttpResponse.json({
				data: { contact: contact === null ? null : { __typename: 'Contact', ...contact } },
			})
		}),
	)
	return askedContactIds
}

test('links the new task to the contact the address names', async () => {
	const askedContactIds = serveContactName({ id: contactID, name: 'Maria Perez' })
	renderAt(`/tasks/new?contactId=${contactID}`)
	await userEvent.type(await screen.findByLabelText('Title (Required)'), 'Call her back')

	expect(await screen.findByRole('button', { name: 'Remove Maria Perez' })).toBeInTheDocument()
	expect(screen.queryByLabelText('Link a contact')).not.toBeInTheDocument()
	await userEvent.click(screen.getByRole('button', { name: 'Create task' }))

	await waitFor(() => expect(createdTaskInputs).toHaveLength(1))
	expect(createdTaskInputs[0]).toMatchObject({ contact_id: contactID })
	expect(askedContactIds).toEqual([contactID])
})

test('keeps Create task off until the contact the address names is found', async () => {
	server.use(graphql.query('ContactName', () => new Promise(() => {})))
	renderAt(`/tasks/new?contactId=${contactID}`)

	await userEvent.type(await screen.findByLabelText('Title (Required)'), 'Call her back')

	expect(screen.getByRole('button', { name: 'Create task' })).toHaveAttribute('aria-disabled', 'true')
})

test('lets the reader drop the contact the address names and pick another', async () => {
	serveContactName({ id: '0198c000-0000-7000-8000-000000000303', name: 'Ana Lopez' })
	renderAt('/tasks/new?contactId=0198c000-0000-7000-8000-000000000303')
	await userEvent.type(await screen.findByLabelText('Title (Required)'), 'Call her back')

	await userEvent.click(await screen.findByRole('button', { name: 'Remove Ana Lopez' }))
	await userEvent.type(screen.getByLabelText('Link a contact'), 'maria')
	await userEvent.click(await screen.findByRole('button', { name: 'Maria Perez' }))
	await userEvent.click(screen.getByRole('button', { name: 'Create task' }))

	await waitFor(() => expect(createdTaskInputs).toHaveLength(1))
	expect(createdTaskInputs[0]).toMatchObject({ contact_id: contactID })
})

test('offers the contact search when the contact the address names is gone', async () => {
	const askedContactIds = serveContactName(null)
	renderAt(`/tasks/new?contactId=${contactID}`)

	await waitFor(() => expect(askedContactIds).toEqual([contactID]))
	expect(await screen.findByLabelText('Link a contact')).toBeInTheDocument()
	expect(screen.queryByRole('button', { name: /^Remove / })).not.toBeInTheDocument()
})

test('asks for no contact when the address names none', async () => {
	const askedContactIds = serveContactName({ id: contactID, name: 'Maria Perez' })
	renderAt('/tasks/new')

	await screen.findByLabelText('Link a contact')
	expect(askedContactIds).toEqual([])
})

test('keeps in the new task address only a day and a contact written as text', () => {
	const { validateSearch } = createAppRouter().routesById['/tasks/new'].options

	const kept = (validateSearch as (raw: Record<string, unknown>) => unknown)({
		date: '2026-08-10',
		contactId: contactID,
		tab: 'other',
	})
	const dropped = (validateSearch as (raw: Record<string, unknown>) => unknown)({ date: 7, contactId: 302 })

	expect(kept).toEqual({ date: '2026-08-10', contactId: contactID })
	expect(dropped).toEqual({})
})

test('drops a linked contact before creating', async () => {
	renderAt('/tasks/new')
	await userEvent.type(await screen.findByLabelText('Title (Required)'), 'Call her back')
	await userEvent.type(screen.getByLabelText('Link a contact'), 'maria')
	await userEvent.click(await screen.findByRole('button', { name: 'Maria Perez' }))

	await userEvent.click(screen.getByRole('button', { name: 'Remove Maria Perez' }))
	await userEvent.click(screen.getByRole('button', { name: 'Create task' }))

	await waitFor(() => expect(createdTaskInputs).toHaveLength(1))
	expect(createdTaskInputs[0].contact_id).toBeUndefined()
})

test('waits for the contact search to settle', async () => {
	renderAt('/tasks/new')

	await userEvent.type(await screen.findByLabelText('Link a contact'), 'maria')

	await screen.findByRole('button', { name: 'Maria Perez' })
	expect(searches).toContain('maria')
	expect(searches).not.toContain('m')
	expect(searches).not.toContain('ma')
})

test('says when a contact search finds nobody', async () => {
	server.use(
		graphql.query('Contacts', () =>
			HttpResponse.json({ data: { contacts: contactSearchPage([]) } }),
		),
	)
	renderAt('/tasks/new')

	await userEvent.type(await screen.findByLabelText('Link a contact'), 'zz')

	expect(await screen.findByText('No contacts found.')).toBeInTheDocument()
})

test('leaves Create task on before a title is typed', async () => {
	renderAt('/tasks/new')

	expect(await screen.findByRole('button', { name: 'Create task' })).not.toHaveAttribute('aria-disabled', 'true')
})

test('marks Title and Due date as required in their labels', async () => {
	renderAt('/tasks/new')

	expect(await screen.findByLabelText('Title (Required)')).toBeRequired()
	expect(screen.getByLabelText('Due date (Required)')).toBeRequired()
})

test('shows the words under an empty Title once Create task is pressed, and sends nothing', async () => {
	renderAt('/tasks/new')
	const titleField = await screen.findByLabelText('Title (Required)')
	expect(titleField).toHaveAccessibleDescription('')

	await userEvent.click(screen.getByRole('button', { name: 'Create task' }))

	await waitFor(() => expect(titleField).toHaveAccessibleDescription('A task needs a title.'))
	expect(titleField).toHaveFocus()
	expect(screen.getByLabelText('Due date (Required)')).toHaveAccessibleDescription('')
	expect(createdTaskInputs).toEqual([])
})

test('shows the words under an empty Due date once Create task is pressed, and sends nothing', async () => {
	renderAt('/tasks/new')
	await userEvent.type(await screen.findByLabelText('Title (Required)'), 'Order more boxes')
	const dueDateField = screen.getByLabelText('Due date (Required)')

	await userEvent.clear(dueDateField)
	await userEvent.click(screen.getByRole('button', { name: 'Create task' }))

	await waitFor(() => expect(dueDateField).toHaveAccessibleDescription('A task needs a due date.'))
	expect(dueDateField).toHaveFocus()
	expect(createdTaskInputs).toEqual([])
})

test('shows under Title what the server says about it, with the focus there, until the reader edits it', async () => {
	server.use(graphql.mutation('CreateTask', () => HttpResponse.json(emptyTitleAnswer)))
	renderAt('/tasks/new')
	const titleField = await screen.findByLabelText('Title (Required)')

	await userEvent.type(titleField, 'X')
	await userEvent.click(screen.getByRole('button', { name: 'Create task' }))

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
	renderAt('/tasks/new')
	const titleField = await screen.findByLabelText('Title (Required)')

	await userEvent.type(titleField, 'X')
	await userEvent.click(screen.getByRole('button', { name: 'Create task' }))

	await screen.findByText(emptyTitleMessage)
	expect(titleField).toHaveFocus()
	await waitFor(() => expect(getAnnouncement('assertive')).toContain(emptyTitleMessage))
})

test('says in a toast that the task could not be created when the failure is about no field', async () => {
	server.use(
		graphql.mutation('CreateTask', () =>
			HttpResponse.json({ data: null, errors: [{ message: 'internal error' }] }),
		),
	)
	renderAt('/tasks/new')
	const titleField = await screen.findByLabelText('Title (Required)')

	await userEvent.type(titleField, 'X')
	await userEvent.click(screen.getByRole('button', { name: 'Create task' }))

	expect(await screen.findByText('Could not create the task.', { selector: '.godmin-toast' })).toBeInTheDocument()
	expect(screen.queryByText('Task added.')).not.toBeInTheDocument()
	expect(titleField).toHaveValue('X')
	expect(screen.getByRole('button', { name: 'Create task' })).not.toHaveAttribute('aria-disabled', 'true')
})

test('says in a toast what the server says about anything but the title', async () => {
	server.use(
		graphql.mutation('CreateTask', () =>
			HttpResponse.json({
				data: null,
				errors: [
					{ message: 'task: invalid priority', extensions: { code: 'VALIDATION', reason: 'task_priority_unknown' } },
				],
			}),
		),
	)
	renderAt('/tasks/new')
	const titleField = await screen.findByLabelText('Title (Required)')

	await userEvent.type(titleField, 'X')
	await userEvent.click(screen.getByRole('button', { name: 'Create task' }))

	expect(
		await screen.findByText('Could not create the task. task: invalid priority', { selector: '.godmin-toast' }),
	).toBeInTheDocument()
	expect(titleField).toBeValid()
})

test('says in a toast what the server said about a title the reader has changed since', async () => {
	const createAnswerGate = gate()
	server.use(
		graphql.mutation('CreateTask', async () => {
			await createAnswerGate.held
			return HttpResponse.json(emptyTitleAnswer)
		}),
	)
	renderAt('/tasks/new')
	const titleField = await screen.findByLabelText('Title (Required)')
	await userEvent.type(titleField, 'X')
	await userEvent.click(screen.getByRole('button', { name: 'Create task' }))

	await userEvent.type(titleField, 'Y')
	createAnswerGate.release()

	expect(
		await screen.findByText(`Could not create the task. ${emptyTitleMessage}`, { selector: '.godmin-toast' }),
	).toBeInTheDocument()
	expect(titleField).toBeValid()
})

test('drops the session when creation is unauthorized', async () => {
	server.use(
		graphql.mutation('CreateTask', () =>
			HttpResponse.json({
				data: null,
				errors: [{ message: 'no session', extensions: { code: 'UNAUTHENTICATED' } }],
			}),
		),
	)
	const queryClient = renderAt('/tasks/new')

	await userEvent.type(await screen.findByLabelText('Title (Required)'), 'X')
	await userEvent.click(screen.getByRole('button', { name: 'Create task' }))

	await waitFor(() => expect(queryClient.getQueryData(sessionQueryKey)).toBeNull())
})

test('drops the session when the contact search is unauthorized', async () => {
	server.use(
		graphql.query('Contacts', () =>
			HttpResponse.json({
				data: null,
				errors: [{ message: 'no session', extensions: { code: 'UNAUTHENTICATED' } }],
			}),
		),
	)
	const queryClient = renderAt('/tasks/new')

	await userEvent.type(await screen.findByLabelText('Link a contact'), 'maria')

	await waitFor(() => expect(queryClient.getQueryData(sessionQueryKey)).toBeNull())
})
