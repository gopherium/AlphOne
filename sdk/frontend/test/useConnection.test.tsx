// SPDX-License-Identifier: AGPL-3.0-or-later

import { renderHook, waitFor } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import type { ReactNode } from 'react'
import { gql } from 'urql'
import { expect, test, vi } from 'vitest'

import { GraphProvider } from '../GraphProvider'
import { createGraphClient } from '../graph'
import type { GraphClient } from '../graph'
import { HttpResponse, delay, graphql, server } from '../testing'
import { useConnection } from '../useConnection'
import type { ConnectionPage } from '../useConnection'

const tasksQuery = gql`
	query Tasks($status: String, $first: Int, $after: String) {
		tasks(date: "2026-10-10", status: $status, first: $first, after: $after) {
			edges {
				node {
					id
					title
				}
				cursor
			}
			pageInfo {
				hasNextPage
				endCursor
			}
		}
	}
`

const renameTaskMutation = gql`
	mutation RenameTask($id: ID!, $title: String!) {
		renameTask(id: $id, title: $title) {
			id
			title
		}
	}
`

interface TaskNode {
	id: string
	title: string
}

/** Returns one page of task rows as the graph serializes it. */
function pageOf(rows: TaskNode[], hasNextPage: boolean) {
	return {
		__typename: 'TaskConnection',
		edges: rows.map((row) => ({ __typename: 'TaskEdge', node: { __typename: 'Task', ...row }, cursor: row.id })),
		pageInfo: { __typename: 'PageInfo', hasNextPage, endCursor: rows.at(-1)?.id ?? null },
	}
}

/** Answers the tasks query a page at a time after the cursor it names, recording each cursor. */
function servePaged(list: () => TaskNode[]) {
	const asked: (string | null)[] = []
	server.use(
		graphql.query('Tasks', ({ variables }) => {
			const after = (variables.after as string | null | undefined) ?? null
			asked.push(after)
			const rows = list()
			const start = after === null ? 0 : rows.findIndex((row) => row.id === after) + 1
			const end = start + Number(variables.first)
			return HttpResponse.json({ data: { tasks: pageOf(rows.slice(start, end), end < rows.length) } })
		}),
	)
	return asked
}

/** Lists the given titles as task rows keyed by their first word. */
function rowsOf(...titles: string[]): TaskNode[] {
	return titles.map((title) => ({ id: title.split(' ')[0].toLowerCase(), title }))
}

/** Renders the hook inside the given graph client. */
function renderConnection(variables: Record<string, unknown>, graph?: GraphClient) {
	const served = graph ?? createGraphClient({ onSessionExpired: vi.fn() })
	function Wrapper({ children }: { children: ReactNode }) {
		return <GraphProvider graph={served}>{children}</GraphProvider>
	}
	return renderHook(
		(props: { variables: Record<string, unknown> }) =>
			useConnection({
				query: tasksQuery,
				variables: props.variables,
				select: (data: { tasks: unknown }) => data.tasks as { edges: { node: TaskNode }[]; pageInfo: never },
			}),
		{ wrapper: Wrapper, initialProps: { variables } },
	)
}

/** Returns the titles the hook exposes. */
function titles(rows: Pick<TaskNode, 'title'>[]) {
	return rows.map((row) => row.title)
}

test('exposes the rows of the first page', async () => {
	servePaged(() => rowsOf('Call the supplier'))

	const { result } = renderConnection({ first: 50 })

	await waitFor(() => expect(result.current.isPending).toBe(false))
	expect(titles(result.current.rows)).toEqual(['Call the supplier'])
	expect(result.current.hasNextPage).toBe(false)
	expect(result.current.isError).toBe(false)
})

test('appends the next page through the cursor and stops offering more at the end', async () => {
	const asked = servePaged(() => rowsOf('Call the supplier', 'Send the quote', 'Book the courier'))

	const { result } = renderConnection({ first: 2 })
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	void result.current.fetchNextPage()

	await waitFor(() => expect(result.current.rows).toHaveLength(3))
	expect(titles(result.current.rows)).toEqual(['Call the supplier', 'Send the quote', 'Book the courier'])
	expect(result.current.hasNextPage).toBe(false)
	expect(asked).toEqual([null, 'send'])
})

test('reads every loaded page again in order when its list is refetched', async () => {
	let listed = rowsOf('Call the supplier', 'Send the quote', 'Book the courier')
	servePaged(() => listed)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result } = renderConnection({ first: 2 }, graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.rows).toHaveLength(3))

	listed = [...rowsOf('Approve the pricing'), ...listed]
	graph.refetch(['Tasks'])

	await waitFor(() =>
		expect(titles(result.current.rows)).toEqual([
			'Approve the pricing',
			'Call the supplier',
			'Send the quote',
			'Book the courier',
		]),
	)
	expect(result.current.hasNextPage).toBe(false)
})

/** Renders the hook on pages of two and loads the second page of the rows served. */
async function renderTwoPages() {
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result } = renderConnection({ first: 2 }, graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.rows).toHaveLength(4))
	return { graph, result }
}

/** Loads four rows in two pages of two, then lists the added rows above them and rereads the pages. */
async function rereadAfterAdding(added: TaskNode[]) {
	let listed = rowsOf('Call the supplier', 'Send the quote', 'Book the courier', 'File the report')
	servePaged(() => listed)
	const { graph, result } = await renderTwoPages()
	listed = [...added, ...listed]
	graph.refetch(['Tasks'])
	return { listed, result }
}

test('keeps the last loaded row when a new row at the head pushes it past the pages read before', async () => {
	const { listed, result } = await rereadAfterAdding(rowsOf('Approve the pricing'))

	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(listed)))
	expect(result.current.hasNextPage).toBe(false)
})

test('keeps every loaded row when more new rows than a page arrive at the head', async () => {
	const { listed, result } = await rereadAfterAdding(rowsOf('Approve the pricing', 'Renew the contract'))

	await waitFor(() => expect(titles(result.current.rows)).toHaveLength(6))
	expect(titles(result.current.rows)).toEqual(titles(listed))
	expect(result.current.hasNextPage).toBe(false)
})

test('reads one page past the loaded rows and keeps their count when the last loaded row left the list', async () => {
	let listed = rowsOf('Call the supplier', 'Send the quote', 'Book the courier', 'File the report')
	listed = [...listed, ...rowsOf('Chase it', 'Pay it', 'Quote the job', 'Renew the contract')]
	const asked = servePaged(() => listed)
	const { graph, result } = await renderTwoPages()

	listed = listed.filter((row) => row.title !== 'File the report')
	graph.refetch(['Tasks'])

	await waitFor(() => expect(asked.filter((after) => after !== null)).toHaveLength(3))
	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(listed).slice(0, 4)))
	expect(asked.filter((after) => after !== null)).toEqual(['send', 'send', 'chase'])
	expect(result.current.hasNextPage).toBe(true)
})

test('reads no further than the loaded pages when every loaded row left the list', async () => {
	let listed = rowsOf('Call the supplier', 'Send the quote', 'Book the courier', 'File the report')
	const rest = rowsOf('Chase it', 'Pay it', 'Quote the job', 'Renew the contract', 'Sign the lease', 'Test the build')
	listed = [...listed, ...rest]
	const asked = servePaged(() => listed)
	const { graph, result } = await renderTwoPages()

	listed = rest
	graph.refetch(['Tasks'])

	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(rest).slice(0, 4)))
	expect(asked.filter((after) => after !== null)).toEqual(['send', 'pay'])
	expect(result.current.hasNextPage).toBe(true)
})

test('keeps offering more after a reread when the list holds further pages', async () => {
	const listed = rowsOf('Call the supplier', 'Send the quote', 'Book the courier', 'File the report', 'Chase it')
	const asked = servePaged(() => listed)
	const { graph, result } = await renderTwoPages()

	graph.refetch(['Tasks'])

	await waitFor(() => expect(asked.filter((after) => after === 'send')).toHaveLength(2))
	expect(titles(result.current.rows)).toHaveLength(4)
	expect(result.current.hasNextPage).toBe(true)
})

test('keeps the loaded pages and reports the failure when a reread fails', async () => {
	let failing = false
	const listed = rowsOf('Call the supplier', 'Send the quote', 'Book the courier')
	server.use(
		graphql.query('Tasks', ({ variables }) => {
			if (failing && variables.after) {
				return HttpResponse.json({ data: null, errors: [{ message: 'boom' }] })
			}
			const start = variables.after ? listed.findIndex((row) => row.id === variables.after) + 1 : 0
			return HttpResponse.json({ data: { tasks: pageOf(listed.slice(start, start + 2), start + 2 < listed.length) } })
		}),
	)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result } = renderConnection({ first: 2 }, graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.rows).toHaveLength(3))

	failing = true
	graph.refetch(['Tasks'])

	await waitFor(() => expect(result.current.isError).toBe(true))
	expect(titles(result.current.rows)).toEqual(['Call the supplier', 'Send the quote', 'Book the courier'])
})

/** Returns the first task title in the query's own document. */
function firstTitleIn(data: unknown) {
	return (data as { tasks?: { edges: { node: TaskNode }[] } | null } | undefined)?.tasks?.edges[0]?.node.title
}

test('keeps the newest reread when an older one lands last', async () => {
	let listedRows = rowsOf('Approve the pricing', 'Call the supplier', 'Send the quote', 'Book the courier')
	let shouldHoldNextCursorRead = false
	let release = () => {}
	const releasePromise = new Promise<void>((resolve) => {
		release = resolve
	})
	server.use(
		graphql.query('Tasks', async ({ variables }) => {
			if (shouldHoldNextCursorRead && variables.after) {
				shouldHoldNextCursorRead = false
				await releasePromise
			}
			const start = variables.after ? listedRows.findIndex((row) => row.id === variables.after) + 1 : 0
			return HttpResponse.json({
				data: { tasks: pageOf(listedRows.slice(start, start + 2), start + 2 < listedRows.length) },
			})
		}),
	)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result } = renderConnection({ first: 2 }, graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.rows).toHaveLength(4))

	shouldHoldNextCursorRead = true
	graph.refetch(['Tasks'])
	await waitFor(() => expect(shouldHoldNextCursorRead).toBe(false))
	listedRows = [...rowsOf('Renew the contract'), ...listedRows]
	graph.refetch(['Tasks'])
	await waitFor(() => expect(firstTitleIn(result.current.data)).toBe('Renew the contract'))
	await waitFor(() => expect(titles(result.current.rows)).toHaveLength(4))
	release()

	const newestTitles = [
		'Renew the contract',
		'Approve the pricing',
		'Call the supplier',
		'Send the quote',
		'Book the courier',
	]
	await waitFor(() => expect(titles(result.current.rows)).toEqual(newestTitles))
	await new Promise((resolve) => setTimeout(resolve, 50))
	expect(titles(result.current.rows)).toEqual(newestTitles)
})

/** Answers the open and done lists a row at a time, holding the later pages of open work until released. */
function serveHeldOpen() {
	let release = () => {}
	const held = new Promise<void>((resolve) => {
		release = resolve
	})
	const control = { holding: false, release }
	server.use(
		graphql.query('Tasks', async ({ variables }) => {
			if (control.holding && variables.after && variables.status === 'open') {
				await held
			}
			const listed =
				variables.status === 'done'
					? rowsOf('Book the courier', 'File the receipt')
					: rowsOf('Call the supplier', 'Send the quote')
			const start = variables.after ? listed.findIndex((row) => row.id === variables.after) + 1 : 0
			return HttpResponse.json({ data: { tasks: pageOf(listed.slice(start, start + 1), start + 1 < listed.length) } })
		}),
	)
	return control
}

test('drops a reread that lands after the variables changed', async () => {
	const open = serveHeldOpen()
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, rerender } = renderConnection({ first: 1, status: 'open' }, graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.rows).toHaveLength(2))

	open.holding = true
	graph.refetch(['Tasks'])
	rerender({ variables: { first: 1, status: 'done' } })
	await waitFor(() => expect(titles(result.current.rows)).toEqual(['Book the courier']))
	void result.current.fetchNextPage()
	await waitFor(() => expect(titles(result.current.rows)).toEqual(['Book the courier', 'File the receipt']))
	open.release()
	await new Promise((resolve) => setTimeout(resolve, 50))

	expect(titles(result.current.rows)).toEqual(['Book the courier', 'File the receipt'])
})

test('drops a next page that lands after the variables changed', async () => {
	const open = serveHeldOpen()
	open.holding = true
	const { result, rerender } = renderConnection({ first: 1, status: 'open' })
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.isFetchingNextPage).toBe(true))

	rerender({ variables: { first: 1, status: 'done' } })
	await waitFor(() => expect(titles(result.current.rows)).toEqual(['Book the courier']))
	void result.current.fetchNextPage()
	await waitFor(() => expect(titles(result.current.rows)).toEqual(['Book the courier', 'File the receipt']))
	open.release()
	await new Promise((resolve) => setTimeout(resolve, 50))

	expect(titles(result.current.rows)).toEqual(['Book the courier', 'File the receipt'])
})

/** Answers the open and done lists a row at a time, holding each list's later pages until that list is released. */
function serveHeldLaterPages() {
	const releases = { open: () => {}, done: () => {} }
	const held = {
		open: new Promise<void>((resolve) => {
			releases.open = resolve
		}),
		done: new Promise<void>((resolve) => {
			releases.done = resolve
		}),
	}
	server.use(
		graphql.query('Tasks', async ({ variables }) => {
			const status = variables.status === 'done' ? 'done' : 'open'
			if (variables.after) {
				await held[status]
			}
			const listed =
				status === 'done' ? rowsOf('Book the courier', 'File the receipt') : rowsOf('Call the supplier', 'Send the quote')
			const start = variables.after ? listed.findIndex((row) => row.id === variables.after) + 1 : 0
			return HttpResponse.json({ data: { tasks: pageOf(listed.slice(start, start + 1), start + 1 < listed.length) } })
		}),
	)
	return releases
}

test('keeps the next page of the new list loading when a next page of the old list lands', async () => {
	const release = serveHeldLaterPages()
	const { result, rerender } = renderConnection({ first: 1, status: 'open' })
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.isFetchingNextPage).toBe(true))

	rerender({ variables: { first: 1, status: 'done' } })
	await waitFor(() => expect(titles(result.current.rows)).toEqual(['Book the courier']))
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.isFetchingNextPage).toBe(true))
	release.open()
	await settle()

	expect(result.current.isFetchingNextPage).toBe(true)
	release.done()
	await waitFor(() => expect(titles(result.current.rows)).toEqual(['Book the courier', 'File the receipt']))
	expect(result.current.isFetchingNextPage).toBe(false)
})

test('lists nothing when the document holds no connection', async () => {
	server.use(graphql.query('Tasks', () => HttpResponse.json({ data: { tasks: null } })))

	const { result } = renderConnection({ first: 50 })

	await waitFor(() => expect(result.current.isPending).toBe(false))
	expect(result.current.rows).toEqual([])
	expect(result.current.hasNextPage).toBe(false)
})

test('reads no further page when another list is refetched', async () => {
	const asked = servePaged(() => rowsOf('Call the supplier', 'Send the quote', 'Book the courier'))
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result } = renderConnection({ first: 2 }, graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.rows).toHaveLength(3))

	graph.refetch(['Contacts'])

	await new Promise((resolve) => setTimeout(resolve, 20))
	expect(asked).toEqual([null, 'send'])
})

test('keeps the loaded rows while the next page loads', async () => {
	const listed = rowsOf('Call the supplier', 'Send the quote', 'Book the courier')
	server.use(
		graphql.query('Tasks', async ({ variables }) => {
			if (variables.after) {
				await delay('infinite')
			}
			return HttpResponse.json({ data: { tasks: pageOf(listed.slice(0, 2), true) } })
		}),
	)
	const { result } = renderConnection({ first: 2 })
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))

	void result.current.fetchNextPage()

	await waitFor(() => expect(result.current.isFetchingNextPage).toBe(true))
	expect(titles(result.current.rows)).toEqual(['Call the supplier', 'Send the quote'])
	expect(result.current.isPending).toBe(false)
})

test('lists a row once when two pages both carry it', async () => {
	server.use(
		graphql.query('Tasks', ({ variables }) =>
			HttpResponse.json({
				data: {
					tasks: variables.after
						? pageOf(rowsOf('Send the quote', 'Book the courier'), false)
						: pageOf(rowsOf('Call the supplier', 'Send the quote'), true),
				},
			}),
		),
	)
	const { result } = renderConnection({ first: 2 })
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))

	void result.current.fetchNextPage()

	await waitFor(() => expect(result.current.hasNextPage).toBe(false))
	expect(titles(result.current.rows)).toEqual(['Call the supplier', 'Send the quote', 'Book the courier'])
})

test('lists every row without an id as its page carries it after loading more', async () => {
	servePaged(() => rowsOf('Call the supplier', 'Send the quote', 'Book the courier'))
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result } = renderHook(
		() =>
			useConnection({
				query: tasksQuery,
				variables: { first: 2 },
				select: (data: { tasks: ConnectionPage<TaskNode> }) => ({
					pageInfo: data.tasks.pageInfo,
					edges: data.tasks.edges.map((edge) => ({ node: { title: edge.node.title } })),
				}),
			}),
		{ wrapper: ({ children }: { children: ReactNode }) => <GraphProvider graph={graph}>{children}</GraphProvider> },
	)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))

	void result.current.fetchNextPage()

	await waitFor(() => expect(result.current.rows).toHaveLength(3))
	expect(titles(result.current.rows)).toEqual(['Call the supplier', 'Send the quote', 'Book the courier'])
})

test('reports the failure when the first page cannot be loaded', async () => {
	server.use(graphql.query('Tasks', () => HttpResponse.json({ data: null, errors: [{ message: 'boom' }] })))

	const { result } = renderConnection({ first: 50 })

	await waitFor(() => expect(result.current.isError).toBe(true))
	expect(result.current.rows).toEqual([])
	expect(result.current.isPending).toBe(false)
})

test('reports the failure when the next page cannot be loaded and keeps the rows', async () => {
	server.use(
		graphql.query('Tasks', ({ variables }) =>
			variables.after
				? HttpResponse.json({ data: null, errors: [{ message: 'boom' }] })
				: HttpResponse.json({ data: { tasks: pageOf(rowsOf('Call the supplier'), true) } }),
		),
	)
	const { result } = renderConnection({ first: 1 })
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))

	void result.current.fetchNextPage()

	await waitFor(() => expect(result.current.isError).toBe(true))
	expect(titles(result.current.rows)).toEqual(['Call the supplier'])
})

test('starts from the first page again when the variables change', async () => {
	const asked = servePaged(() => rowsOf('Call the supplier', 'Send the quote', 'Book the courier'))
	const { result, rerender } = renderConnection({ first: 2, status: 'open' })
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.rows).toHaveLength(3))

	rerender({ variables: { first: 2, status: 'done' } })

	await waitFor(() => expect(result.current.rows).toHaveLength(2))
	expect(asked.at(-1)).toBeNull()
})

test('runs no query while it is paused', async () => {
	const asked = servePaged(() => rowsOf('Call the supplier'))
	const graph = createGraphClient({ onSessionExpired: vi.fn() })

	const { result } = renderSwitchable({ variables: { first: 50 }, pause: true }, graph)

	await new Promise((resolve) => setTimeout(resolve, 20))
	expect(asked).toEqual([])
	expect(result.current.rows).toEqual([])
	expect(result.current.isPending).toBe(false)
})

test('refreshes from the network when the list is mounted again', async () => {
	let title = 'Call the supplier'
	servePaged(() => [{ id: 'call', title }])
	const graph = createGraphClient({ onSessionExpired: vi.fn() })

	const first = renderConnection({ first: 50 }, graph)
	await waitFor(() => expect(first.result.current.rows).toHaveLength(1))
	first.unmount()
	title = 'Call the supplier back'
	const second = renderConnection({ first: 50 }, graph)

	await waitFor(() => expect(second.result.current.rows[0]?.title).toBe('Call the supplier back'))
})

test('carries the whole document beside the rows', async () => {
	servePaged(() => rowsOf('Call the supplier'))

	const { result } = renderConnection({ first: 50 })

	await waitFor(() => expect(result.current.rows).toHaveLength(1))
	const data = result.current.data as { tasks: { edges: unknown[] } } | undefined
	expect(data?.tasks.edges).toHaveLength(1)
})

/** HeldRead names one read the held server answered. */
interface HeldRead {
	status: string | null
	after: string | null
}

/**
 * Answers each status's list a page at a time after the cursor row, holding the first read a test names.
 * @param lists - The rows of each status.
 * @param keyset - Whether a cursor names a position, as the server's keyset does, rather than a row.
 * @returns The reads so far beside the hold and its release.
 */
function serveHeld(lists: (status: string | null) => TaskNode[], keyset = false) {
	let release = () => {}
	const held = new Promise<void>((resolve) => {
		release = resolve
	})
	const gate = { reads: [] as HeldRead[], holdIf: (_read: HeldRead) => false, release: () => release() }
	server.use(
		graphql.query('Tasks', async ({ variables }) => {
			const read: HeldRead = {
				status: (variables.status as string | undefined) ?? null,
				after: (variables.after as string | null | undefined) ?? null,
			}
			gate.reads.push(read)
			if (gate.holdIf(read)) {
				gate.holdIf = () => false
				await held
			}
			const rows = lists(read.status)
			const start = startOf(rows, read.after, keyset)
			const end = start + Number(variables.first)
			return HttpResponse.json({ data: { tasks: pageOf(rows.slice(start, end), end < rows.length) } })
		}),
	)
	return gate
}

/** Returns where a page after the cursor starts in the rows. */
function startOf(rows: TaskNode[], after: string | null, keyset: boolean) {
	if (after === null) {
		return 0
	}
	const at = keyset ? rows.findIndex((row) => row.id > after) : rows.findIndex((row) => row.id === after) + 1
	return at < 0 ? rows.length : at
}

/** Renders the hook with variables and a pause flag a test can change. */
function renderSwitchable(initial: { variables: Record<string, unknown>; pause?: boolean }, graph: GraphClient) {
	function Wrapper({ children }: { children: ReactNode }) {
		return <GraphProvider graph={graph}>{children}</GraphProvider>
	}
	return renderHook(
		(props: { variables: Record<string, unknown>; pause?: boolean }) =>
			useConnection({
				query: tasksQuery,
				variables: props.variables,
				pause: props.pause,
				select: (data: { tasks: unknown }) => data.tasks as { edges: { node: TaskNode }[]; pageInfo: never },
			}),
		{ wrapper: Wrapper, initialProps: initial },
	)
}

/** Waits long enough for reads already answered to land. */
function settle() {
	return new Promise((resolve) => setTimeout(resolve, 80))
}

test('keeps a page loaded while a reread runs listed after the reread lands', async () => {
	const listed = rowsOf('Call the supplier', 'Send the quote', 'Book the courier', 'File the report', 'Chase it')
	const gate = serveHeld(() => listed)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result } = renderSwitchable({ variables: { first: 2 } }, graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.rows).toHaveLength(4))

	gate.holdIf = (read) => read.after === 'send'
	graph.refetch(['Tasks'])
	await waitFor(() => expect(gate.reads.filter((read) => read.after === 'send')).toHaveLength(2))
	void result.current.fetchNextPage()
	await settle()
	gate.release()

	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(listed)))
	await settle()
	expect(titles(result.current.rows)).toEqual(titles(listed))
	expect(result.current.hasNextPage).toBe(false)
})

test('leaves no row out when a reread lands while the next page is in flight', async () => {
	const rowsBeforeAdding = rowsOf(
		'Call the supplier',
		'Send the quote',
		'Book the courier',
		'File the report',
		'Chase it',
		'Pay it',
	)
	const { addRowAtTopAndRefetch, expectRowsAfterAddingWithNoRowLeftOut, taskServer, result } =
		await serveRowsAndLoadTwoPages(rowsBeforeAdding)

	const releaseNextPage = taskServer.holdReadAfter('file')
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.isFetchingNextPage).toBe(true))
	addRowAtTopAndRefetch()
	await waitFor(() => expect(firstTitleIn(result.current.data)).toBe('Approve the pricing'))
	releaseNextPage()

	await expectRowsAfterAddingWithNoRowLeftOut()
})

test('reads no cursor of the old list when load more is pressed right after the variables change', async () => {
	const done = rowsOf('A1 done', 'A2 done', 'A3 done', 'Z1 done')
	const gate = serveHeld((status) => (status === 'done' ? done : rowsOf('M1 open', 'M2 open', 'M3 open')), true)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, rerender } = renderSwitchable({ variables: { first: 2, status: 'open' } }, graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))

	gate.holdIf = (read) => read.status === 'done' && read.after === null
	rerender({ variables: { first: 2, status: 'done' } })
	await waitFor(() => expect(gate.reads.some((read) => read.status === 'done')).toBe(true))
	void result.current.fetchNextPage()
	await settle()
	gate.release()
	await settle()

	expect(gate.reads.filter((read) => read.status === 'done').map((read) => read.after)).not.toContain('m2')
	const shown = titles(result.current.rows)
	expect(shown).toEqual(['A1 done', 'A2 done', 'A3 done', 'Z1 done'].slice(0, shown.length))
})

test('reads a list from its first page again when the variables return to it', async () => {
	let open = rowsOf('Call the supplier', 'Send the quote', 'Book the courier')
	serveHeld((status) => (status === 'done' ? rowsOf('Pay the invoice') : open))
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, rerender } = renderSwitchable({ variables: { first: 2, status: 'open' } }, graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.rows).toHaveLength(3))

	rerender({ variables: { first: 2, status: 'done' } })
	await waitFor(() => expect(titles(result.current.rows)).toEqual(['Pay the invoice']))
	open = rowsOf('Call the supplier', 'Send the quote')
	graph.refetch(['Tasks'])
	await settle()
	rerender({ variables: { first: 2, status: 'open' } })
	await settle()

	expect(titles(result.current.rows)).toEqual(['Call the supplier', 'Send the quote'])
})

test('reads nothing while paused when its list is refetched', async () => {
	const gate = serveHeld(() => rowsOf('Call the supplier', 'Send the quote', 'Book the courier'))
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, rerender } = renderSwitchable({ variables: { first: 2 }, pause: false }, graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.rows).toHaveLength(3))

	rerender({ variables: { first: 2 }, pause: true })
	await settle()
	const before = gate.reads.length
	graph.refetch(['Tasks'])
	graph.refetch(['Tasks'])
	await settle()

	expect(gate.reads.slice(before)).toEqual([])
})

test('reads its loaded pages again once it resumes after its list was refetched while paused', async () => {
	let listed = rowsOf('Call the supplier', 'Send the quote', 'Book the courier')
	serveHeld(() => listed)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, rerender } = renderSwitchable({ variables: { first: 2 }, pause: false }, graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.rows).toHaveLength(3))

	rerender({ variables: { first: 2 }, pause: true })
	await settle()
	listed = rowsOf('Call the supplier', 'Send the quote', 'File the report')
	graph.refetch(['Tasks'])
	await settle()
	rerender({ variables: { first: 2 }, pause: false })

	await waitFor(() =>
		expect(titles(result.current.rows)).toEqual(['Call the supplier', 'Send the quote', 'File the report']),
	)
})

test('leaves a refetch heard while paused to the resume when a next page lands in between', async () => {
	let listed = rowsOf('Call the supplier', 'Send the quote', 'Book the courier')
	const gate = serveHeld(() => listed)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, rerender } = renderSwitchable({ variables: { first: 2 }, pause: false }, graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	gate.holdIf = (read) => read.after !== null
	void result.current.fetchNextPage()
	await waitFor(() => expect(gate.reads.some((read) => read.after !== null)).toBe(true))

	rerender({ variables: { first: 2 }, pause: true })
	await settle()
	graph.refetch(['Tasks'])
	const before = gate.reads.length
	gate.release()
	await settle()

	expect(gate.reads.slice(before)).toEqual([])
	listed = rowsOf('Call the supplier', 'Send the quote', 'File the report')
	rerender({ variables: { first: 2 }, pause: false })
	await waitFor(() =>
		expect(titles(result.current.rows)).toEqual(['Call the supplier', 'Send the quote', 'File the report']),
	)
})

test('reads nothing on resume when its list was not refetched while paused', async () => {
	const gate = serveHeld(() => rowsOf('Call the supplier', 'Send the quote', 'Book the courier'))
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, rerender } = renderSwitchable({ variables: { first: 2 }, pause: false }, graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.rows).toHaveLength(3))

	rerender({ variables: { first: 2 }, pause: true })
	await settle()
	const before = gate.reads.length
	rerender({ variables: { first: 2 }, pause: false })
	await settle()

	expect(gate.reads.slice(before).filter((read) => read.after !== null)).toEqual([])
})

test('settles a burst of refetches on the newest list with one walk at a time', async () => {
	let listed = rowsOf('Call the supplier', 'Send the quote', 'Book the courier', 'File the report')
	const gate = serveHeld(() => listed)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result } = renderSwitchable({ variables: { first: 2 } }, graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.rows).toHaveLength(4))
	const before = gate.reads.length

	for (const title of ['Approve the pricing', 'Renew the contract', 'Quote the job']) {
		listed = [...rowsOf(title), ...listed]
		graph.refetch(['Tasks'])
	}
	await settle()
	await settle()

	expect(titles(result.current.rows)).toEqual(titles(listed))
	expect(gate.reads.slice(before).filter((read) => read.after === 'renew').length).toBeLessThanOrEqual(2)
})

test('clears a failed load more once its list is refetched', async () => {
	let failing = true
	server.use(
		graphql.query('Tasks', ({ variables }) =>
			failing && variables.after
				? HttpResponse.json({ data: null, errors: [{ message: 'boom' }] })
				: HttpResponse.json({ data: { tasks: pageOf(rowsOf('Call the supplier'), true) } }),
		),
	)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result } = renderConnection({ first: 1 }, graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.isError).toBe(true))

	failing = false
	graph.refetch(['Tasks'])

	await waitFor(() => expect(result.current.isError).toBe(false))
})

test('clears a failed reread once a later reread succeeds', async () => {
	let failing = false
	const listed = rowsOf('Call the supplier', 'Send the quote', 'Book the courier')
	server.use(
		graphql.query('Tasks', ({ variables }) => {
			if (failing && variables.after) {
				return HttpResponse.json({ data: null, errors: [{ message: 'boom' }] })
			}
			const start = startOf(listed, (variables.after as string | null | undefined) ?? null, false)
			return HttpResponse.json({ data: { tasks: pageOf(listed.slice(start, start + 2), start + 2 < listed.length) } })
		}),
	)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result } = renderConnection({ first: 2 }, graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.rows).toHaveLength(3))
	failing = true
	graph.refetch(['Tasks'])
	await waitFor(() => expect(result.current.isError).toBe(true))

	failing = false
	graph.refetch(['Tasks'])

	await waitFor(() => expect(result.current.isError).toBe(false))
	expect(titles(result.current.rows)).toEqual(titles(listed))
})

test('lists fewer pages after a reread when work left the list', async () => {
	let listed = rowsOf('Call the supplier', 'Send the quote', 'Book the courier')
	serveHeld(() => listed)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result } = renderSwitchable({ variables: { first: 2 } }, graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.rows).toHaveLength(3))

	listed = rowsOf('Call the supplier', 'Send the quote')
	graph.refetch(['Tasks'])

	await waitFor(() => expect(titles(result.current.rows)).toEqual(['Call the supplier', 'Send the quote']))
	expect(result.current.hasNextPage).toBe(false)
})

test('stays on the first page when asked for more before any rows arrive', async () => {
	const asked = servePaged(() => rowsOf('Call the supplier', 'Send the quote'))
	const { result } = renderConnection({ first: 1 })

	void result.current.fetchNextPage()

	await waitFor(() => expect(result.current.rows).toHaveLength(1))
	expect(asked).toEqual([null])
})

/**
 * Answers the tasks query a page at a time after the cursor row, holding or failing the reads a test names.
 * @param rowsToServe - Returns the rows the server lists when it answers.
 * @returns The cursors read, the hold of the next read after a cursor, the read failure switch and the renamed titles.
 */
function serveTaskPages(rowsToServe: () => TaskNode[]) {
	const readCursors: (string | null)[] = []
	const releasePromises = new Map<string, Promise<void>>()
	const titleAfterRenameById = new Map<string, string>()
	let isFailingCursorReads = false
	server.use(
		graphql.query('Tasks', async ({ variables }) => {
			const cursor = (variables.after as string | null | undefined) ?? null
			readCursors.push(cursor)
			const releasePromise = cursor === null ? undefined : releasePromises.get(cursor)
			if (cursor !== null && releasePromise !== undefined) {
				releasePromises.delete(cursor)
				await releasePromise
			}
			if (cursor !== null && isFailingCursorReads) {
				return HttpResponse.json({ data: null, errors: [{ message: 'boom' }] })
			}
			const rows = rowsToServe().map((row) => ({ ...row, title: titleAfterRenameById.get(row.id) ?? row.title }))
			const start = startOf(rows, cursor, false)
			const end = start + Number(variables.first)
			return HttpResponse.json({ data: { tasks: pageOf(rows.slice(start, end), end < rows.length) } })
		}),
	)
	return {
		readCursors,
		titleAfterRenameById,
		holdReadAfter: (cursor: string) => {
			let release = () => {}
			releasePromises.set(
				cursor,
				new Promise<void>((resolve) => {
					release = resolve
				}),
			)
			return () => release()
		},
		failCursorReads: () => {
			isFailingCursorReads = true
		},
	}
}

/** Answers the task rename with the task under its new title, which the task server lists from then on. */
function serveTaskRename(taskServer: { titleAfterRenameById: Map<string, string> }) {
	server.use(
		graphql.mutation('RenameTask', ({ variables }) => {
			const task = { __typename: 'Task', id: variables.id as string, title: variables.title as string }
			taskServer.titleAfterRenameById.set(task.id, task.title)
			return HttpResponse.json({ data: { renameTask: task } })
		}),
	)
}

/** Reads the tasks on pages of two, recording the titles the screen shows after each commit. */
function useConnectionRecordingTitles(titlesPerCommit: string[][], isPaused: boolean) {
	const connection = useConnection({
		query: tasksQuery,
		variables: { first: 2 },
		pause: isPaused,
		select: (data: { tasks: unknown }) => data.tasks as { edges: { node: TaskNode }[]; pageInfo: never },
	})
	useLayoutEffect(() => {
		titlesPerCommit.push(titles(connection.rows))
	})
	return connection
}

/** Renders the recording hook inside the graph client, unpaused until a test rerenders it. */
function renderAndRecordTitles(graph: GraphClient) {
	const titlesPerCommit: string[][] = []
	function Wrapper({ children }: { children: ReactNode }) {
		return <GraphProvider graph={graph}>{children}</GraphProvider>
	}
	const { result, rerender } = renderHook(
		(props: { isPaused: boolean }) => useConnectionRecordingTitles(titlesPerCommit, props.isPaused),
		{ wrapper: Wrapper, initialProps: { isPaused: false } },
	)
	return { result, rerender, titlesPerCommit }
}

/** Renders the recording hook and loads the second page of the rows served. */
async function loadTwoPagesAndRecordTitles(graph: GraphClient) {
	const { result, rerender, titlesPerCommit } = renderAndRecordTitles(graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.rows).toHaveLength(4))
	return { result, rerender, titlesPerCommit }
}

/**
 * Serves the rows a page at a time and loads two pages of two, recording the titles the screen shows.
 * @param rowsBeforeAdding - The rows the server lists until a row is added at the top.
 * @returns The rows after adding, the add and check steps, the server, the graph client, the render and the titles.
 */
async function serveRowsAndLoadTwoPages(rowsBeforeAdding: TaskNode[]) {
	const rowsAfterAdding = [...rowsOf('Approve the pricing'), ...rowsBeforeAdding]
	let listedRows = rowsBeforeAdding
	const taskServer = serveTaskPages(() => listedRows)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, rerender, titlesPerCommit } = await loadTwoPagesAndRecordTitles(graph)
	const addRowAtTopAndRefetch = () => {
		listedRows = rowsAfterAdding
		graph.refetch(['Tasks'])
	}
	const expectRowsAfterAddingWithNoRowLeftOut = async () => {
		await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(rowsAfterAdding)))
		expectNoRowLeftOut(titlesPerCommit, [rowsBeforeAdding, rowsAfterAdding])
	}
	return {
		rowsAfterAdding,
		addRowAtTopAndRefetch,
		expectRowsAfterAddingWithNoRowLeftOut,
		taskServer,
		graph,
		result,
		rerender,
		titlesPerCommit,
	}
}

/** Returns the recorded title lists that show the old title after one showed the new title. */
function listsShowingOldTitleAfterNew(titlesPerCommit: string[][], oldTitle: string, newTitle: string) {
	const firstNewTitleIndex = titlesPerCommit.findIndex((recordedTitles) => recordedTitles.includes(newTitle))
	return titlesPerCommit.filter(
		(recordedTitles, index) => index > firstNewTitleIndex && recordedTitles.includes(oldTitle),
	)
}

/** Returns each recorded title list that is not the start of any row list. */
function titleListsNotPrefixOfAnyRowList(titlesPerCommit: string[][], rowLists: TaskNode[][]) {
	return titlesPerCommit.filter(
		(recordedTitles) =>
			!rowLists.some(
				(rowList) => titles(rowList).slice(0, recordedTitles.length).join('\n') === recordedTitles.join('\n'),
			),
	)
}

/** Returns each recorded title list that holds fewer titles than the list recorded before it. */
function titleListsShorterThanPrevious(titlesPerCommit: string[][]) {
	return titlesPerCommit.filter(
		(recordedTitles, index) => index > 0 && recordedTitles.length < titlesPerCommit[index - 1].length,
	)
}

/** Expects every recorded title list to start a row list and to hold no fewer titles than the list before it. */
function expectNoRowLeftOut(titlesPerCommit: string[][], rowLists: TaskNode[][]) {
	expect(titleListsNotPrefixOfAnyRowList(titlesPerCommit, rowLists)).toEqual([])
	expect(titleListsShorterThanPrevious(titlesPerCommit)).toEqual([])
}

/** Renames a task through the graph client. */
async function renameTask(graph: GraphClient, id: string, title: string) {
	await graph.client.mutation(renameTaskMutation, { id, title }).toPromise()
}

test('shows a changed first page row at once after loading more', async () => {
	const listedRows = rowsOf('Call the supplier', 'Send the quote', 'Book the courier', 'File the report')
	const taskServer = serveTaskPages(() => listedRows)
	serveTaskRename(taskServer)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result } = await loadTwoPagesAndRecordTitles(graph)

	await renameTask(graph, 'call', 'Call the supplier back')

	await waitFor(() => expect(titles(result.current.rows)[0]).toBe('Call the supplier back'))
	await settle()
	expect(taskServer.readCursors).toEqual([null, 'send'])
})

test('keeps the newest copy of a first page row while a reread drops it from the list', async () => {
	let listedRows = rowsOf('Call the supplier', 'Send the quote', 'Book the courier', 'File the report')
	const taskServer = serveTaskPages(() => listedRows)
	serveTaskRename(taskServer)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, titlesPerCommit } = await loadTwoPagesAndRecordTitles(graph)
	await renameTask(graph, 'call', 'Call the supplier back')
	await waitFor(() => expect(titles(result.current.rows)[0]).toBe('Call the supplier back'))

	listedRows = rowsOf('Send the quote', 'Book the courier', 'File the report')
	const releaseReread = taskServer.holdReadAfter('book')
	graph.refetch(['Tasks'])
	await waitFor(() => expect(firstTitleIn(result.current.data)).toBe('Send the quote'))
	await waitFor(() => expect(taskServer.readCursors).toContain('book'))
	await settle()
	releaseReread()

	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(listedRows)))
	expect(listsShowingOldTitleAfterNew(titlesPerCommit, 'Call the supplier', 'Call the supplier back')).toEqual([])
})

test('keeps a first page row change that lands while the next page is in flight', async () => {
	const listedRows = rowsOf('Call the supplier', 'Send the quote', 'Book the courier', 'File the report')
	const taskServer = serveTaskPages(() => listedRows)
	serveTaskRename(taskServer)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, titlesPerCommit } = renderAndRecordTitles(graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	const releaseNextPage = taskServer.holdReadAfter('send')
	void result.current.fetchNextPage()
	await waitFor(() => expect(taskServer.readCursors).toContain('send'))

	await renameTask(graph, 'call', 'Call the supplier back')
	await waitFor(() => expect(titles(result.current.rows)[0]).toBe('Call the supplier back'))
	releaseNextPage()

	await waitFor(() => expect(result.current.rows).toHaveLength(4))
	await settle()
	expect(listsShowingOldTitleAfterNew(titlesPerCommit, 'Call the supplier', 'Call the supplier back')).toEqual([])
})

test('shows a first page row change while a reread reads the pages past the first', async () => {
	const rowsBeforeAdding = rowsOf('Call the supplier', 'Send the quote', 'Book the courier', 'File the report')
	const { rowsAfterAdding, addRowAtTopAndRefetch, taskServer, graph, result, titlesPerCommit } =
		await serveRowsAndLoadTwoPages(rowsBeforeAdding)
	serveTaskRename(taskServer)
	const releaseReread = taskServer.holdReadAfter('call')
	addRowAtTopAndRefetch()
	await waitFor(() => expect(firstTitleIn(result.current.data)).toBe('Approve the pricing'))
	await waitFor(() => expect(taskServer.readCursors).toContain('call'))

	await renameTask(graph, 'call', 'Call the supplier back')

	const renamedRowsBeforeAdding = [...rowsOf('Call the supplier back'), ...rowsBeforeAdding.slice(1)]
	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(renamedRowsBeforeAdding)))
	releaseReread()
	const renamedRowsAfterAdding = [...rowsOf('Approve the pricing'), ...renamedRowsBeforeAdding]
	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(renamedRowsAfterAdding)))
	expect(listsShowingOldTitleAfterNew(titlesPerCommit, 'Call the supplier', 'Call the supplier back')).toEqual([])
	const rowLists = [rowsBeforeAdding, rowsAfterAdding, renamedRowsBeforeAdding, renamedRowsAfterAdding]
	expectNoRowLeftOut(titlesPerCommit, rowLists)
})

test('shows a first page row change after a reread fails', async () => {
	const rowsBeforeAdding = rowsOf('Call the supplier', 'Send the quote', 'Book the courier', 'File the report')
	const { rowsAfterAdding, addRowAtTopAndRefetch, taskServer, graph, result, titlesPerCommit } =
		await serveRowsAndLoadTwoPages(rowsBeforeAdding)
	serveTaskRename(taskServer)
	taskServer.failCursorReads()
	addRowAtTopAndRefetch()
	await waitFor(() => expect(result.current.isError).toBe(true))
	await waitFor(() => expect(firstTitleIn(result.current.data)).toBe('Approve the pricing'))

	await renameTask(graph, 'call', 'Call the supplier back')

	const renamedRowsBeforeAdding = [...rowsOf('Call the supplier back'), ...rowsBeforeAdding.slice(1)]
	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(renamedRowsBeforeAdding)))
	expectNoRowLeftOut(titlesPerCommit, [rowsBeforeAdding, rowsAfterAdding, renamedRowsBeforeAdding])
})

test('shows a change to a row that moved onto the first page while a reread runs', async () => {
	const rowsAfterRemoving = rowsOf('Book the courier', 'File the report', 'Pay the invoice', 'Ship the parcel')
	const rowsBeforeRemoving = [...rowsOf('Call the supplier', 'Send the quote'), ...rowsAfterRemoving]
	let listedRows = rowsBeforeRemoving
	const taskServer = serveTaskPages(() => listedRows)
	serveTaskRename(taskServer)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, titlesPerCommit } = await loadTwoPagesAndRecordTitles(graph)
	listedRows = rowsAfterRemoving
	const releaseReread = taskServer.holdReadAfter('file')
	graph.refetch(['Tasks'])
	await waitFor(() => expect(firstTitleIn(result.current.data)).toBe('Book the courier'))
	await waitFor(() => expect(taskServer.readCursors).toContain('file'))

	await renameTask(graph, 'book', 'Book the courier for Monday')

	const renamedRowsAfterRemoving = [...rowsOf('Book the courier for Monday'), ...rowsAfterRemoving.slice(1)]
	const renamedRowsBeforeRemoving = [...rowsBeforeRemoving.slice(0, 2), ...renamedRowsAfterRemoving]
	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(renamedRowsBeforeRemoving).slice(0, 4)))
	releaseReread()
	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(renamedRowsAfterRemoving)))
	expect(listsShowingOldTitleAfterNew(titlesPerCommit, 'Book the courier', 'Book the courier for Monday')).toEqual([])
})

test('leaves no row out when a new first row lands while the first next page is in flight', async () => {
	const rowsBeforeAdding = rowsOf('Call the supplier', 'Send the quote', 'Book the courier')
	const rowsAfterAdding = [...rowsOf('Approve the pricing'), ...rowsBeforeAdding]
	let listedRows = rowsBeforeAdding
	const taskServer = serveTaskPages(() => listedRows)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, titlesPerCommit } = renderAndRecordTitles(graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	const releaseNextPage = taskServer.holdReadAfter('send')
	void result.current.fetchNextPage()
	await waitFor(() => expect(taskServer.readCursors).toContain('send'))

	listedRows = rowsAfterAdding
	const releaseReread = taskServer.holdReadAfter('call')
	graph.refetch(['Tasks'])
	await waitFor(() => expect(firstTitleIn(result.current.data)).toBe('Approve the pricing'))
	releaseNextPage()
	await waitFor(() => expect(taskServer.readCursors).toContain('call'))
	await settle()
	releaseReread()

	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(rowsAfterAdding)))
	expectNoRowLeftOut(titlesPerCommit, [rowsBeforeAdding, rowsAfterAdding])
})

test('leaves no row out while a reread reads the pages past the first', async () => {
	const rowsBeforeAdding = rowsOf('Call the supplier', 'Send the quote', 'Book the courier', 'File the report')
	const { addRowAtTopAndRefetch, expectRowsAfterAddingWithNoRowLeftOut, taskServer, result } =
		await serveRowsAndLoadTwoPages(rowsBeforeAdding)

	const releaseReread = taskServer.holdReadAfter('call')
	addRowAtTopAndRefetch()
	await waitFor(() => expect(firstTitleIn(result.current.data)).toBe('Approve the pricing'))
	releaseReread()

	await expectRowsAfterAddingWithNoRowLeftOut()
})

test('leaves no row out when a reread fails after a new first row', async () => {
	const rowsBeforeAdding = rowsOf('Call the supplier', 'Send the quote', 'Book the courier', 'File the report')
	const { rowsAfterAdding, addRowAtTopAndRefetch, taskServer, result, titlesPerCommit } =
		await serveRowsAndLoadTwoPages(rowsBeforeAdding)

	taskServer.failCursorReads()
	addRowAtTopAndRefetch()
	await waitFor(() => expect(result.current.isError).toBe(true))
	await waitFor(() => expect(firstTitleIn(result.current.data)).toBe('Approve the pricing'))

	expectNoRowLeftOut(titlesPerCommit, [rowsBeforeAdding, rowsAfterAdding])
	expect(result.current.isError).toBe(true)
})

test('leaves no row out when it resumes after a refetch heard while paused', async () => {
	const rowsBeforeAdding = rowsOf('Call the supplier', 'Send the quote', 'Book the courier', 'File the report')
	const { addRowAtTopAndRefetch, expectRowsAfterAddingWithNoRowLeftOut, taskServer, result, rerender } =
		await serveRowsAndLoadTwoPages(rowsBeforeAdding)

	rerender({ isPaused: true })
	await settle()
	addRowAtTopAndRefetch()
	const releaseReread = taskServer.holdReadAfter('call')
	rerender({ isPaused: false })
	await waitFor(() => expect(firstTitleIn(result.current.data)).toBe('Approve the pricing'))
	await waitFor(() => expect(taskServer.readCursors).toContain('call'))
	await settle()
	releaseReread()

	await expectRowsAfterAddingWithNoRowLeftOut()
})
