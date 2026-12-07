// SPDX-License-Identifier: AGPL-3.0-or-later

import { renderHook, waitFor } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import type { ReactNode } from 'react'
import { gql } from 'urql'
import { expect, test, vi } from 'vitest'

import { GraphProvider } from '../GraphProvider'
import { createGraphClient } from '../graph'
import type { GraphClient } from '../graph'
import { HttpResponse, graphql, server } from '../testing'
import { useConnection } from '../useConnection'
import { firstTitleIn, pageOf, rowsOf, settle, startOf, tasksQuery, titles } from './taskPages'
import type { TaskNode } from './taskPages'

const renameTaskMutation = gql`
	mutation RenameTask($id: ID!, $title: String!) {
		renameTask(id: $id, title: $title) {
			id
			title
		}
	}
`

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

/**
 * Serves the rows, loads every page, then moves Book to the top and refetches while a reread reads past Send.
 * @param rowsBeforeMoving - The rows the server lists until Book moves to the top, an even count.
 * @returns The rows after moving, the server and the titles the screen showed after each commit.
 */
async function serveRowsAndMoveBookToTopDuringReread(rowsBeforeMoving: TaskNode[]) {
	const rowsAfterMoving = [...rowsOf('Book the courier'), ...rowsBeforeMoving.filter((row) => row.id !== 'book')]
	let listedRows = rowsBeforeMoving
	const taskServer = serveTaskPages(() => listedRows)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, titlesPerCommit } = await loadTwoPagesAndRecordTitles(graph)
	for (let rowCount = 6; rowCount <= rowsBeforeMoving.length; rowCount += 2) {
		void result.current.fetchNextPage()
		await waitFor(() => expect(result.current.rows).toHaveLength(rowCount))
	}
	const releaseInterruptedRead = taskServer.holdReadAfter('send')
	graph.refetch(['Tasks'])
	await waitFor(() => expect(taskServer.readCursors.filter((cursor) => cursor === 'send')).toHaveLength(2))
	listedRows = rowsAfterMoving
	const releaseNewerReread = taskServer.holdReadAfter('call')
	graph.refetch(['Tasks'])
	await waitFor(() => expect(firstTitleIn(result.current.data)).toBe('Book the courier'))
	releaseInterruptedRead()
	await waitFor(() => expect(taskServer.readCursors).toContain('call'))
	await settle()
	expect(result.current.isError).toBe(false)
	releaseNewerReread()
	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(rowsAfterMoving)))
	return { rowsAfterMoving, taskServer, titlesPerCommit }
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

/** Reports whether the recorded titles equal one of the row lists in full. */
function isWholeRowList(recordedTitles: string[], rowLists: TaskNode[][]) {
	return rowLists.some((rowList) => titles(rowList).join('\n') === recordedTitles.join('\n'))
}

/** Returns each recorded title list that does not equal a whole row list. */
function titleListsNotWholeRowList(titlesPerCommit: string[][], rowLists: TaskNode[][]) {
	return titlesPerCommit.filter((recordedTitles) => !isWholeRowList(recordedTitles, rowLists))
}

/** Expects title lists to start a row list until one is a whole row list, later ones whole, and none to shrink. */
function expectNoRowLeftOut(titlesPerCommit: string[][], rowLists: TaskNode[][]) {
	const indexOfFirstWholeRowList = titlesPerCommit.findIndex((recordedTitles) =>
		isWholeRowList(recordedTitles, rowLists),
	)
	expect(indexOfFirstWholeRowList).toBeGreaterThanOrEqual(0)
	const listsUpToFirstWholeRowList = titlesPerCommit.slice(0, indexOfFirstWholeRowList + 1)
	expect(titleListsNotPrefixOfAnyRowList(listsUpToFirstWholeRowList, rowLists)).toEqual([])
	expect(titleListsNotWholeRowList(titlesPerCommit.slice(indexOfFirstWholeRowList), rowLists)).toEqual([])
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
	await waitFor(() => expect(taskServer.readCursors).toContain('call'))
	expect(titles(result.current.rows)).toEqual(titles(rowsBeforeAdding))
	releaseReread()

	await expectRowsAfterAddingWithNoRowLeftOut()
})

test('leaves no row out when a newer refetch comes while a reread runs', async () => {
	const rowsBeforeMoving = rowsOf('Call the supplier', 'Send the quote', 'Book the courier', 'File the report')

	const { rowsAfterMoving, titlesPerCommit } = await serveRowsAndMoveBookToTopDuringReread(rowsBeforeMoving)

	expectNoRowLeftOut(titlesPerCommit, [rowsBeforeMoving, rowsAfterMoving])
})

test('reads no further page in a reread that a newer refetch interrupts', async () => {
	const rowsBeforeMoving = rowsOf(
		'Call the supplier',
		'Send the quote',
		'Book the courier',
		'File the report',
		'Chase it',
		'Pay it',
	)

	const { taskServer } = await serveRowsAndMoveBookToTopDuringReread(rowsBeforeMoving)

	const cursorsWhileLoading = ['send', 'file']
	const cursorsOfInterruptedReread = ['send']
	const cursorsOfNewerReread = ['call', 'file']
	expect(taskServer.readCursors.filter((cursor) => cursor !== null)).toEqual([
		...cursorsWhileLoading,
		...cursorsOfInterruptedReread,
		...cursorsOfNewerReread,
	])
})

test('keeps the newest copy of a row that leaves the first page while a reread runs', async () => {
	const rowsBeforeAdding = rowsOf('Call the supplier', 'Send the quote', 'Book the courier', 'File the report')
	const rowsAfterAdding = [...rowsOf('Approve the pricing'), ...rowsBeforeAdding]
	let listedRows = rowsBeforeAdding
	const taskServer = serveTaskPages(() => listedRows)
	serveTaskRename(taskServer)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, titlesPerCommit } = await loadTwoPagesAndRecordTitles(graph)
	const releaseInterruptedRead = taskServer.holdReadAfter('call')
	listedRows = rowsAfterAdding
	graph.refetch(['Tasks'])
	await waitFor(() => expect(firstTitleIn(result.current.data)).toBe('Approve the pricing'))
	await waitFor(() => expect(taskServer.readCursors).toContain('call'))

	await renameTask(graph, 'call', 'Call the supplier back')
	const renamedRowsBeforeAdding = [...rowsOf('Call the supplier back'), ...rowsBeforeAdding.slice(1)]
	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(renamedRowsBeforeAdding)))
	listedRows = [...rowsOf('Ask the bank'), ...rowsAfterAdding]
	const releaseNewerReread = taskServer.holdReadAfter('approve')
	graph.refetch(['Tasks'])
	await waitFor(() => expect(firstTitleIn(result.current.data)).toBe('Ask the bank'))
	releaseInterruptedRead()
	await waitFor(() => expect(taskServer.readCursors).toContain('approve'))
	await settle()
	expect(result.current.isError).toBe(false)
	releaseNewerReread()

	const renamedRowsAfterAdding = [...rowsOf('Approve the pricing'), ...renamedRowsBeforeAdding]
	const renamedRowsAfterSecondAdd = [...rowsOf('Ask the bank'), ...renamedRowsAfterAdding]
	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(renamedRowsAfterSecondAdd)))
	expect(listsShowingOldTitleAfterNew(titlesPerCommit, 'Call the supplier', 'Call the supplier back')).toEqual([])
	const rowLists = [rowsBeforeAdding, rowsAfterAdding, renamedRowsBeforeAdding, renamedRowsAfterAdding]
	expectNoRowLeftOut(titlesPerCommit, [...rowLists, renamedRowsAfterSecondAdd])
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
