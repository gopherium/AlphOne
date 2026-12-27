// SPDX-License-Identifier: AGPL-3.0-or-later

import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { expect, test, vi } from 'vitest'

import { GraphProvider } from '../GraphProvider'
import { createGraphClient } from '../graph'
import type { GraphClient } from '../graph'
import { HttpResponse, delay, graphql, server } from '../testing'
import { useConnection } from '../useConnection'
import { firstTitleIn, pageOf, rowsOf, startOf, tasksQuery, titles, waitForAnsweredReads } from './taskPages'
import type { TaskNode } from './taskPages'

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
	expect(asked).toEqual([null, null, 'send'])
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
	await waitForAnsweredReads()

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
	expect(asked).toEqual([null, null, 'send'])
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

test('keeps the list and its document and reports the failure when a reread of its only page fails', async () => {
	let isFailing = false
	server.use(
		graphql.query('Tasks', () =>
			isFailing
				? HttpResponse.json({ data: null, errors: [{ message: 'boom' }] })
				: HttpResponse.json({ data: { tasks: pageOf(rowsOf('Call the supplier'), true) } }),
		),
	)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result } = renderConnection({ first: 1 }, graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	const listedDocument = result.current.data

	isFailing = true
	graph.refetch(['Tasks'])

	await waitFor(() => expect(result.current.isError).toBe(true))
	expect(titles(result.current.rows)).toEqual(['Call the supplier'])
	expect(result.current.data).toEqual(listedDocument)
	expect(result.current.hasNextPage).toBe(true)

	isFailing = false
	graph.refetch(['Tasks'])

	await waitFor(() => expect(result.current.isError).toBe(false))
	expect(titles(result.current.rows)).toEqual(['Call the supplier'])
})

/** Loads two pages, then shows in one render a reread of the given rows and a failure of the query landing last. */
async function failQueryAfterReread(rowsAfterRefetch: TaskNode[]) {
	let listedRows = rowsOf('Call the supplier', 'Send the quote', 'Book the courier', 'File the report')
	let isQueryFailing = false
	let isFailureSent = false
	let releaseFailure = () => {}
	const lastPagePromise = new Promise<void>((resolve) => {
		releaseFailure = resolve
	})
	server.use(
		graphql.query('Tasks', async ({ variables }) => {
			if (isQueryFailing && !('after' in variables)) {
				await lastPagePromise
				await waitForAnsweredReads()
				isFailureSent = true
				return HttpResponse.json({ data: null, errors: [{ message: 'boom' }] })
			}
			const start = startOf(listedRows, (variables.after as string | null | undefined) ?? null, false)
			const hasNextPage = start + 2 < listedRows.length
			if (isQueryFailing && !hasNextPage) {
				releaseFailure()
			}
			return HttpResponse.json({ data: { tasks: pageOf(listedRows.slice(start, start + 2), hasNextPage) } })
		}),
	)
	const { graph, result } = await renderTwoPages()
	listedRows = rowsAfterRefetch
	isQueryFailing = true
	await act(async () => {
		graph.refetch(['Tasks'])
		await vi.waitFor(() => expect(isFailureSent).toBe(true))
		await waitForAnsweredReads()
	})
	return result
}

test.each([
	{
		pages: 'both pages',
		rowsAfterRefetch: rowsOf('Call the new supplier', 'Send the quote', 'Book the courier', 'File the report'),
	},
	{ pages: 'the only page', rowsAfterRefetch: rowsOf('Call the new supplier') },
])('lists $pages a reread brings when the query beside it fails', async ({ rowsAfterRefetch }) => {
	const result = await failQueryAfterReread(rowsAfterRefetch)

	expect(titles(result.current.rows)).toEqual(titles(rowsAfterRefetch))
	expect(firstTitleIn(result.current.data)).toBe('Call the new supplier')
	expect(result.current.hasNextPage).toBe(false)
	expect(result.current.isError).toBe(true)
})

test('keeps the rows of its newest answer when a later refresh fails', async () => {
	let listedRows = rowsOf('Call the supplier')
	let isFailing = false
	server.use(
		graphql.query('Tasks', () =>
			isFailing
				? HttpResponse.json({ data: null, errors: [{ message: 'boom' }] })
				: HttpResponse.json({ data: { tasks: pageOf(listedRows, false) } }),
		),
	)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result } = renderConnection({ first: 1 }, graph)
	await waitFor(() => expect(titles(result.current.rows)).toEqual(['Call the supplier']))
	listedRows = rowsOf('Send the quote')
	graph.refetch(['Tasks'])
	await waitFor(() => expect(titles(result.current.rows)).toEqual(['Send the quote']))

	isFailing = true
	graph.refetch(['Tasks'])

	await waitFor(() => expect(result.current.isError).toBe(true))
	expect(titles(result.current.rows)).toEqual(['Send the quote'])
})

test('keeps the rows of a new list when a page of the old list lands after a failed refresh', async () => {
	const taskServer = serveTaskPagesByStatus((status) =>
		status === 'done' ? rowsOf('Book the courier') : rowsOf('Call the supplier', 'Send the quote'),
	)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, rerender } = renderSwitchable({ variables: { first: 1, status: 'open' } }, graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	taskServer.isReadToHold = (read) => read.status === 'open'
	void result.current.fetchNextPage()
	await waitFor(() => expect(taskServer.reads).toHaveLength(2))

	rerender({ variables: { first: 1, status: 'done' } })
	await waitFor(() => expect(titles(result.current.rows)).toEqual(['Book the courier']))
	server.use(graphql.query('Tasks', () => HttpResponse.error()))
	graph.refetch(['Tasks'])
	await waitFor(() => expect(result.current.isError).toBe(true))

	taskServer.release()
	await waitForAnsweredReads()

	expect(titles(result.current.rows)).toEqual(['Book the courier'])
	expect(result.current.isError).toBe(true)
})

test('keeps its rows when it is paused after a refresh failed', async () => {
	let isFailing = false
	server.use(
		graphql.query('Tasks', () =>
			isFailing
				? HttpResponse.json({ data: null, errors: [{ message: 'boom' }] })
				: HttpResponse.json({ data: { tasks: pageOf(rowsOf('Call the supplier'), false) } }),
		),
	)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, rerender } = renderSwitchable({ variables: { first: 1 } }, graph)
	await waitFor(() => expect(result.current.rows).toHaveLength(1))
	isFailing = true
	graph.refetch(['Tasks'])
	await waitFor(() => expect(result.current.isError).toBe(true))

	rerender({ variables: { first: 1 }, pause: true })

	await waitFor(() => expect(result.current.isError).toBe(false))
	expect(titles(result.current.rows)).toEqual(['Call the supplier'])
})

test('lists no row of the old list when the read of a new one fails', async () => {
	server.use(
		graphql.query('Tasks', ({ variables }) =>
			variables.status === 'done'
				? HttpResponse.json({ data: null, errors: [{ message: 'boom' }] })
				: HttpResponse.json({ data: { tasks: pageOf(rowsOf('Call the supplier'), false) } }),
		),
	)
	const { result, rerender } = renderConnection({ first: 1, status: 'open' })
	await waitFor(() => expect(titles(result.current.rows)).toEqual(['Call the supplier']))

	rerender({ variables: { first: 1, status: 'done' } })

	await waitFor(() => expect(result.current.isError).toBe(true))
	expect(result.current.rows).toEqual([])
	expect(result.current.data).toBeUndefined()
	expect(result.current.hasNextPage).toBe(false)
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

/** TaskRead is the status and the cursor of one tasks read the server received. */
interface TaskRead {
	status: string | null
	after: string | null
}

/**
 * Answers each status's list a page at a time after the cursor row, holding the first read a test names.
 * @param rowsOfStatus - Returns the rows the server lists for a status.
 * @param isKeysetCursor - Whether a cursor names a position, as the server's keyset does, rather than a row.
 * @returns The reads so far beside the check that picks the read to hold and its release.
 */
function serveTaskPagesByStatus(rowsOfStatus: (status: string | null) => TaskNode[], isKeysetCursor = false) {
	let release = () => {}
	const releasePromise = new Promise<void>((resolve) => {
		release = resolve
	})
	const taskServer = { reads: [] as TaskRead[], isReadToHold: (_read: TaskRead) => false, release: () => release() }
	server.use(
		graphql.query('Tasks', async ({ variables }) => {
			const read: TaskRead = {
				status: (variables.status as string | undefined) ?? null,
				after: (variables.after as string | null | undefined) ?? null,
			}
			taskServer.reads.push(read)
			if (taskServer.isReadToHold(read)) {
				taskServer.isReadToHold = () => false
				await releasePromise
			}
			const rows = rowsOfStatus(read.status)
			const start = startOf(rows, read.after, isKeysetCursor)
			const end = start + Number(variables.first)
			return HttpResponse.json({ data: { tasks: pageOf(rows.slice(start, end), end < rows.length) } })
		}),
	)
	return taskServer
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

test('keeps a page loaded while a reread runs listed after the reread lands', async () => {
	const listed = rowsOf('Call the supplier', 'Send the quote', 'Book the courier', 'File the report', 'Chase it')
	const gate = serveTaskPagesByStatus(() => listed)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result } = renderSwitchable({ variables: { first: 2 } }, graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.rows).toHaveLength(4))

	gate.isReadToHold =(read) => read.after === 'send'
	graph.refetch(['Tasks'])
	await waitFor(() => expect(gate.reads.filter((read) => read.after === 'send')).toHaveLength(2))
	void result.current.fetchNextPage()
	await waitForAnsweredReads()
	gate.release()

	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(listed)))
	await waitForAnsweredReads()
	expect(titles(result.current.rows)).toEqual(titles(listed))
	expect(result.current.hasNextPage).toBe(false)
})

test('reads no cursor of the old list when load more is pressed right after the variables change', async () => {
	const done = rowsOf('A1 done', 'A2 done', 'A3 done', 'Z1 done')
	const gate = serveTaskPagesByStatus(
		(status) => (status === 'done' ? done : rowsOf('M1 open', 'M2 open', 'M3 open')),
		true,
	)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, rerender } = renderSwitchable({ variables: { first: 2, status: 'open' } }, graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))

	gate.isReadToHold =(read) => read.status === 'done' && read.after === null
	rerender({ variables: { first: 2, status: 'done' } })
	await waitFor(() => expect(gate.reads.some((read) => read.status === 'done')).toBe(true))
	void result.current.fetchNextPage()
	await waitForAnsweredReads()
	gate.release()
	await waitForAnsweredReads()

	expect(gate.reads.filter((read) => read.status === 'done').map((read) => read.after)).not.toContain('m2')
	const shown = titles(result.current.rows)
	expect(shown).toEqual(['A1 done', 'A2 done', 'A3 done', 'Z1 done'].slice(0, shown.length))
})

test('reads a list from its first page again when the variables return to it', async () => {
	let open = rowsOf('Call the supplier', 'Send the quote', 'Book the courier')
	serveTaskPagesByStatus((status) => (status === 'done' ? rowsOf('Pay the invoice') : open))
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, rerender } = renderSwitchable({ variables: { first: 2, status: 'open' } }, graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.rows).toHaveLength(3))

	rerender({ variables: { first: 2, status: 'done' } })
	await waitFor(() => expect(titles(result.current.rows)).toEqual(['Pay the invoice']))
	open = rowsOf('Call the supplier', 'Send the quote')
	graph.refetch(['Tasks'])
	await waitForAnsweredReads()
	rerender({ variables: { first: 2, status: 'open' } })
	await waitForAnsweredReads()

	expect(titles(result.current.rows)).toEqual(['Call the supplier', 'Send the quote'])
})

test('reads nothing while paused when its list is refetched', async () => {
	const gate = serveTaskPagesByStatus(() => rowsOf('Call the supplier', 'Send the quote', 'Book the courier'))
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, rerender } = renderSwitchable({ variables: { first: 2 }, pause: false }, graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.rows).toHaveLength(3))

	rerender({ variables: { first: 2 }, pause: true })
	await waitForAnsweredReads()
	const before = gate.reads.length
	graph.refetch(['Tasks'])
	graph.refetch(['Tasks'])
	await waitForAnsweredReads()

	expect(gate.reads.slice(before)).toEqual([])
})

test('reads its loaded pages again once it resumes after its list was refetched while paused', async () => {
	let listed = rowsOf('Call the supplier', 'Send the quote', 'Book the courier')
	serveTaskPagesByStatus(() => listed)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, rerender } = renderSwitchable({ variables: { first: 2 }, pause: false }, graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.rows).toHaveLength(3))

	rerender({ variables: { first: 2 }, pause: true })
	await waitForAnsweredReads()
	listed = rowsOf('Call the supplier', 'Send the quote', 'File the report')
	graph.refetch(['Tasks'])
	await waitForAnsweredReads()
	rerender({ variables: { first: 2 }, pause: false })

	await waitFor(() =>
		expect(titles(result.current.rows)).toEqual(['Call the supplier', 'Send the quote', 'File the report']),
	)
})

test('leaves a refetch heard while paused to the resume when a next page lands in between', async () => {
	let listed = rowsOf('Call the supplier', 'Send the quote', 'Book the courier')
	const gate = serveTaskPagesByStatus(() => listed)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, rerender } = renderSwitchable({ variables: { first: 2 }, pause: false }, graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	gate.isReadToHold =(read) => read.after !== null
	void result.current.fetchNextPage()
	await waitFor(() => expect(gate.reads.some((read) => read.after !== null)).toBe(true))

	rerender({ variables: { first: 2 }, pause: true })
	await waitForAnsweredReads()
	graph.refetch(['Tasks'])
	const before = gate.reads.length
	gate.release()
	await waitForAnsweredReads()

	expect(gate.reads.slice(before)).toEqual([])
	listed = rowsOf('Call the supplier', 'Send the quote', 'File the report')
	rerender({ variables: { first: 2 }, pause: false })
	await waitFor(() =>
		expect(titles(result.current.rows)).toEqual(['Call the supplier', 'Send the quote', 'File the report']),
	)
})

test('reads nothing on resume when its list was not refetched while paused', async () => {
	const gate = serveTaskPagesByStatus(() => rowsOf('Call the supplier', 'Send the quote', 'Book the courier'))
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, rerender } = renderSwitchable({ variables: { first: 2 }, pause: false }, graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.rows).toHaveLength(3))

	rerender({ variables: { first: 2 }, pause: true })
	await waitForAnsweredReads()
	const before = gate.reads.length
	rerender({ variables: { first: 2 }, pause: false })
	await waitForAnsweredReads()

	expect(gate.reads.slice(before).filter((read) => read.after !== null)).toEqual([])
})

test('settles a burst of refetches on the newest list with one walk at a time', async () => {
	let listed = rowsOf('Call the supplier', 'Send the quote', 'Book the courier', 'File the report')
	const gate = serveTaskPagesByStatus(() => listed)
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
	await waitForAnsweredReads()
	await waitForAnsweredReads()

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
	serveTaskPagesByStatus(() => listed)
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
