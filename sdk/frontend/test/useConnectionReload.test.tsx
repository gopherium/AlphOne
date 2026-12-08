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
import type { ConnectionResult } from '../useConnection'
import { firstTitleIn, pageOf, rowsOf, startOf, tasksQuery, titles, waitForAnsweredReads } from './taskPages'
import type { TaskNode } from './taskPages'

/** ConnectionFlags are the Load more and error flags the screen shows after a commit. */
type ConnectionFlags = Pick<ConnectionResult<TaskNode>, 'isFetchingNextPage' | 'hasNextPage' | 'isError'>

/** renameTaskMutation renames one task by its id. */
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
 * @returns The cursors read, the holds of a read after a cursor and of the answer to a read sending no after variable,
 * the two read failure switches, renamed titles.
 */
function serveTaskPages(rowsToServe: () => TaskNode[]) {
	const readCursors: (string | null)[] = []
	const releasePromisesByCursor = new Map<string | null, Promise<void>>()
	const answerReleasePromisesOfReadsWithoutAfter: Promise<void>[] = []
	const titleAfterRenameById = new Map<string, string>()
	const cursorsToFailOnce = new Set<string | null>()
	let isFailingCursorReads = false
	const isFailingReadAfter = (cursor: string | null) =>
		(isFailingCursorReads && cursor !== null) || cursorsToFailOnce.has(cursor)
	const answerBodyOfReadAfter = (cursor: string | null, pageSize: number) => {
		if (isFailingReadAfter(cursor)) {
			cursorsToFailOnce.delete(cursor)
			return { data: null, errors: [{ message: 'boom' }] }
		}
		const rows = rowsToServe().map((row) => ({ ...row, title: titleAfterRenameById.get(row.id) ?? row.title }))
		const start = startOf(rows, cursor, false)
		const end = start + pageSize
		return { data: { tasks: pageOf(rows.slice(start, end), end < rows.length) } }
	}
	server.use(
		graphql.query('Tasks', async ({ variables }) => {
			const cursor = (variables.after as string | null | undefined) ?? null
			readCursors.push(cursor)
			const answerReleasePromise =
				variables.after === undefined ? answerReleasePromisesOfReadsWithoutAfter.shift() : undefined
			if (answerReleasePromise !== undefined) {
				const answerBody = answerBodyOfReadAfter(cursor, Number(variables.first))
				await answerReleasePromise
				return HttpResponse.json(answerBody)
			}
			const releasePromise = releasePromisesByCursor.get(cursor)
			if (releasePromise !== undefined) {
				releasePromisesByCursor.delete(cursor)
				await releasePromise
			}
			return HttpResponse.json(answerBodyOfReadAfter(cursor, Number(variables.first)))
		}),
	)
	return {
		readCursors,
		titleAfterRenameById,
		holdReadAfter: (cursor: string | null) => {
			const { promise, release } = promiseWithRelease()
			releasePromisesByCursor.set(cursor, promise)
			return release
		},
		holdAnswerToNextReadWithoutAfter: () => {
			const { promise, release } = promiseWithRelease()
			answerReleasePromisesOfReadsWithoutAfter.push(promise)
			return release
		},
		failCursorReads: () => {
			isFailingCursorReads = true
		},
		failNextReadAfter: (cursor: string | null) => {
			cursorsToFailOnce.add(cursor)
		},
	}
}

/**
 * Returns a promise beside the function that resolves it.
 * @returns The promise and its release.
 */
function promiseWithRelease() {
	let release = () => {}
	const promise = new Promise<void>((resolve) => {
		release = resolve
	})
	return { promise, release: () => release() }
}

/**
 * Answers the task rename with the task under its new title, which the task server lists from then on.
 * @param taskServer - The task server whose renamed titles the rename records.
 */
function serveTaskRename(taskServer: { titleAfterRenameById: Map<string, string> }) {
	server.use(
		graphql.mutation('RenameTask', ({ variables }) => {
			const task = { __typename: 'Task', id: variables.id as string, title: variables.title as string }
			taskServer.titleAfterRenameById.set(task.id, task.title)
			return HttpResponse.json({ data: { renameTask: task } })
		}),
	)
}

/**
 * Reads the tasks on pages of two, recording the titles and the flags the screen shows after each commit.
 * @param titlesPerCommit - The list the titles of each commit are added to.
 * @param flagsPerCommit - The list the flags of each commit are added to.
 * @param isPaused - Whether the connection is paused.
 * @returns The connection.
 */
function useConnectionRecordingTitlesAndFlags(
	titlesPerCommit: string[][],
	flagsPerCommit: ConnectionFlags[],
	isPaused: boolean,
) {
	const connection = useConnection({
		query: tasksQuery,
		variables: { first: 2 },
		pause: isPaused,
		select: (data: { tasks: unknown }) => data.tasks as { edges: { node: TaskNode }[]; pageInfo: never },
	})
	useLayoutEffect(() => {
		titlesPerCommit.push(titles(connection.rows))
		const { isFetchingNextPage, hasNextPage, isError } = connection
		flagsPerCommit.push({ isFetchingNextPage, hasNextPage, isError })
	})
	return connection
}

/**
 * Renders the recording hook inside the graph client, unpaused until a test rerenders it.
 * @param graph - The graph client the hook reads through.
 * @returns The render, its rerender and the titles and flags per commit.
 */
function renderAndRecordTitlesAndFlags(graph: GraphClient) {
	const titlesPerCommit: string[][] = []
	const flagsPerCommit: ConnectionFlags[] = []
	function Wrapper({ children }: { children: ReactNode }) {
		return <GraphProvider graph={graph}>{children}</GraphProvider>
	}
	const { result, rerender } = renderHook(
		(props: { isPaused: boolean }) =>
			useConnectionRecordingTitlesAndFlags(titlesPerCommit, flagsPerCommit, props.isPaused),
		{ wrapper: Wrapper, initialProps: { isPaused: false } },
	)
	return { result, rerender, titlesPerCommit, flagsPerCommit }
}

/**
 * Renders the recording hook and loads the second page of the rows served.
 * @param graph - The graph client the hook reads through.
 * @returns The render, its rerender and the titles and flags per commit.
 */
async function loadTwoPagesAndRecordTitlesAndFlags(graph: GraphClient) {
	const { result, rerender, titlesPerCommit, flagsPerCommit } = renderAndRecordTitlesAndFlags(graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.rows).toHaveLength(4))
	return { result, rerender, titlesPerCommit, flagsPerCommit }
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
	const { result, rerender, titlesPerCommit } = await loadTwoPagesAndRecordTitlesAndFlags(graph)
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
	const { result, titlesPerCommit } = await loadTwoPagesAndRecordTitlesAndFlags(graph)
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
	await waitForAnsweredReads()
	expect(result.current.isError).toBe(false)
	releaseNewerReread()
	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(rowsAfterMoving)))
	return { rowsAfterMoving, taskServer, titlesPerCommit }
}

/**
 * Returns the recorded title lists that show the old title after one showed the new title.
 * @param titlesPerCommit - The titles recorded after each commit.
 * @param oldTitle - The title before the rename.
 * @param newTitle - The title after the rename.
 * @returns The title lists, empty when none shows the old title after the new one.
 */
function listsShowingOldTitleAfterNew(titlesPerCommit: string[][], oldTitle: string, newTitle: string) {
	const firstNewTitleIndex = titlesPerCommit.findIndex((recordedTitles) => recordedTitles.includes(newTitle))
	return titlesPerCommit.filter(
		(recordedTitles, index) => index > firstNewTitleIndex && recordedTitles.includes(oldTitle),
	)
}

/**
 * Returns each recorded title list that is not the start of any row list.
 * @param titlesPerCommit - The titles recorded after each commit.
 * @param rowLists - The row lists the server listed.
 * @returns The title lists, empty when each starts a row list.
 */
function titleListsNotPrefixOfAnyRowList(titlesPerCommit: string[][], rowLists: TaskNode[][]) {
	return titlesPerCommit.filter(
		(recordedTitles) =>
			!rowLists.some(
				(rowList) => titles(rowList).slice(0, recordedTitles.length).join('\n') === recordedTitles.join('\n'),
			),
	)
}

/**
 * Returns each recorded title list that holds fewer titles than the list recorded before it.
 * @param titlesPerCommit - The titles recorded after each commit.
 * @returns The title lists, empty when no list shrinks.
 */
function titleListsShorterThanPrevious(titlesPerCommit: string[][]) {
	return titlesPerCommit.filter(
		(recordedTitles, index) => index > 0 && recordedTitles.length < titlesPerCommit[index - 1].length,
	)
}

/**
 * Reports whether the recorded titles equal one of the row lists in full.
 * @param recordedTitles - The titles recorded after one commit.
 * @param rowLists - The row lists the server listed.
 * @returns Whether the titles are a whole row list.
 */
function isWholeRowList(recordedTitles: string[], rowLists: TaskNode[][]) {
	return rowLists.some((rowList) => titles(rowList).join('\n') === recordedTitles.join('\n'))
}

/**
 * Returns each recorded title list that does not equal a whole row list.
 * @param titlesPerCommit - The titles recorded after each commit.
 * @param rowLists - The row lists the server listed.
 * @returns The title lists, empty when each is a whole row list.
 */
function titleListsNotWholeRowList(titlesPerCommit: string[][], rowLists: TaskNode[][]) {
	return titlesPerCommit.filter((recordedTitles) => !isWholeRowList(recordedTitles, rowLists))
}

/**
 * Returns each recorded title list, from the first one that shows the newest row list in full, that is not that list.
 * @param titlesPerCommit - The titles recorded after each commit.
 * @param rowLists - The row lists the server listed, the newest last.
 * @returns The title lists, empty when the newest row list stays once it shows.
 */
function titleListsNotNewestAfterItShows(titlesPerCommit: string[][], rowLists: TaskNode[][]) {
	const rowListsWithNewestOnly = rowLists.slice(-1)
	const indexOfNewestRowList = titlesPerCommit.findIndex((recordedTitles) =>
		isWholeRowList(recordedTitles, rowListsWithNewestOnly),
	)
	const listsFromNewestRowList = indexOfNewestRowList < 0 ? [] : titlesPerCommit.slice(indexOfNewestRowList)
	return titleListsNotWholeRowList(listsFromNewestRowList, rowListsWithNewestOnly)
}

/**
 * Expects title lists to start a row list until one is whole, then whole, the newest kept once shown, none shrinking.
 * @param titlesPerCommit - The titles recorded after each commit.
 * @param rowLists - The row lists the server listed, the newest last.
 */
function expectNoRowLeftOut(titlesPerCommit: string[][], rowLists: TaskNode[][]) {
	const indexOfFirstWholeRowList = titlesPerCommit.findIndex((recordedTitles) =>
		isWholeRowList(recordedTitles, rowLists),
	)
	expect(indexOfFirstWholeRowList).toBeGreaterThanOrEqual(0)
	const listsUpToFirstWholeRowList = titlesPerCommit.slice(0, indexOfFirstWholeRowList + 1)
	expect(titleListsNotPrefixOfAnyRowList(listsUpToFirstWholeRowList, rowLists)).toEqual([])
	expect(titleListsNotWholeRowList(titlesPerCommit.slice(indexOfFirstWholeRowList), rowLists)).toEqual([])
	expect(titleListsNotNewestAfterItShows(titlesPerCommit, rowLists)).toEqual([])
	expect(titleListsShorterThanPrevious(titlesPerCommit)).toEqual([])
}

/**
 * Renames a task through the graph client.
 * @param graph - The graph client the rename goes through.
 * @param id - The task's id.
 * @param title - The task's new title.
 */
async function renameTask(graph: GraphClient, id: string, title: string) {
	await graph.client.mutation(renameTaskMutation, { id, title }).toPromise()
}

test('shows a changed first page row at once after loading more', async () => {
	const listedRows = rowsOf('Call the supplier', 'Send the quote', 'Book the courier', 'File the report')
	const taskServer = serveTaskPages(() => listedRows)
	serveTaskRename(taskServer)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result } = await loadTwoPagesAndRecordTitlesAndFlags(graph)

	await renameTask(graph, 'call', 'Call the supplier back')

	await waitFor(() => expect(titles(result.current.rows)[0]).toBe('Call the supplier back'))
	await waitForAnsweredReads()
	expect(taskServer.readCursors).toEqual([null, null, 'send'])
})

test('keeps the newest copy of a first page row while a reread drops it from the list', async () => {
	let listedRows = rowsOf('Call the supplier', 'Send the quote', 'Book the courier', 'File the report')
	const taskServer = serveTaskPages(() => listedRows)
	serveTaskRename(taskServer)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, titlesPerCommit } = await loadTwoPagesAndRecordTitlesAndFlags(graph)
	await renameTask(graph, 'call', 'Call the supplier back')
	await waitFor(() => expect(titles(result.current.rows)[0]).toBe('Call the supplier back'))

	listedRows = rowsOf('Send the quote', 'Book the courier', 'File the report')
	const releaseReread = taskServer.holdReadAfter('book')
	graph.refetch(['Tasks'])
	await waitFor(() => expect(firstTitleIn(result.current.data)).toBe('Send the quote'))
	await waitFor(() => expect(taskServer.readCursors).toContain('book'))
	await waitForAnsweredReads()
	releaseReread()

	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(listedRows)))
	expect(listsShowingOldTitleAfterNew(titlesPerCommit, 'Call the supplier', 'Call the supplier back')).toEqual([])
})

test('keeps a first page row change that lands while the next page is in flight', async () => {
	const listedRows = rowsOf('Call the supplier', 'Send the quote', 'Book the courier', 'File the report')
	const taskServer = serveTaskPages(() => listedRows)
	serveTaskRename(taskServer)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, titlesPerCommit } = renderAndRecordTitlesAndFlags(graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	const releaseNextPage = taskServer.holdReadAfter('send')
	void result.current.fetchNextPage()
	await waitFor(() => expect(taskServer.readCursors).toContain('send'))

	await renameTask(graph, 'call', 'Call the supplier back')
	await waitFor(() => expect(titles(result.current.rows)[0]).toBe('Call the supplier back'))
	releaseNextPage()

	await waitFor(() => expect(result.current.rows).toHaveLength(4))
	await waitForAnsweredReads()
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
	const { result, titlesPerCommit } = await loadTwoPagesAndRecordTitlesAndFlags(graph)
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
	const { result, titlesPerCommit } = renderAndRecordTitlesAndFlags(graph)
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
	await waitForAnsweredReads()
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
	const { result, titlesPerCommit } = await loadTwoPagesAndRecordTitlesAndFlags(graph)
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
	await waitForAnsweredReads()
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
	await waitForAnsweredReads()
	addRowAtTopAndRefetch()
	const releaseReread = taskServer.holdReadAfter('call')
	rerender({ isPaused: false })
	await waitFor(() => expect(firstTitleIn(result.current.data)).toBe('Approve the pricing'))
	await waitFor(() => expect(taskServer.readCursors).toContain('call'))
	await waitForAnsweredReads()
	releaseReread()

	await expectRowsAfterAddingWithNoRowLeftOut()
})

/** threePagesOfRows are six rows the server lists on three pages of two. */
const threePagesOfRows = rowsOf(
	'Call the supplier',
	'Send the quote',
	'Book the courier',
	'File the report',
	'Chase it',
	'Pay it',
)

/** fourPagesOfRows are eight rows the server lists on four pages of two. */
const fourPagesOfRows = [...threePagesOfRows, ...rowsOf('Quote the job', 'Renew the contract')]

/**
 * Returns the rows with the row of the given id moved to the top.
 * @param rows - The rows.
 * @param id - The id of the row to move.
 * @returns The rows, the given row first.
 */
function rowsWithRowAtTop(rows: TaskNode[], id: string) {
	return [...rows.filter((row) => row.id === id), ...rows.filter((row) => row.id !== id)]
}

/**
 * Serves the rows, loads two pages, lists the changed rows and refetches while the Load more read after File waits.
 * @param rowsBeforeChange - The rows the server lists until the refetch, File the fourth.
 * @param rowsAfterChange - The rows the server lists from the refetch on.
 * @returns The server, the render, the titles and flags per commit, the commit count before the press and the release.
 */
async function serveRowsAndRefetchDuringLoadMore(rowsBeforeChange: TaskNode[], rowsAfterChange: TaskNode[]) {
	let listedRows = rowsBeforeChange
	const taskServer = serveTaskPages(() => listedRows)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, titlesPerCommit, flagsPerCommit } = await loadTwoPagesAndRecordTitlesAndFlags(graph)
	const releaseLoadMoreRead = taskServer.holdReadAfter('file')
	const commitCountBeforePress = flagsPerCommit.length
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.isFetchingNextPage).toBe(true))
	listedRows = rowsAfterChange
	graph.refetch(['Tasks'])
	await waitFor(() => expect(firstTitleIn(result.current.data)).toBe(rowsAfterChange[0].title))
	return { taskServer, result, titlesPerCommit, flagsPerCommit, commitCountBeforePress, releaseLoadMoreRead }
}

/**
 * Returns the flags, recorded from the press until the whole row list shows, that stop the spinner or hide Load more.
 * @param recordedCommits - The titles and the flags recorded after each commit.
 * @param commitCountBeforePress - The count of commits recorded before the Load more press.
 * @param rowList - The rows the screen shows in full once the next page lands.
 * @returns The flags, empty when Load more spins and shows until then.
 */
function flagsEndingLoadMoreEarly(
	recordedCommits: { titlesPerCommit: string[][]; flagsPerCommit: ConnectionFlags[] },
	commitCountBeforePress: number,
	rowList: TaskNode[],
) {
	const wholeListIndex = recordedCommits.titlesPerCommit.findIndex(
		(recordedTitles, index) => index >= commitCountBeforePress && isWholeRowList(recordedTitles, [rowList]),
	)
	return recordedCommits.flagsPerCommit
		.slice(commitCountBeforePress, wholeListIndex)
		.filter((flags) => !flags.isFetchingNextPage || !flags.hasNextPage)
}

test('leaves no row out when a refetch comes while a Load more reads', async () => {
	const rowsAfterMoving = rowsWithRowAtTop(threePagesOfRows, 'chase')
	const { result, titlesPerCommit, releaseLoadMoreRead } = await serveRowsAndRefetchDuringLoadMore(
		threePagesOfRows,
		rowsAfterMoving,
	)

	releaseLoadMoreRead()

	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(rowsAfterMoving)))
	expectNoRowLeftOut(titlesPerCommit, [threePagesOfRows, rowsAfterMoving])
})

test('reads the next page again after a reload that interrupts a Load more', async () => {
	const rowsAfterMoving = rowsWithRowAtTop(fourPagesOfRows, 'chase')
	const { taskServer, result, titlesPerCommit, flagsPerCommit, commitCountBeforePress, releaseLoadMoreRead } =
		await serveRowsAndRefetchDuringLoadMore(fourPagesOfRows, rowsAfterMoving)

	releaseLoadMoreRead()

	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(rowsAfterMoving)))
	const cursorsWhileLoading = [null, null, 'send', 'file']
	const cursorsOfReload = [null, null, 'call', 'book']
	const cursorsOfNextPageReadAgain = ['pay']
	expect(taskServer.readCursors).toEqual([...cursorsWhileLoading, ...cursorsOfReload, ...cursorsOfNextPageReadAgain])
	expectNoRowLeftOut(titlesPerCommit, [fourPagesOfRows, rowsAfterMoving])
	const recordedCommits = { titlesPerCommit, flagsPerCommit }
	expect(flagsEndingLoadMoreEarly(recordedCommits, commitCountBeforePress, rowsAfterMoving)).toEqual([])
})

test('stops loading when the reload leaves no page to read', async () => {
	const rowsAfterRemoving = threePagesOfRows.filter((row) => row.id !== 'send' && row.id !== 'chase')
	const { result, titlesPerCommit, releaseLoadMoreRead } = await serveRowsAndRefetchDuringLoadMore(
		threePagesOfRows,
		rowsAfterRemoving,
	)

	releaseLoadMoreRead()

	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(rowsAfterRemoving)))
	await waitForAnsweredReads()
	expectNoRowLeftOut(titlesPerCommit, [threePagesOfRows, rowsAfterRemoving])
	expect(result.current.isFetchingNextPage).toBe(false)
	expect(result.current.hasNextPage).toBe(false)
})

test('reads a failed Load more again without an error when a reload interrupts it', async () => {
	const rowsAfterMoving = rowsWithRowAtTop(fourPagesOfRows, 'chase')
	const { taskServer, result, flagsPerCommit, releaseLoadMoreRead } = await serveRowsAndRefetchDuringLoadMore(
		fourPagesOfRows,
		rowsAfterMoving,
	)
	taskServer.failNextReadAfter('file')

	releaseLoadMoreRead()

	await waitFor(() => expect(result.current.isFetchingNextPage).toBe(false))
	expect(flagsPerCommit.filter((flags) => flags.isError)).toEqual([])
	expect(taskServer.readCursors.at(-1)).toBe('pay')
	expect(titles(result.current.rows)).toEqual(titles(rowsAfterMoving))
})

test('leaves no row out when a reload interrupts the first Load more while the first page is read again', async () => {
	const rowsAfterMoving = rowsWithRowAtTop(threePagesOfRows, 'chase')
	let listedRows = threePagesOfRows
	const taskServer = serveTaskPages(() => listedRows)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, titlesPerCommit } = renderAndRecordTitlesAndFlags(graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	const releaseLoadMoreRead = taskServer.holdReadAfter('send')
	void result.current.fetchNextPage()
	await waitFor(() => expect(taskServer.readCursors).toContain('send'))
	listedRows = rowsAfterMoving
	const releaseFirstPageRead = taskServer.holdReadAfter(null)
	graph.refetch(['Tasks'])
	await waitFor(() => expect(taskServer.readCursors.filter((cursor) => cursor === null)).toHaveLength(3))

	releaseLoadMoreRead()
	await waitFor(() => expect(result.current.isFetchingNextPage).toBe(false))
	releaseFirstPageRead()
	await waitForAnsweredReads()

	const firstTwoPagesAfterMoving = rowsAfterMoving.slice(0, 4)
	expect(titles(result.current.rows)).toEqual(titles(firstTwoPagesAfterMoving))
	expectNoRowLeftOut(titlesPerCommit, [threePagesOfRows, firstTwoPagesAfterMoving])
	expect(taskServer.readCursors).toEqual([null, null, 'send', null, null, 'call'])
})

/**
 * Waits until the spinner of a Load more press has shown and stopped, then lets the reads already answered land.
 * @param flagsPerCommit - The flags recorded after each commit.
 * @param commitCountBeforePress - The count of commits recorded before the Load more press.
 */
async function waitForLoadMoreToEnd(flagsPerCommit: ConnectionFlags[], commitCountBeforePress: number) {
	await waitFor(() => {
		expect(flagsPerCommit.slice(commitCountBeforePress).some((flags) => flags.isFetchingNextPage)).toBe(true)
		expect(flagsPerCommit.at(-1)?.isFetchingNextPage).toBe(false)
	})
	await waitForAnsweredReads()
}

/**
 * Loads two of four pages, then moves Chase to the top and refetches during a Load more whose reload fails once.
 * @returns The rows after moving, the server, the render, the titles and flags per commit, the count before the press.
 */
async function serveRowsAndFailRereadDuringLoadMore() {
	const rowsAfterMoving = rowsWithRowAtTop(fourPagesOfRows, 'chase')
	const { taskServer, result, titlesPerCommit, flagsPerCommit, commitCountBeforePress, releaseLoadMoreRead } =
		await serveRowsAndRefetchDuringLoadMore(fourPagesOfRows, rowsAfterMoving)
	taskServer.failNextReadAfter('call')
	releaseLoadMoreRead()
	await waitForLoadMoreToEnd(flagsPerCommit, commitCountBeforePress)
	return { rowsAfterMoving, taskServer, result, titlesPerCommit, flagsPerCommit, commitCountBeforePress }
}

/** rowsOfFirstTwoPages are the rows of the first two pages the server lists before a reload. */
const rowsOfFirstTwoPages = fourPagesOfRows.slice(0, 4)

test('shows the new reading when a reload that removes rows interrupts the first Load more', async () => {
	const rowsBeforeRemoving = rowsOf(
		'Call the supplier',
		'Send the quote',
		'Book the courier',
		'File the report',
		'Pay it',
		'Quote the job',
	)
	const rowsAfterRemoving = rowsBeforeRemoving.slice(2)
	let listedRows = rowsBeforeRemoving
	const taskServer = serveTaskPages(() => listedRows)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, titlesPerCommit, flagsPerCommit } = renderAndRecordTitlesAndFlags(graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	const releaseLoadMoreRead = taskServer.holdReadAfter('send')
	const commitCountBeforePress = flagsPerCommit.length
	void result.current.fetchNextPage()
	await waitFor(() => expect(taskServer.readCursors).toContain('send'))

	listedRows = rowsAfterRemoving
	graph.refetch(['Tasks'])
	releaseLoadMoreRead()
	await waitForLoadMoreToEnd(flagsPerCommit, commitCountBeforePress)

	expect(titles(result.current.rows)).toEqual(titles(rowsAfterRemoving))
	expect(result.current.hasNextPage).toBe(false)
	expectNoRowLeftOut(titlesPerCommit, [rowsBeforeRemoving, rowsAfterRemoving])
})

test('shows a new first row when Load more is pressed during a reload, then reads only the next page', async () => {
	const rowsBeforeAdding = threePagesOfRows.filter((row) => row.id !== 'chase')
	const rowsAfterAdding = rowsWithRowAtTop(threePagesOfRows, 'chase')
	let listedRows = rowsBeforeAdding
	const taskServer = serveTaskPages(() => listedRows)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, titlesPerCommit } = renderAndRecordTitlesAndFlags(graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	listedRows = rowsAfterAdding
	const releaseFirstPageRead = taskServer.holdReadAfter(null)
	graph.refetch(['Tasks'])
	await waitFor(() => expect(taskServer.readCursors).toEqual([null, null]))

	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.rows).toHaveLength(4))
	releaseFirstPageRead()
	await waitFor(() => expect(firstTitleIn(result.current.data)).toBe('Chase it'))
	await waitForAnsweredReads()

	expect(titles(result.current.rows)).toEqual(titles(rowsAfterAdding).slice(0, 4))
	const listsPastFirstPageWithoutChase = titlesPerCommit.filter(
		(recordedTitles) => recordedTitles.length > 2 && !recordedTitles.includes('Chase it'),
	)
	expect(listsPastFirstPageWithoutChase).toEqual([])
	const readCountBeforeNextPress = taskServer.readCursors.length
	void result.current.fetchNextPage()
	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(rowsAfterAdding)))
	await waitForAnsweredReads()
	expect(taskServer.readCursors.slice(readCountBeforeNextPress)).toEqual(['book'])
})

test('keeps the loaded rows and shows the error when the reload after an interrupted Load more fails', async () => {
	const { taskServer, titlesPerCommit, flagsPerCommit, commitCountBeforePress } =
		await serveRowsAndFailRereadDuringLoadMore()

	const titlesSincePress = titlesPerCommit.slice(commitCountBeforePress)
	expect(titleListsNotWholeRowList(titlesSincePress, [rowsOfFirstTwoPages])).toEqual([])
	expect(flagsPerCommit.at(-1)).toEqual({ isFetchingNextPage: false, hasNextPage: true, isError: true })
	expect(taskServer.readCursors.filter((cursor) => cursor === 'file')).toHaveLength(1)
})

test('reads the list again before the next page when Load more is pressed after a failed reload', async () => {
	const { rowsAfterMoving, taskServer, result, titlesPerCommit, flagsPerCommit } =
		await serveRowsAndFailRereadDuringLoadMore()
	const commitCountBeforePress = flagsPerCommit.length
	const readCountBeforePress = taskServer.readCursors.length

	void result.current.fetchNextPage()
	await waitForLoadMoreToEnd(flagsPerCommit, commitCountBeforePress)

	expect(titles(result.current.rows)).toEqual(titles(rowsAfterMoving))
	expect(result.current.isError).toBe(false)
	const cursorsOfReload = [null, 'call', 'book']
	const cursorsOfNextPage = ['pay']
	expect(taskServer.readCursors.slice(readCountBeforePress)).toEqual([...cursorsOfReload, ...cursorsOfNextPage])
	expectNoRowLeftOut(titlesPerCommit, [fourPagesOfRows, rowsAfterMoving])
	const recordedCommits = { titlesPerCommit, flagsPerCommit }
	expect(flagsEndingLoadMoreEarly(recordedCommits, commitCountBeforePress, rowsAfterMoving)).toEqual([])
})

test('adds no page when the reload before a Load more fails again', async () => {
	const { taskServer, result, flagsPerCommit } = await serveRowsAndFailRereadDuringLoadMore()
	const commitCountBeforePress = flagsPerCommit.length
	const readCountBeforePress = taskServer.readCursors.length
	taskServer.failNextReadAfter('call')

	void result.current.fetchNextPage()
	await waitForLoadMoreToEnd(flagsPerCommit, commitCountBeforePress)

	expect(titles(result.current.rows)).toEqual(titles(rowsOfFirstTwoPages))
	expect(flagsPerCommit.at(-1)).toEqual({ isFetchingNextPage: false, hasNextPage: true, isError: true })
	expect(taskServer.readCursors.slice(readCountBeforePress)).toEqual([null, 'call'])
})

test('forgets a Load more pressed while a reload runs when that reload fails', async () => {
	let listedRows = fourPagesOfRows
	const taskServer = serveTaskPages(() => listedRows)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, titlesPerCommit, flagsPerCommit } = await loadTwoPagesAndRecordTitlesAndFlags(graph)
	listedRows = rowsWithRowAtTop(fourPagesOfRows, 'chase')
	taskServer.failNextReadAfter('call')
	const releaseReadOfReread = taskServer.holdReadAfter('call')
	const commitCountBeforeReload = flagsPerCommit.length
	graph.refetch(['Tasks'])
	await waitFor(() => expect(taskServer.readCursors).toContain('call'))
	const commitCountBeforePress = flagsPerCommit.length

	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.isFetchingNextPage).toBe(true))
	releaseReadOfReread()
	await waitFor(() => expect(flagsPerCommit.slice(commitCountBeforePress).some((flags) => flags.isError)).toBe(true))
	await waitForAnsweredReads()

	expect(titleListsNotWholeRowList(titlesPerCommit.slice(commitCountBeforeReload), [rowsOfFirstTwoPages])).toEqual([])
	const flagsSincePress = flagsPerCommit.slice(commitCountBeforePress)
	const flagsUntilError = flagsSincePress.slice(0, flagsSincePress.findIndex((flags) => flags.isError))
	expect(flagsUntilError.length).toBeGreaterThan(0)
	expect(flagsUntilError.filter((flags) => !flags.isFetchingNextPage)).toEqual([])
	expect(flagsPerCommit.at(-1)).toEqual({ isFetchingNextPage: false, hasNextPage: true, isError: true })
	expect(taskServer.readCursors).not.toContain('file')
})

test('reads the first page and the page after it on the first Load more', async () => {
	const rowsBeforeAdding = rowsOf('Call the supplier', 'Send the quote', 'Book the courier', 'File the report')
	const rowsAfterAdding = [...rowsOf('Approve the pricing'), ...rowsBeforeAdding]
	let listedRows = rowsBeforeAdding
	const taskServer = serveTaskPages(() => listedRows)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result } = renderAndRecordTitlesAndFlags(graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	listedRows = rowsAfterAdding
	const readCountBeforePress = taskServer.readCursors.length

	void result.current.fetchNextPage()

	await waitFor(() => expect(result.current.rows).toHaveLength(4))
	await waitForAnsweredReads()
	expect(taskServer.readCursors.slice(readCountBeforePress)).toEqual([null, 'call'])
	expect(titles(result.current.rows)).toEqual(titles(rowsAfterAdding).slice(0, 4))
})

/**
 * Serves three rows, removes Book, then presses a first Load more that finds the whole list on one page.
 * @returns The rows left, the server, the graph client, the render, the titles and flags per commit, the read count
 * before the press and the setter of the rows the server lists.
 */
async function pressFirstLoadMoreAfterBookLeaves() {
	const rowsBeforeRemoving = rowsOf('Call the supplier', 'Send the quote', 'Book the courier')
	const rowsAfterRemoving = rowsBeforeRemoving.slice(0, 2)
	let listedRows = rowsBeforeRemoving
	const taskServer = serveTaskPages(() => listedRows)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, titlesPerCommit, flagsPerCommit } = renderAndRecordTitlesAndFlags(graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	listedRows = rowsAfterRemoving
	const readCountBeforePress = taskServer.readCursors.length
	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.hasNextPage).toBe(false))
	await waitForAnsweredReads()
	const setListedRows = (rows: TaskNode[]) => {
		listedRows = rows
	}
	return {
		rowsAfterRemoving,
		taskServer,
		graph,
		result,
		titlesPerCommit,
		flagsPerCommit,
		readCountBeforePress,
		setListedRows,
	}
}

test('reads only the first page on a first Load more that finds no page past it, then follows the query', async () => {
	const { rowsAfterRemoving, taskServer, graph, result, flagsPerCommit, readCountBeforePress, setListedRows } =
		await pressFirstLoadMoreAfterBookLeaves()
	const rowsAfterAdding = [...rowsOf('Approve the pricing'), ...rowsAfterRemoving]

	expect(taskServer.readCursors.slice(readCountBeforePress)).toEqual([null])
	expect(flagsPerCommit.at(-1)).toEqual({ isFetchingNextPage: false, hasNextPage: false, isError: false })
	expect(titles(result.current.rows)).toEqual(titles(rowsAfterRemoving))
	const rowsAfterRemovingSend = rowsAfterRemoving.slice(0, 1)
	setListedRows(rowsAfterRemovingSend)
	const readCountBeforeSendLeaves = taskServer.readCursors.length
	graph.refetch(['Tasks'])
	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(rowsAfterRemovingSend)))
	await waitForAnsweredReads()
	expect(taskServer.readCursors.slice(readCountBeforeSendLeaves)).toEqual([null, null])
	setListedRows(rowsAfterAdding)
	const readCountBeforeApproveArrives = taskServer.readCursors.length
	graph.refetch(['Tasks'])
	await waitFor(() => expect(firstTitleIn(result.current.data)).toBe('Approve the pricing'))
	await waitForAnsweredReads()
	expect(titles(result.current.rows)).toEqual(titles(rowsAfterAdding).slice(0, 2))
	expect(taskServer.readCursors.slice(readCountBeforeApproveArrives)).toEqual([null])
})

test('shows the whole list when a reload adds a row above the single page a first Load more kept', async () => {
	const { rowsAfterRemoving, taskServer, graph, result, titlesPerCommit, flagsPerCommit, setListedRows } =
		await pressFirstLoadMoreAfterBookLeaves()
	const rowsAfterAdding = [...rowsOf('Approve the pricing'), ...rowsAfterRemoving]
	const flagsOfWholeList = { isFetchingNextPage: false, hasNextPage: false, isError: false }
	setListedRows(rowsAfterAdding)
	const readCountBeforeApproveArrives = taskServer.readCursors.length
	const commitCountBeforeApproveArrives = flagsPerCommit.length

	graph.refetch(['Tasks'])
	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(rowsAfterAdding)))
	await waitForAnsweredReads()

	const flagsSinceApproveArrives = flagsPerCommit.slice(commitCountBeforeApproveArrives)
	expect(flagsSinceApproveArrives).toEqual(flagsSinceApproveArrives.map(() => flagsOfWholeList))
	expect(taskServer.readCursors.slice(readCountBeforeApproveArrives)).toEqual([null, null, 'call'])
	expectNoRowLeftOut(titlesPerCommit, [rowsAfterRemoving, rowsAfterAdding])
})

test('keeps the rows and reports the failure when the first Load more cannot read the first page', async () => {
	const taskServer = serveTaskPages(() => threePagesOfRows)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, titlesPerCommit, flagsPerCommit } = renderAndRecordTitlesAndFlags(graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	taskServer.failNextReadAfter(null)
	const commitCountBeforePress = flagsPerCommit.length
	const readCountBeforePress = taskServer.readCursors.length

	void result.current.fetchNextPage()

	await waitFor(() => expect(result.current.isError).toBe(true))
	await waitForAnsweredReads()
	const titlesSincePress = titlesPerCommit.slice(commitCountBeforePress)
	expect(titlesSincePress.filter((recordedTitles) => recordedTitles.length === 0)).toEqual([])
	expect(titles(result.current.rows)).toEqual(titles(threePagesOfRows).slice(0, 2))
	expect(flagsPerCommit.at(-1)).toEqual({ isFetchingNextPage: false, hasNextPage: true, isError: true })
	expect(taskServer.readCursors.slice(readCountBeforePress)).toEqual([null])
	void result.current.fetchNextPage()
	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(threePagesOfRows).slice(0, 4)))
	expect(result.current.isError).toBe(false)
})

test('reads the second page once when a reload comes while the first Load more reads the first page', async () => {
	const rowsAfterMoving = rowsWithRowAtTop(threePagesOfRows, 'chase')
	let listedRows = threePagesOfRows
	const taskServer = serveTaskPages(() => listedRows)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, titlesPerCommit } = renderAndRecordTitlesAndFlags(graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	const releaseFirstPageRead = taskServer.holdReadAfter(null)
	void result.current.fetchNextPage()
	await waitFor(() => expect(taskServer.readCursors).toEqual([null, null]))

	listedRows = rowsAfterMoving
	graph.refetch(['Tasks'])
	await waitFor(() => expect(taskServer.readCursors.length).toBeGreaterThan(2))
	releaseFirstPageRead()

	const firstTwoPagesAfterMoving = rowsAfterMoving.slice(0, 4)
	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(firstTwoPagesAfterMoving)))
	await waitForAnsweredReads()
	expect(taskServer.readCursors.filter((cursor) => cursor === 'call')).toHaveLength(1)
	expectNoRowLeftOut(titlesPerCommit, [threePagesOfRows, firstTwoPagesAfterMoving])
})

test('spins a first Load more that waits for the resume after a refetch heard while paused', async () => {
	const rowsBeforeAdding = rowsOf('Call the supplier', 'Send the quote', 'Book the courier')
	const rowsAfterAdding = [...rowsOf('Approve the pricing'), ...rowsBeforeAdding]
	let listedRows = rowsBeforeAdding
	serveTaskPages(() => listedRows)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, rerender, titlesPerCommit, flagsPerCommit } = renderAndRecordTitlesAndFlags(graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	rerender({ isPaused: true })
	await waitForAnsweredReads()
	listedRows = rowsAfterAdding
	graph.refetch(['Tasks'])
	const commitCountBeforePress = flagsPerCommit.length

	void result.current.fetchNextPage()
	await waitFor(() => expect(result.current.isFetchingNextPage).toBe(true))
	rerender({ isPaused: false })

	await waitFor(() => expect(titles(result.current.rows)).toEqual(titles(rowsAfterAdding)))
	const recordedCommits = { titlesPerCommit, flagsPerCommit }
	expect(flagsEndingLoadMoreEarly(recordedCommits, commitCountBeforePress, rowsAfterAdding)).toEqual([])
})

/** rowsWithBook are six rows the server lists on three pages of two until Ask is added and Book is removed. */
const rowsWithBook = rowsOf(
	'Call the supplier',
	'Send the quote',
	'Book the courier',
	'File the report',
	'Pay it',
	'Quote the job',
)

/** rowsWithAskWithoutBook are the rows the server lists once Ask is added at the top and Book is removed. */
const rowsWithAskWithoutBook = [...rowsOf('Ask the bank'), ...rowsWithBook.filter((row) => row.id !== 'book')]

/**
 * Renders the first page, then refetches once before the rows change and once after, holding both query answers.
 * @param rowsBeforeChange - The rows the server lists until the change.
 * @param rowsAfterChange - The rows the server lists from the change on.
 * @returns The server, the render, the titles and flags per commit and the releases of the older and newer answer.
 */
async function renderAndHoldQueryAnswersOfTwoRefetches(rowsBeforeChange: TaskNode[], rowsAfterChange: TaskNode[]) {
	let listedRows = rowsBeforeChange
	const taskServer = serveTaskPages(() => listedRows)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, titlesPerCommit, flagsPerCommit } = renderAndRecordTitlesAndFlags(graph)
	await waitFor(() => expect(result.current.hasNextPage).toBe(true))
	const releaseOlderQueryAnswer = taskServer.holdAnswerToNextReadWithoutAfter()
	graph.refetch(['Tasks'])
	await waitFor(() => expect(taskServer.readCursors).toEqual([null, null]))
	listedRows = rowsAfterChange
	const releaseNewerQueryAnswer = taskServer.holdAnswerToNextReadWithoutAfter()
	graph.refetch(['Tasks'])
	await waitFor(() => expect(taskServer.readCursors).toEqual([null, null, null]))
	return { taskServer, result, titlesPerCommit, flagsPerCommit, releaseOlderQueryAnswer, releaseNewerQueryAnswer }
}

test('shows the newest reading on a first Load more pressed while two refetches wait for answers', async () => {
	const { taskServer, result, titlesPerCommit, releaseOlderQueryAnswer, releaseNewerQueryAnswer } =
		await renderAndHoldQueryAnswersOfTwoRefetches(rowsWithBook, rowsWithAskWithoutBook)
	const readCountBeforePress = taskServer.readCursors.length

	void result.current.fetchNextPage()
	releaseOlderQueryAnswer()
	await waitFor(() => expect(result.current.rows).toHaveLength(4))
	await waitForAnsweredReads()
	releaseNewerQueryAnswer()
	await waitFor(() => expect(firstTitleIn(result.current.data)).toBe('Ask the bank'))
	await waitForAnsweredReads()

	const firstTwoPagesWithAsk = rowsWithAskWithoutBook.slice(0, 4)
	expect(titles(result.current.rows)).toEqual(titles(firstTwoPagesWithAsk))
	expect(taskServer.readCursors.slice(readCountBeforePress)).toEqual([null, 'call'])
	expectNoRowLeftOut(titlesPerCommit, [rowsWithBook.slice(0, 4), firstTwoPagesWithAsk])
})

test('hides Load more at once when the first Load more finds the whole list while two refetches wait', async () => {
	const rowsBeforeRemoving = rowsOf('Call the supplier', 'Send the quote', 'Book the courier')
	const { taskServer, result, titlesPerCommit, flagsPerCommit, releaseOlderQueryAnswer, releaseNewerQueryAnswer } =
		await renderAndHoldQueryAnswersOfTwoRefetches(rowsBeforeRemoving, rowsBeforeRemoving.slice(0, 2))
	const flagsOfWholeList = { isFetchingNextPage: false, hasNextPage: false, isError: false }
	const titlesOfWholeList = titles(rowsBeforeRemoving).slice(0, 2)

	void result.current.fetchNextPage()
	await waitFor(() => expect(flagsPerCommit.at(-1)).toEqual(flagsOfWholeList))

	const commitIndexOfWholeList = flagsPerCommit.length - 1
	releaseOlderQueryAnswer()
	await waitForAnsweredReads()
	releaseNewerQueryAnswer()
	await waitForAnsweredReads()
	const flagsSinceWholeList = flagsPerCommit.slice(commitIndexOfWholeList)
	const titlesSinceWholeList = titlesPerCommit.slice(commitIndexOfWholeList)
	expect(flagsSinceWholeList).toEqual(flagsSinceWholeList.map(() => flagsOfWholeList))
	expect(titlesSinceWholeList).toEqual(titlesSinceWholeList.map(() => titlesOfWholeList))
	expect(taskServer.readCursors).toEqual([null, null, null, null])
})

test('shows the newest reading when a reread runs while an older refetch waits for its answer', async () => {
	let listedRows = rowsWithBook
	const taskServer = serveTaskPages(() => listedRows)
	const graph = createGraphClient({ onSessionExpired: vi.fn() })
	const { result, titlesPerCommit } = await loadTwoPagesAndRecordTitlesAndFlags(graph)
	const releaseOlderQueryAnswer = taskServer.holdAnswerToNextReadWithoutAfter()
	const releaseInterruptedReread = taskServer.holdReadAfter(null)
	const readCountBeforeReload = taskServer.readCursors.length
	graph.refetch(['Tasks'])
	await waitFor(() => expect(taskServer.readCursors).toHaveLength(readCountBeforeReload + 2))
	listedRows = rowsWithAskWithoutBook
	const releaseNewerQueryAnswer = taskServer.holdAnswerToNextReadWithoutAfter()
	const releaseNewerReread = taskServer.holdReadAfter(null)
	graph.refetch(['Tasks'])

	releaseInterruptedReread()
	await waitForAnsweredReads()
	releaseOlderQueryAnswer()
	await waitForAnsweredReads()
	releaseNewerQueryAnswer()
	releaseNewerReread()
	await waitFor(() => expect(taskServer.readCursors.filter((cursor) => cursor !== null)).toHaveLength(3))
	await waitForAnsweredReads()

	const firstTwoPagesWithAsk = rowsWithAskWithoutBook.slice(0, 4)
	expect(titles(result.current.rows)).toEqual(titles(firstTwoPagesWithAsk))
	expect(taskServer.readCursors.filter((cursor) => cursor !== null)).toEqual(['send', 'call', 'file'])
	expectNoRowLeftOut(titlesPerCommit, [rowsWithBook.slice(0, 4), firstTwoPagesWithAsk])
})
