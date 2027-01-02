// SPDX-License-Identifier: AGPL-3.0-or-later

import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { gql } from 'urql'
import { expect, test, vi } from 'vitest'

import { GraphProvider } from '../GraphProvider'
import { createGraphClient } from '../graph'
import { HttpResponse, graphql, server } from '../testing'
import { useOffsetPages } from '../useOffsetPages'
import { rowsOf, titles, waitForAnsweredReads } from './taskPages'
import type { TaskNode } from './taskPages'

/** TaskPageData is the document of the task page query. */
interface TaskPageData {
	taskPage: { items: TaskNode[]; total: number } | null
}

/** TaskPageVariables are the variables the task page query takes. */
interface TaskPageVariables {
	status?: string
	limit?: number
	offset?: number | null
}

/** taskPageQuery reads one page of tasks from an offset. */
const taskPageQuery = gql<TaskPageData, TaskPageVariables>`
	query TaskPage($status: String, $limit: Int, $offset: Int) {
		taskPage(status: $status, limit: $limit, offset: $offset) {
			items {
				id
				title
			}
			total
		}
	}
`

/** HookProps are the variables and the pause flag a test gives the hook. */
interface HookProps {
	variables: Omit<TaskPageVariables, 'offset'>
	pause?: boolean
}

/**
 * Returns the answer to a task page read.
 * @param rows - The rows the page lists.
 * @param total - The count of rows the whole list holds.
 * @returns The answer body.
 */
function taskPageAnswer(rows: TaskNode[], total: number) {
	const items = rows.map((row) => ({ __typename: 'Task', ...row }))
	return { data: { taskPage: { __typename: 'TaskPage', items, total } } }
}

/** TaskServer is the offset of each read so far beside the switch that fails every read past the first page. */
interface TaskServer {
	offsets: (number | null | undefined)[]
	isFailingLaterPages: boolean
}

/**
 * Answers the task page query from the offset it names, or from the top when it names none.
 * @param rowsOfStatus - Returns the rows the server lists for a status when it answers.
 * @returns The offsets read so far beside the switch that fails every read past the first page.
 */
function serveTasksByOffset(rowsOfStatus: (status: string | undefined) => TaskNode[]): TaskServer {
	const taskServer: TaskServer = { offsets: [], isFailingLaterPages: false }
	server.use(
		graphql.query<TaskPageData, TaskPageVariables>('TaskPage', ({ variables }) => {
			taskServer.offsets.push(variables.offset)
			const start = variables.offset ?? 0
			if (taskServer.isFailingLaterPages && start > 0) {
				return HttpResponse.json({ data: null, errors: [{ message: 'boom' }] })
			}
			const rows = rowsOfStatus(variables.status)
			return HttpResponse.json(taskPageAnswer(rows.slice(start, start + Number(variables.limit)), rows.length))
		}),
	)
	return taskServer
}

/**
 * Renders the hook inside a graph client of its own, recording the titles each commit shows.
 * @param initialProps - The variables and the pause flag of the first render.
 * @returns The rendered hook, its graph client and the titles of each commit.
 */
function renderOffsetPages(initialProps: HookProps) {
	const graph = createGraphClient({ onSessionExpired: vi.fn(), keys: { TaskPage: () => null } })
	const titlesPerCommit: string[][] = []
	const hook = renderHook(
		(props: HookProps) => {
			const pages = useOffsetPages({
				query: taskPageQuery,
				variables: props.variables,
				select: (data) => data.taskPage,
				pause: props.pause,
			})
			titlesPerCommit.push(titles(pages.rows))
			return pages
		},
		{
			initialProps,
			wrapper: function Wrapper({ children }: { children: ReactNode }) {
				return <GraphProvider graph={graph}>{children}</GraphProvider>
			},
		},
	)
	return { ...hook, graph, titlesPerCommit }
}

/**
 * Renders the hook on pages of two and loads the second page.
 * @returns The rendered hook, its graph client and the titles of each commit.
 */
async function renderTwoPages() {
	const hook = renderOffsetPages({ variables: { limit: 2 } })
	await waitFor(() => expect(hook.result.current.hasNextPage).toBe(true))
	const firstPageRowCount = hook.result.current.rows.length
	await hook.result.current.fetchNextPage()
	await waitFor(() => expect(hook.result.current.rows.length).toBeGreaterThan(firstPageRowCount))
	return hook
}

test('lists the first page, sending no offset with it', async () => {
	const taskServer = serveTasksByOffset(() => rowsOf('Call the supplier', 'Send the quote'))

	const { result } = renderOffsetPages({ variables: { limit: 2 } })

	expect(result.current.isPending).toBe(true)
	await waitFor(() => expect(titles(result.current.rows)).toEqual(['Call the supplier', 'Send the quote']))
	expect(result.current.isPending).toBe(false)
	expect(result.current.hasNextPage).toBe(false)
	expect(result.current.data?.taskPage?.total).toBe(2)
	expect(taskServer.offsets).toEqual([undefined])
})

test('reads the first page again with the page after it, then offers no more at the end', async () => {
	const taskServer = serveTasksByOffset(() => rowsOf('Call the supplier', 'Send the quote', 'Book the courier'))

	const { result } = await renderTwoPages()

	expect(titles(result.current.rows)).toEqual(['Call the supplier', 'Send the quote', 'Book the courier'])
	expect(result.current.hasNextPage).toBe(false)
	expect(taskServer.offsets).toEqual([undefined, null, 2])
})

test('hands the screen the document of the first page a load more reads again', async () => {
	let listed = rowsOf('Call the supplier', 'Send the quote', 'Book the courier')
	serveTasksByOffset(() => listed)
	const { result } = renderOffsetPages({ variables: { limit: 2 } })
	await waitFor(() => expect(result.current.data?.taskPage?.total).toBe(3))

	listed = [...rowsOf('Approve the pricing'), ...listed]
	await result.current.fetchNextPage()

	await waitFor(() => expect(result.current.data?.taskPage?.total).toBe(4))
})

test('goes on after the rows the server answered when it answers fewer than the page asked for', async () => {
	const rows = rowsOf('Call the supplier', 'Send the quote', 'Book the courier')
	const offsets: (number | null | undefined)[] = []
	server.use(
		graphql.query<TaskPageData, TaskPageVariables>('TaskPage', ({ variables }) => {
			offsets.push(variables.offset)
			const start = variables.offset ?? 0
			return HttpResponse.json(taskPageAnswer(rows.slice(start, start + 1), rows.length))
		}),
	)
	const { result } = await renderTwoPages()

	await result.current.fetchNextPage()

	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(rows)))
	expect(result.current.hasNextPage).toBe(false)
	expect(offsets).toEqual([undefined, null, 1, 2])
})

test('reads every loaded page again after a refetch and shows them all at once', async () => {
	let listed = rowsOf('Call the supplier', 'Send the quote', 'Book the courier')
	serveTasksByOffset(() => listed)
	const { result, graph, titlesPerCommit } = await renderTwoPages()
	const titlesBefore = titles(listed)
	const commitCount = titlesPerCommit.length

	listed = [...rowsOf('Approve the pricing'), ...listed]
	graph.refetch(['TaskPage'])

	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(listed)))
	expect(result.current.hasNextPage).toBe(false)
	for (const titlesShown of titlesPerCommit.slice(commitCount)) {
		expect([titlesBefore, titles(listed)]).toContainEqual(titlesShown)
	}
})

test('lists a row once when a new row at the top repeats it on the next page, and goes on past both', async () => {
	let listed = rowsOf('Call it', 'Send it', 'Book it', 'File it', 'Chase it', 'Pay it', 'Quote it')
	const taskServer = serveTasksByOffset(() => listed)
	const { result } = await renderTwoPages()

	listed = [...rowsOf('Approve it'), ...listed]
	await result.current.fetchNextPage()
	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(listed.slice(1, 6))))
	await result.current.fetchNextPage()

	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(listed.slice(1))))
	expect(taskServer.offsets).toEqual([undefined, null, 2, 4, 6])
	expect(result.current.hasNextPage).toBe(false)
})

test('ends the list on an empty page when rows left it since the page before', async () => {
	let listed = rowsOf('Call the supplier', 'Send the quote', 'Book the courier')
	server.use(
		graphql.query<TaskPageData, TaskPageVariables>('TaskPage', ({ variables }) => {
			const start = variables.offset ?? 0
			return HttpResponse.json(taskPageAnswer(listed.slice(start, start + 1), 3))
		}),
	)
	const { result } = await renderTwoPages()
	expect(result.current.hasNextPage).toBe(true)

	listed = listed.slice(0, 2)
	await result.current.fetchNextPage()

	await waitFor(() => expect(result.current.hasNextPage).toBe(false))
	expect(titles(result.current.rows)).toEqual(['Call the supplier', 'Send the quote'])
})

test('keeps the rows and reports the failure when the next page cannot be loaded', async () => {
	const taskServer = serveTasksByOffset(() => rowsOf('Call the supplier', 'Send the quote', 'Book the courier'))
	taskServer.isFailingLaterPages = true
	const { result } = renderOffsetPages({ variables: { limit: 2 } })
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))

	await result.current.fetchNextPage()

	await waitFor(() => expect(result.current.isError).toBe(true))
	expect(titles(result.current.rows)).toEqual(['Call the supplier', 'Send the quote'])
	expect(result.current.hasNextPage).toBe(true)
})

test('reports a second failure as a new one, with none while the page is read again', async () => {
	const taskServer = serveTasksByOffset(() => rowsOf('Call the supplier', 'Send the quote', 'Book the courier'))
	taskServer.isFailingLaterPages = true
	const { result } = renderOffsetPages({ variables: { limit: 2 } })
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	await result.current.fetchNextPage()
	await waitFor(() => expect(result.current.isError).toBe(true))

	act(() => void result.current.fetchNextPage())

	expect(result.current.isFetchingNextPage).toBe(true)
	expect(result.current.isError).toBe(false)
	await waitFor(() => expect(result.current.isError).toBe(true))
	expect(result.current.isFetchingNextPage).toBe(false)
})

test('starts from the first page again when the variables change', async () => {
	const taskServer = serveTasksByOffset((status) =>
		status === 'done' ? rowsOf('Pay the invoice') : rowsOf('Call the supplier', 'Send the quote', 'Book the courier'),
	)
	const { result, rerender } = await renderTwoPages()

	rerender({ variables: { limit: 2, status: 'done' } })

	await waitFor(() => expect(titles(result.current.rows)).toEqual(['Pay the invoice']))
	expect(result.current.hasNextPage).toBe(false)
	expect(taskServer.offsets.at(-1)).toBeUndefined()
})

test('reads nothing while paused, then its loaded pages again when a refetch came meanwhile', async () => {
	let listed = rowsOf('Call the supplier', 'Send the quote', 'Book the courier')
	const taskServer = serveTasksByOffset(() => listed)
	const { result, rerender, graph } = await renderTwoPages()
	rerender({ variables: { limit: 2 }, pause: true })
	const readCountWhenPaused = taskServer.offsets.length

	listed = rowsOf('Call the supplier', 'Send the quote', 'File the report')
	graph.refetch(['TaskPage'])
	await waitForAnsweredReads()
	expect(taskServer.offsets).toHaveLength(readCountWhenPaused)

	rerender({ variables: { limit: 2 }, pause: false })
	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(listed)))
})

test('lists nothing when the document holds no page', async () => {
	server.use(graphql.query('TaskPage', () => HttpResponse.json({ data: { taskPage: null } })))

	const { result } = renderOffsetPages({ variables: { limit: 2 } })

	await waitFor(() => expect(result.current.isPending).toBe(false))
	expect(result.current.rows).toEqual([])
	expect(result.current.hasNextPage).toBe(false)
	expect(result.current.isError).toBe(false)
})
