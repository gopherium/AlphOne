// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useRef, useState } from 'react'
import { getOperationName, useQuery } from 'urql'
import type { AnyVariables, TypedDocumentNode, UseQueryState } from 'urql'

import { useGraph } from './GraphProvider'

/** ConnectionResult carries the merged rows beside the load more controls. */
export interface ConnectionResult<TNode, TData = unknown> {
	/** rows are every node loaded so far, first page first, each listed once. */
	rows: TNode[]
	/** data is the whole document of the newest first page read, kept while a reread of it fails. */
	data: TData | undefined
	/** isPending reports that the first page is on its way. */
	isPending: boolean
	/** isError reports that a page could not be loaded, false while a further page is read. */
	isError: boolean
	/** hasNextPage reports that another page is available. */
	hasNextPage: boolean
	/** isFetchingNextPage reports that a further page is in flight or waits for a reread to land. */
	isFetchingNextPage: boolean
	/** fetchNextPage advances to the next page. */
	fetchNextPage: () => Promise<void>
}

/** ListPage is one page of a list beside the position the page after it starts at. */
export interface ListPage<TRow, TPosition> {
	rows: TRow[]
	/** nextPosition is undefined when the list ends with this page. */
	nextPosition: TPosition | undefined
}

/** PagedListOptions names the document a list is read from and how its pages are asked for and found. */
interface PagedListOptions<TData, TVariables extends AnyVariables, TRow, TPosition> {
	query: TypedDocumentNode<TData, TVariables>
	/** variables are what the screen's own query sends, with no position. */
	variables: TVariables
	/** firstPosition is where the first page starts, as the variables a read of it adds. */
	firstPosition: TPosition
	/** pageAt returns the page a document holds for the position it was asked at. */
	pageAt: (data: TData, position: TPosition) => ListPage<TRow, TPosition> | undefined
	pause?: boolean
}

/** loaderSnapshot carries the loader's pages beside their variables and the flags. */
interface loaderSnapshot<TRow, TPosition> {
	variablesKey: string
	pages: ListPage<TRow, TPosition>[]
	isFetchingNextPage: boolean
	hasFailed: boolean
}

/** pageLoader reads a list's pages one job at a time, notes the refetch they answer and drops interrupted reads. */
interface pageLoader<TRow, TPosition> extends loaderSnapshot<TRow, TPosition> {
	resetCount: number
	refetchCount: number
	pagesRefetchCount: number
	isRunning: boolean
	isNextPageWanted: boolean
	isRereadWanted: boolean
}

/** listDocument is a document of a list's first page beside the variables it was read with. */
interface listDocument<TData> {
	variablesKey: string
	data: TData | undefined
}

/** loaderInput is what a loader reads with: the page read, the first position, the first page and the pause flag. */
interface loaderInput<TRow, TPosition> {
	readPage: (position: TPosition) => Promise<ListPage<TRow, TPosition> | undefined>
	firstPosition: TPosition
	firstPage: ListPage<TRow, TPosition> | undefined
	isPaused: boolean
}

/** loadedRows is what a reread reads again: the page count past the first, every loaded id and the last page's ids. */
interface loadedRows {
	pageCountPastFirst: number
	rowIds: Set<string>
	lastPageIds: Set<string>
}

/** RowWithId is a row a list holds, known by its id. */
export interface RowWithId {
	id: string
}

/**
 * Pages one list by position, listing every row from one reading and reading every page again on a refetch.
 * @param options - The document, its variables, the first position, the page a document holds, and the pause flag.
 * @returns The merged rows beside the load more controls.
 */
export function usePagedList<TData, TVariables extends AnyVariables, TRow extends RowWithId, TPosition extends object>(
	options: PagedListOptions<TData, TVariables, TRow, TPosition>,
): ConnectionResult<TRow, TData> {
	const { query, variables, firstPosition, pageAt } = options
	const isPaused = options.pause === true
	const variablesKey = JSON.stringify(variables)
	const graph = useGraph()
	const [result] = useQuery<TData, AnyVariables>({
		query,
		variables,
		pause: isPaused,
		requestPolicy: 'cache-and-network',
	})
	const { data, onFirstPageRead } = useListData(result, variablesKey)
	const pageIn = (document: TData | null | undefined, position: TPosition) =>
		document ? pageAt(document, position) : undefined
	const queryPage = pageIn(data, firstPosition)
	const firstPage = isAnswerTo(result, variablesKey) ? queryPage : undefined
	const readPage = async (position: TPosition) => {
		const pageResult = await graph.client
			.query<TData, AnyVariables>(query, { ...variables, ...position }, { requestPolicy: 'network-only' })
			.toPromise()
		if (position === firstPosition && pageResult.data !== undefined) {
			onFirstPageRead(pageResult.data)
		}
		return pageIn(pageResult.data, position)
	}
	const input = { readPage, firstPosition, firstPage, isPaused }
	const { snapshot, fetchNextPage } = usePageLoader(graph, getOperationName(query), variablesKey, input)
	const lastPage = snapshot.pages.at(-1) ?? firstPage
	return {
		rows: rowsOf(snapshot.pages.length > 0 ? snapshot.pages : [queryPage]),
		data,
		isPending: result.fetching && queryPage === undefined,
		isError: hasFailedRead(result, snapshot),
		hasNextPage: lastPage?.nextPosition !== undefined,
		isFetchingNextPage: snapshot.isFetchingNextPage,
		fetchNextPage,
	}
}

/**
 * Reports whether the last read of a page failed.
 * @param result - The state of the query that reads the first page.
 * @param snapshot - The loader's pages and flags.
 * @returns Whether it did, false while a further page is read.
 */
function hasFailedRead<TData, TRow, TPosition>(
	result: UseQueryState<TData>,
	snapshot: loaderSnapshot<TRow, TPosition>,
): boolean {
	return !snapshot.isFetchingNextPage && (result.error !== undefined || snapshot.hasFailed)
}

/**
 * Returns the data a list shows: the query's own or, while it has none, the last the query or the loader read.
 * @param result - The query state.
 * @param variablesKey - The variables the query runs with now.
 * @returns The data, undefined when none was read with these variables, beside the listener of first page reads.
 */
function useListData<TData>(result: UseQueryState<TData>, variablesKey: string) {
	const [lastDocument, setLastDocument] = useState<listDocument<TData>>({ variablesKey, data: undefined })
	const lastData = lastDocument.variablesKey === variablesKey ? lastDocument.data : undefined
	const queryData = isAnswerTo(result, variablesKey) ? result.data : undefined
	if (queryData !== undefined && queryData !== lastData) {
		setLastDocument({ variablesKey, data: queryData })
	}
	const onFirstPageRead = (data: TData) =>
		setLastDocument((current) => (current.variablesKey === variablesKey ? { variablesKey, data } : current))
	return { data: result.data ?? lastData, onFirstPageRead }
}

/**
 * Keeps one loader per list, reset on new variables, rereading after each refetch of its list once unpaused.
 * @param graph - The graph client whose refetches the loader listens to.
 * @param operationName - The name of the list's document.
 * @param variablesKey - The variables the loader's pages belong to.
 * @param input - What the loader reads with.
 * @returns The state the screen shows, empty until the loader holds the current variables, and the next page read.
 */
function usePageLoader<TRow extends RowWithId, TPosition>(
	graph: { onRefetch: (listener: (operations: readonly string[]) => void) => () => void },
	operationName: string | undefined,
	variablesKey: string,
	input: loaderInput<TRow, TPosition>,
): { snapshot: loaderSnapshot<TRow, TPosition>; fetchNextPage: () => Promise<void> } {
	const [loader] = useState<pageLoader<TRow, TPosition>>(() => newLoader(variablesKey))
	const [snapshot, setSnapshot] = useState<loaderSnapshot<TRow, TPosition>>(() => emptySnapshot(variablesKey))
	const inputRef = useRef(input)
	useEffect(() => {
		inputRef.current = input
	})
	useEffect(() => {
		if (loader.variablesKey !== variablesKey) {
			reset(loader, variablesKey)
			setSnapshot(snapshotOf(loader))
		}
	}, [loader, variablesKey])
	useEffect(
		() =>
			graph.onRefetch((operations) => {
				if (operationName !== undefined && operations.includes(operationName)) {
					loader.refetchCount += 1
					loader.isRereadWanted = true
					if (!inputRef.current.isPaused) {
						void runWaitingJobs(loader, inputRef, () => setSnapshot(snapshotOf(loader)))
					}
				}
			}),
		[graph, operationName, loader],
	)
	useEffect(() => {
		if (!input.isPaused && loader.isRereadWanted) {
			void runWaitingJobs(loader, inputRef, () => setSnapshot(snapshotOf(loader)))
		}
	}, [input.isPaused, loader])
	useEffect(() => {
		copyQueryRowsIntoPages(loader, input.firstPage, () => setSnapshot(snapshotOf(loader)))
	})
	return {
		snapshot: snapshot.variablesKey === variablesKey ? snapshot : emptySnapshot(variablesKey),
		fetchNextPage: async () => {
			const showPages = () => setSnapshot(snapshotOf(loader))
			wantNextPage(loader, showPages)
			await runWaitingJobs(loader, inputRef, showPages)
		},
	}
}

/**
 * Wants the next page, showing the spinner at once when the press waits for a running job or for a reread.
 * @param loader - The loader.
 * @param showPages - Shows the loader's pages to the screen.
 */
function wantNextPage<TRow, TPosition>(loader: pageLoader<TRow, TPosition>, showPages: () => void) {
	loader.isNextPageWanted = true
	if (hasJobBeforeNextPage(loader)) {
		loader.isFetchingNextPage = true
		showPages()
	}
}

/**
 * Reports whether the next page waits for a running job or for a reread.
 * @param loader - The loader.
 * @returns Whether a job runs, a reread is wanted, or the kept pages answer an older refetch than the newest one.
 */
function hasJobBeforeNextPage<TRow, TPosition>(loader: pageLoader<TRow, TPosition>): boolean {
	return loader.isRunning || loader.isRereadWanted || keepsPagesOfOlderRefetch(loader)
}

/**
 * Puts each row of the query's first page in place of every kept row with its id, and shows the pages when one changed.
 * @param loader - The loader.
 * @param firstPage - The query's first page, if it answers the current variables.
 * @param showPages - Shows the loader's pages to the screen.
 */
function copyQueryRowsIntoPages<TRow extends RowWithId, TPosition>(
	loader: pageLoader<TRow, TPosition>,
	firstPage: ListPage<TRow, TPosition> | undefined,
	showPages: () => void,
) {
	const pagesAfterCopy = pagesWithQueryRows(loader.pages, firstPage)
	if (pagesAfterCopy === loader.pages) {
		return
	}
	loader.pages = pagesAfterCopy
	showPages()
}

/**
 * Returns the kept pages with each row the query's first page lists by id replaced by the query's copy.
 * @param pages - The pages the loader keeps, the first page first.
 * @param firstPage - The query's first page, if it answers the current variables.
 * @returns The pages, the same list when no row changed.
 */
function pagesWithQueryRows<TRow extends RowWithId, TPosition>(
	pages: ListPage<TRow, TPosition>[],
	firstPage: ListPage<TRow, TPosition> | undefined,
): ListPage<TRow, TPosition>[] {
	const queryRowsById = new Map(rowsOf([firstPage]).map((row) => [row.id, row]))
	const pagesAfterCopy = pages.map((page) => pageWithQueryRows(page, queryRowsById))
	return pagesAfterCopy.some((page, index) => page !== pages[index]) ? pagesAfterCopy : pages
}

/**
 * Returns the page with each row the query lists by id replaced by the query's copy.
 * @param page - The kept page.
 * @param queryRowsById - The rows of the query's first page by their id.
 * @returns The page, the same page when no row changed.
 */
function pageWithQueryRows<TRow extends RowWithId, TPosition>(
	page: ListPage<TRow, TPosition>,
	queryRowsById: Map<string, TRow>,
): ListPage<TRow, TPosition> {
	const rowsAfterCopy = page.rows.map((row) => rowOrQueryCopy(row, queryRowsById))
	return rowsAfterCopy.some((row, index) => row !== page.rows[index]) ? { ...page, rows: rowsAfterCopy } : page
}

/**
 * Returns the query's copy of a kept row when that copy differs.
 * @param row - The kept row.
 * @param queryRowsById - The rows of the query's first page by their id.
 * @returns The row, the same row when the query lists it unchanged or not at all.
 */
function rowOrQueryCopy<TRow extends RowWithId>(row: TRow, queryRowsById: Map<string, TRow>): TRow {
	const queryRow = queryRowsById.get(row.id)
	return queryRow === undefined || JSON.stringify(queryRow) === JSON.stringify(row) ? row : queryRow
}

/**
 * Runs the loader's waiting jobs one at a time, a reread first, until none waits or a reread meets a pause.
 * @param loader - The loader.
 * @param inputRef - What the loader reads with.
 * @param showPages - Shows the loader's pages to the screen.
 */
async function runWaitingJobs<TRow extends RowWithId, TPosition>(
	loader: pageLoader<TRow, TPosition>,
	inputRef: { current: loaderInput<TRow, TPosition> },
	showPages: () => void,
) {
	if (loader.isRunning) {
		return
	}
	loader.isRunning = true
	const resetCount = loader.resetCount
	let runJob = waitingJobOf(loader, inputRef.current.isPaused)
	while (runJob !== undefined) {
		await runJob(loader, inputRef, showPages)
		showPages()
		if (resetCount !== loader.resetCount) {
			return
		}
		runJob = waitingJobOf(loader, inputRef.current.isPaused)
	}
	loader.isRunning = false
}

/**
 * Returns the job the loader runs next, a wanted reread before a wanted next page.
 * @param loader - The loader.
 * @param isPaused - Whether the list is paused.
 * @returns The job, undefined when none waits or a reread meets a pause.
 */
function waitingJobOf<TRow extends RowWithId, TPosition>(
	loader: pageLoader<TRow, TPosition>,
	isPaused: boolean,
): typeof readNextPage<TRow, TPosition> | undefined {
	wantRereadBeforeNextPage(loader)
	if (loader.isRereadWanted) {
		return isPaused ? undefined : reread
	}
	return loader.isNextPageWanted ? readNextPage : undefined
}

/**
 * Wants a reread first when the waiting Load more would add a page to pages older than the newest refetch.
 * @param loader - The loader.
 */
function wantRereadBeforeNextPage<TRow, TPosition>(loader: pageLoader<TRow, TPosition>) {
	if (loader.isNextPageWanted && keepsPagesOfOlderRefetch(loader)) {
		loader.isRereadWanted = true
	}
}

/**
 * Reports whether the loader keeps pages that answer an older refetch than the newest one.
 * @param loader - The loader.
 * @returns Whether the kept pages must be read again before a page is added to them.
 */
function keepsPagesOfOlderRefetch<TRow, TPosition>(loader: pageLoader<TRow, TPosition>): boolean {
	return loader.pages.length > 0 && loader.pagesRefetchCount !== loader.refetchCount
}

/**
 * Replaces the kept pages with a reread, or marks a failure and forgets a waiting Load more, if no newer refetch came.
 * @param loader - The loader.
 * @param inputRef - What the loader reads with.
 */
async function reread<TRow extends RowWithId, TPosition>(
	loader: pageLoader<TRow, TPosition>,
	inputRef: { current: loaderInput<TRow, TPosition> },
) {
	loader.isRereadWanted = false
	const resetCount = loader.resetCount
	const refetchCount = loader.refetchCount
	if (loader.pages.length === 0) {
		loader.hasFailed = false
		return
	}
	const hasNewerRefetch = () => loader.refetchCount !== refetchCount
	const pages = await rereadPages(inputRef.current, loadedRowsOf(loader.pages), hasNewerRefetch)
	if (resetCount !== loader.resetCount || hasNewerRefetch()) {
		return
	}
	loader.hasFailed = pages === undefined
	if (pages === undefined) {
		loader.isNextPageWanted = false
		loader.isFetchingNextPage = false
		return
	}
	loader.pages = pagesWithQueryRows(pagesUnlessFirstOnly(pages), inputRef.current.firstPage)
	loader.pagesRefetchCount = refetchCount
}

/**
 * Reads the next page, or the first two pages when none is kept, and wants the read again if a newer refetch comes.
 * @param loader - The loader.
 * @param inputRef - What the loader reads with.
 * @param showPages - Shows the loader's pages to the screen.
 */
async function readNextPage<TRow extends RowWithId, TPosition>(
	loader: pageLoader<TRow, TPosition>,
	inputRef: { current: loaderInput<TRow, TPosition> },
	showPages: () => void,
) {
	loader.isNextPageWanted = false
	const lastKeptPage = loader.pages.at(-1)
	const lastShownPage = lastKeptPage ?? inputRef.current.firstPage
	if (lastShownPage?.nextPosition === undefined) {
		loader.isFetchingNextPage = false
		return
	}
	const resetCount = loader.resetCount
	const refetchCount = loader.refetchCount
	const hasNewerRefetch = () => loader.refetchCount !== refetchCount
	loader.isFetchingNextPage = true
	showPages()
	const pagesRead = await pagesReadByLoadMore(lastKeptPage, inputRef.current, hasNewerRefetch)
	if (resetCount !== loader.resetCount) {
		return
	}
	if (hasNewerRefetch()) {
		loader.isNextPageWanted = true
		return
	}
	loader.isFetchingNextPage = false
	loader.hasFailed = pagesRead === undefined
	if (pagesRead !== undefined) {
		loader.pages = pagesWithQueryRows([...loader.pages, ...pagesRead], inputRef.current.firstPage)
		loader.pagesRefetchCount = refetchCount
	}
}

/**
 * Returns the pages a Load more reads: the page after the last kept one, or the first page and the one after it.
 * @param lastKeptPage - The last page the loader keeps, undefined when it keeps none.
 * @param input - What the loader reads with.
 * @param hasNewerRefetch - Reports whether a refetch of the list came after the Load more started.
 * @returns The pages read, undefined when a read failed or a newer refetch came while the first page was read.
 */
async function pagesReadByLoadMore<TRow, TPosition>(
	lastKeptPage: ListPage<TRow, TPosition> | undefined,
	input: loaderInput<TRow, TPosition>,
	hasNewerRefetch: () => boolean,
): Promise<ListPage<TRow, TPosition>[] | undefined> {
	if (lastKeptPage !== undefined) {
		return withPageAfter([], lastKeptPage, input)
	}
	const firstPage = await input.readPage(input.firstPosition)
	if (firstPage === undefined || hasNewerRefetch()) {
		return undefined
	}
	return withPageAfter([firstPage], firstPage, input)
}

/**
 * Reads the page after the given one and adds it to the pages read so far.
 * @param pagesRead - The pages read so far.
 * @param page - The page to read past.
 * @param input - What the loader reads with.
 * @returns The pages read, the same ones when the list ends with the page, undefined when the read failed.
 */
async function withPageAfter<TRow, TPosition>(
	pagesRead: ListPage<TRow, TPosition>[],
	page: ListPage<TRow, TPosition>,
	input: loaderInput<TRow, TPosition>,
): Promise<ListPage<TRow, TPosition>[] | undefined> {
	if (page.nextPosition === undefined) {
		return pagesRead
	}
	const nextPage = await input.readPage(page.nextPosition)
	return nextPage === undefined ? undefined : [...pagesRead, nextPage]
}

/**
 * Reads the first page and the pages after it, past the loaded count while the pages bring back loaded rows.
 * @param input - What the loader reads with.
 * @param rowsBeforeReread - The rows loaded before the reread.
 * @param hasNewerRefetch - Reports whether a refetch of the list came after the reread started.
 * @returns The first page and the pages past it the list keeps, undefined when a read failed or a newer refetch came.
 */
async function rereadPages<TRow extends RowWithId, TPosition>(
	input: loaderInput<TRow, TPosition>,
	rowsBeforeReread: loadedRows,
	hasNewerRefetch: () => boolean,
): Promise<ListPage<TRow, TPosition>[] | undefined> {
	const pages: ListPage<TRow, TPosition>[] = []
	let position: TPosition | undefined = input.firstPosition
	do {
		const page: ListPage<TRow, TPosition> | undefined = await input.readPage(position)
		if (page === undefined || hasNewerRefetch()) {
			return undefined
		}
		pages.push(page)
		position = page.nextPosition
	} while (position !== undefined && shouldRereadAnotherPage(pages, rowsBeforeReread))
	return [pages[0], ...keptPages(pages.slice(1), rowsBeforeReread)]
}

/**
 * Returns the reread pages past the first, without a last page past the loaded count that holds no loaded row.
 * @param pagesPastFirst - The pages the reread read past the first.
 * @param rowsBeforeReread - The rows loaded before the reread.
 * @returns The pages the list keeps.
 */
function keptPages<TRow extends RowWithId, TPosition>(
	pagesPastFirst: ListPage<TRow, TPosition>[],
	rowsBeforeReread: loadedRows,
): ListPage<TRow, TPosition>[] {
	if (
		pagesPastFirst.length <= rowsBeforeReread.pageCountPastFirst ||
		[...idsOf(pagesPastFirst.slice(-1))].some((id) => rowsBeforeReread.rowIds.has(id))
	) {
		return pagesPastFirst
	}
	return pagesPastFirst.slice(0, -1)
}

/**
 * Reports whether a reread reads another page, up to the loaded count and past it while last page rows are unread.
 * @param pages - The pages the reread has read, the first page first.
 * @param rowsBeforeReread - The rows loaded before the reread.
 * @returns Whether to read another page, past the loaded count only while the page just read held a loaded row.
 */
function shouldRereadAnotherPage<TRow extends RowWithId, TPosition>(
	pages: ListPage<TRow, TPosition>[],
	rowsBeforeReread: loadedRows,
): boolean {
	if (pages.length <= rowsBeforeReread.pageCountPastFirst) {
		return true
	}
	const rereadIds = idsOf(pages)
	const lastRereadPageIds = idsOf(pages.slice(-1))
	return (
		[...rowsBeforeReread.lastPageIds].some((id) => !rereadIds.has(id)) &&
		[...lastRereadPageIds].some((id) => rowsBeforeReread.rowIds.has(id))
	)
}

/**
 * Returns the rows a reread reads again, from the pages the loader keeps.
 * @param pages - The pages the loader keeps, the first page first.
 * @returns The page count past the first beside the ids of every kept row and of the last page's rows.
 */
function loadedRowsOf<TRow extends RowWithId, TPosition>(pages: ListPage<TRow, TPosition>[]): loadedRows {
	return { pageCountPastFirst: pages.length - 1, rowIds: idsOf(pages), lastPageIds: idsOf(pages.slice(-1)) }
}

/**
 * Returns the pages, or none when they hold the first page alone.
 * @param pages - The pages, the first page first.
 * @returns The pages the loader keeps.
 */
function pagesUnlessFirstOnly<TRow, TPosition>(pages: ListPage<TRow, TPosition>[]): ListPage<TRow, TPosition>[] {
	return pages.length > 1 ? pages : []
}

/**
 * Returns the ids of the rows the given pages hold.
 * @param pages - The pages.
 * @returns The ids.
 */
function idsOf<TRow extends RowWithId, TPosition>(pages: ListPage<TRow, TPosition>[]): Set<string> {
	return new Set(rowsOf(pages).map((row) => row.id))
}

/**
 * Reports whether a query state answers the given variables rather than ones the query ran with before.
 * @param result - The query state.
 * @param variablesKey - The variables the query runs with now.
 * @returns Whether the state belongs to them.
 */
function isAnswerTo<TData>(result: UseQueryState<TData>, variablesKey: string): boolean {
	return JSON.stringify(result.operation?.variables) === variablesKey
}

/**
 * Returns the rows of the given pages in order, each id listed once.
 * @param pages - The pages, the first possibly not loaded yet.
 * @returns The rows.
 */
function rowsOf<TRow extends RowWithId, TPosition>(pages: (ListPage<TRow, TPosition> | undefined)[]): TRow[] {
	const rowIds = new Set<string>()
	const rows: TRow[] = []
	for (const row of pages.flatMap((page) => page?.rows ?? [])) {
		if (!rowIds.has(row.id)) {
			rowIds.add(row.id)
			rows.push(row)
		}
	}
	return rows
}

/**
 * Returns a loader holding no page.
 * @param variablesKey - The variables the loader belongs to.
 * @returns The loader.
 */
function newLoader<TRow, TPosition>(variablesKey: string): pageLoader<TRow, TPosition> {
	return {
		...emptySnapshot<TRow, TPosition>(variablesKey),
		resetCount: 0,
		refetchCount: 0,
		pagesRefetchCount: 0,
		isRunning: false,
		isNextPageWanted: false,
		isRereadWanted: false,
	}
}

/**
 * Points the loader at new variables, dropping its pages, its waiting jobs and the run and read in flight.
 * @param loader - The loader.
 * @param variablesKey - The new variables.
 */
function reset<TRow, TPosition>(loader: pageLoader<TRow, TPosition>, variablesKey: string) {
	Object.assign(loader, emptySnapshot<TRow, TPosition>(variablesKey), {
		isRunning: false,
		isNextPageWanted: false,
		isRereadWanted: false,
	})
	loader.resetCount += 1
}

/**
 * Returns the state the screen shows of a loader.
 * @param loader - The loader.
 * @returns The loader's pages beside their variables and the flags.
 */
function snapshotOf<TRow, TPosition>(loader: pageLoader<TRow, TPosition>): loaderSnapshot<TRow, TPosition> {
	return {
		variablesKey: loader.variablesKey,
		pages: loader.pages,
		isFetchingNextPage: loader.isFetchingNextPage,
		hasFailed: loader.hasFailed,
	}
}

/**
 * Returns the snapshot of a loader holding no page.
 * @param variablesKey - The variables the snapshot belongs to.
 * @returns The empty snapshot.
 */
function emptySnapshot<TRow, TPosition>(variablesKey: string): loaderSnapshot<TRow, TPosition> {
	return { variablesKey, pages: [], isFetchingNextPage: false, hasFailed: false }
}
