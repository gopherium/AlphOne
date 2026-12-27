// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useRef, useState } from 'react'
import { getOperationName, useQuery } from 'urql'
import type { AnyVariables, Client, TypedDocumentNode, UseQueryState } from 'urql'

import { useGraph } from './GraphProvider'

/** ConnectionPage is one Relay page as the graph serializes it. */
export interface ConnectionPage<TNode> {
	edges: { node: TNode }[]
	pageInfo: { hasNextPage: boolean; endCursor?: string | null }
}

/** ConnectionResult carries the merged rows beside the load more controls. */
export interface ConnectionResult<TNode, TData = unknown> {
	/** rows are every node loaded so far, first page first, each listed once. */
	rows: TNode[]
	/** data is the whole document of the newest first page read, kept while a reread of it fails. */
	data: TData | undefined
	/** isPending reports that the first page has not arrived. */
	isPending: boolean
	/** isError reports that a page could not be loaded. */
	isError: boolean
	/** hasNextPage reports that another page is available. */
	hasNextPage: boolean
	/** isFetchingNextPage reports that a further page is in flight or waits for a reread to land. */
	isFetchingNextPage: boolean
	/** fetchNextPage advances to the next page. */
	fetchNextPage: () => Promise<void>
}

/** ConnectionOptions names the document a connection is read from and how its page is found. */
interface ConnectionOptions<TData, TVariables extends AnyVariables, TNode> {
	query: TypedDocumentNode<TData, TVariables>
	variables: TVariables & { after?: string | null }
	select: (data: TData) => ConnectionPage<TNode> | null | undefined
	pause?: boolean
}

/** loaderSnapshot carries the loader's pages beside their variables and the flags. */
interface loaderSnapshot<TNode> {
	variablesKey: string
	pages: ConnectionPage<TNode>[]
	isFetchingNextPage: boolean
	hasFailed: boolean
}

/** pageLoader reads a list's pages one job at a time, notes the refetch they answer and drops interrupted reads. */
interface pageLoader<TNode> extends loaderSnapshot<TNode> {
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

/** loaderInput is what a loader reads with: the graph client, the options, the first page and the pause flag. */
interface loaderInput<TData, TVariables extends AnyVariables, TNode> {
	client: Client
	options: ConnectionOptions<TData, TVariables, TNode>
	firstPage: ConnectionPage<TNode> | undefined
	/** onFirstPageRead takes the document each time the loader has read the first page. */
	onFirstPageRead: (data: TData) => void
	isPaused: boolean
}

/** loadedRows is what a reread reads again: the page count past the first, every loaded id and the last page's ids. */
interface loadedRows {
	pageCountPastFirst: number
	rowIds: Set<string>
	lastPageIds: Set<string>
}

/** rowWithId is a row a connection lists, known by its id. */
interface rowWithId {
	id: string
}

/**
 * Pages one Relay connection by cursor, listing every row from one reading and reading every page again on a refetch.
 * @param options - The document, its variables, the page selector, and the pause flag.
 * @returns The merged rows beside the load more controls.
 */
export function useConnection<TData, TVariables extends AnyVariables, TNode extends rowWithId>(
	options: ConnectionOptions<TData, TVariables, TNode>,
): ConnectionResult<TNode, TData> {
	const variablesKey = JSON.stringify(options.variables)
	const graph = useGraph()
	const variables = { ...options.variables, after: undefined }
	const [result] = useQuery<TData, TVariables>({
		query: options.query,
		variables,
		pause: options.pause,
		requestPolicy: 'cache-and-network',
	})
	const { data, onFirstPageRead } = useListData(result, variables, variablesKey)
	const queryPage = pageIn(data, options.select)
	const firstPage = isAnswerTo(result, variables) ? queryPage : undefined
	const [snapshot, setSnapshot] = useState<loaderSnapshot<TNode>>(() => emptySnapshot(variablesKey))
	const isPaused = options.pause === true
	const input = { client: graph.client, options, firstPage, onFirstPageRead, isPaused }
	const inputRef = useRef<loaderInput<TData, TVariables, TNode>>(input)
	useEffect(() => {
		inputRef.current = input
	})
	const loader = usePageLoader<TData, TVariables, TNode>(
		graph,
		options.query,
		variablesKey,
		isPaused,
		inputRef,
		setSnapshot,
	)
	useEffect(() => {
		copyQueryRowsIntoPages(loader, firstPage, () => setSnapshot(snapshotOf(loader)))
	})
	const snapshotForVariables = snapshot.variablesKey === variablesKey ? snapshot : emptySnapshot<TNode>(variablesKey)
	const lastPage = snapshotForVariables.pages.at(-1) ?? firstPage
	return {
		rows: rowsOf(snapshotForVariables.pages.length > 0 ? snapshotForVariables.pages : [queryPage]),
		data,
		isPending: result.fetching && queryPage === undefined,
		isError: result.error !== undefined || snapshotForVariables.hasFailed,
		hasNextPage: lastPage?.pageInfo.hasNextPage === true,
		isFetchingNextPage: snapshotForVariables.isFetchingNextPage,
		fetchNextPage: async () => {
			const showPages = () => setSnapshot(snapshotOf(loader))
			wantNextPage(loader, showPages)
			await runWaitingJobs(loader, inputRef, showPages)
		},
	}
}

/**
 * Returns the data a list shows: the query's own or, while it has none, the last the query or the loader read.
 * @param result - The query state.
 * @param variables - The variables the query runs with now.
 * @param variablesKey - The key of the variables the list is read with.
 * @returns The data, undefined when none was read with these variables, beside the listener of first page reads.
 */
function useListData<TData>(result: UseQueryState<TData>, variables: object, variablesKey: string) {
	const [lastDocument, setLastDocument] = useState<listDocument<TData>>({ variablesKey, data: undefined })
	const lastData = lastDocument.variablesKey === variablesKey ? lastDocument.data : undefined
	const queryData = isAnswerTo(result, variables) ? result.data : undefined
	if (queryData !== undefined && queryData !== lastData) {
		setLastDocument({ variablesKey, data: queryData })
	}
	const onFirstPageRead = (data: TData) =>
		setLastDocument((current) => (current.variablesKey === variablesKey ? { variablesKey, data } : current))
	return { data: result.data ?? lastData, onFirstPageRead }
}

/**
 * Wants the next page, showing the spinner at once when the press waits for a running job or for a reread.
 * @param loader - The loader.
 * @param showPages - Shows the loader's pages to the screen.
 */
function wantNextPage<TNode>(loader: pageLoader<TNode>, showPages: () => void) {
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
function hasJobBeforeNextPage<TNode>(loader: pageLoader<TNode>): boolean {
	return loader.isRunning || loader.isRereadWanted || keepsPagesOfOlderRefetch(loader)
}

/**
 * Puts each row of the query's first page in place of every kept row with its id, and shows the pages when one changed.
 * @param loader - The loader.
 * @param firstPage - The query's first page, if it answers the current variables.
 * @param showPages - Shows the loader's pages to the screen.
 */
function copyQueryRowsIntoPages<TNode extends rowWithId>(
	loader: pageLoader<TNode>,
	firstPage: ConnectionPage<TNode> | undefined,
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
function pagesWithQueryRows<TNode extends rowWithId>(
	pages: ConnectionPage<TNode>[],
	firstPage: ConnectionPage<TNode> | undefined,
): ConnectionPage<TNode>[] {
	const queryRowsById = rowsByIdOf(firstPage)
	const pagesAfterCopy = pages.map((page) => pageWithQueryRows(page, queryRowsById))
	return pagesAfterCopy.some((page, index) => page !== pages[index]) ? pagesAfterCopy : pages
}

/**
 * Returns the page with each row the query lists by id replaced by the query's copy.
 * @param page - The kept page.
 * @param queryRowsById - The rows of the query's first page by their id.
 * @returns The page, the same page when no row changed.
 */
function pageWithQueryRows<TNode extends rowWithId>(
	page: ConnectionPage<TNode>,
	queryRowsById: Map<string, TNode>,
): ConnectionPage<TNode> {
	const edgesAfterCopy = page.edges.map((edge) => edgeWithQueryRow(edge, queryRowsById))
	return edgesAfterCopy.some((edge, index) => edge !== page.edges[index]) ? { ...page, edges: edgesAfterCopy } : page
}

/**
 * Returns the edge holding the query's copy of its row when that copy differs.
 * @param edge - The kept edge.
 * @param queryRowsById - The rows of the query's first page by their id.
 * @returns The edge, the same edge when the query lists its row unchanged or not at all.
 */
function edgeWithQueryRow<TNode extends rowWithId>(
	edge: { node: TNode },
	queryRowsById: Map<string, TNode>,
): { node: TNode } {
	const queryRow = queryRowsById.get(edge.node.id)
	if (queryRow === undefined || JSON.stringify(queryRow) === JSON.stringify(edge.node)) {
		return edge
	}
	return { ...edge, node: queryRow }
}

/**
 * Returns the rows of a page by their id.
 * @param page - The page, if there is one.
 * @returns The rows by id.
 */
function rowsByIdOf<TNode extends rowWithId>(page: ConnectionPage<TNode> | undefined): Map<string, TNode> {
	return new Map(rowsOf([page]).map((row) => [row.id, row]))
}

/**
 * Keeps one loader per connection, reset on new variables, rereading after each refetch of its list once unpaused.
 * @param graph - The graph client whose refetches the loader listens to.
 * @param query - The connection's document.
 * @param variablesKey - The variables the loader's pages belong to.
 * @param isPaused - Whether the connection is paused.
 * @param inputRef - What the loader reads with, kept current every render.
 * @param setSnapshot - The setter of the loader snapshot.
 * @returns The loader.
 */
function usePageLoader<TData, TVariables extends AnyVariables, TNode extends rowWithId>(
	graph: { onRefetch: (listener: (operations: readonly string[]) => void) => () => void },
	query: TypedDocumentNode<TData, TVariables>,
	variablesKey: string,
	isPaused: boolean,
	inputRef: { current: loaderInput<TData, TVariables, TNode> },
	setSnapshot: (snapshot: loaderSnapshot<TNode>) => void,
): pageLoader<TNode> {
	const [loader] = useState<pageLoader<TNode>>(() => newLoader(variablesKey))
	useEffect(() => {
		if (loader.variablesKey !== variablesKey) {
			reset(loader, variablesKey)
			setSnapshot(snapshotOf(loader))
		}
	}, [loader, variablesKey, setSnapshot])
	const operationName = getOperationName(query)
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
		[graph, operationName, loader, inputRef, setSnapshot],
	)
	useEffect(() => {
		if (!isPaused && loader.isRereadWanted) {
			void runWaitingJobs(loader, inputRef, () => setSnapshot(snapshotOf(loader)))
		}
	}, [isPaused, loader, inputRef, setSnapshot])
	return loader
}

/**
 * Runs the loader's waiting jobs one at a time, a reread first, until none waits or a reread meets a pause.
 * @param loader - The loader.
 * @param inputRef - What the loader reads with.
 * @param showPages - Shows the loader's pages to the screen.
 */
async function runWaitingJobs<TData, TVariables extends AnyVariables, TNode extends rowWithId>(
	loader: pageLoader<TNode>,
	inputRef: { current: loaderInput<TData, TVariables, TNode> },
	showPages: () => void,
) {
	if (loader.isRunning) {
		return
	}
	loader.isRunning = true
	const resetCount = loader.resetCount
	while (resetCount === loader.resetCount && (loader.isRereadWanted || loader.isNextPageWanted)) {
		wantRereadBeforeNextPage(loader)
		if (loader.isRereadWanted && inputRef.current.isPaused) {
			break
		}
		if (loader.isRereadWanted) {
			loader.isRereadWanted = false
			await reread(loader, inputRef)
		} else {
			loader.isNextPageWanted = false
			await readNextPage(loader, inputRef, showPages)
		}
		showPages()
	}
	if (resetCount === loader.resetCount) {
		loader.isRunning = false
	}
}

/**
 * Wants a reread first when the waiting Load more would add a page to pages older than the newest refetch.
 * @param loader - The loader.
 */
function wantRereadBeforeNextPage<TNode>(loader: pageLoader<TNode>) {
	if (loader.isNextPageWanted && keepsPagesOfOlderRefetch(loader)) {
		loader.isRereadWanted = true
	}
}

/**
 * Reports whether the loader keeps pages that answer an older refetch than the newest one.
 * @param loader - The loader.
 * @returns Whether the kept pages must be read again before a page is added to them.
 */
function keepsPagesOfOlderRefetch<TNode>(loader: pageLoader<TNode>): boolean {
	return loader.pages.length > 0 && loader.pagesRefetchCount !== loader.refetchCount
}

/**
 * Replaces the kept pages with a reread, or marks a failure and forgets a waiting Load more, if no newer refetch came.
 * @param loader - The loader.
 * @param inputRef - What the loader reads with.
 */
async function reread<TData, TVariables extends AnyVariables, TNode extends rowWithId>(
	loader: pageLoader<TNode>,
	inputRef: { current: loaderInput<TData, TVariables, TNode> },
) {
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
async function readNextPage<TData, TVariables extends AnyVariables, TNode extends rowWithId>(
	loader: pageLoader<TNode>,
	inputRef: { current: loaderInput<TData, TVariables, TNode> },
	showPages: () => void,
) {
	const lastKeptPage = loader.pages.at(-1)
	const lastShownPage = lastKeptPage ?? inputRef.current.firstPage
	if (!lastShownPage?.pageInfo.hasNextPage) {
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
async function pagesReadByLoadMore<TData, TVariables extends AnyVariables, TNode>(
	lastKeptPage: ConnectionPage<TNode> | undefined,
	input: loaderInput<TData, TVariables, TNode>,
	hasNewerRefetch: () => boolean,
): Promise<ConnectionPage<TNode>[] | undefined> {
	if (lastKeptPage === undefined) {
		return firstTwoPages(input, hasNewerRefetch)
	}
	const nextPage = await readPage(input, lastKeptPage.pageInfo.endCursor)
	return nextPage === undefined ? undefined : [nextPage]
}

/**
 * Reads the first page and, when the list goes on past it, the page after it.
 * @param input - What the loader reads with.
 * @param hasNewerRefetch - Reports whether a refetch of the list came after the Load more started.
 * @returns The pages read, undefined when a read failed or a newer refetch came while the first page was read.
 */
async function firstTwoPages<TData, TVariables extends AnyVariables, TNode>(
	input: loaderInput<TData, TVariables, TNode>,
	hasNewerRefetch: () => boolean,
): Promise<ConnectionPage<TNode>[] | undefined> {
	const firstPage = await readPage(input, undefined)
	if (firstPage === undefined || hasNewerRefetch()) {
		return undefined
	}
	if (!firstPage.pageInfo.hasNextPage) {
		return [firstPage]
	}
	const secondPage = await readPage(input, firstPage.pageInfo.endCursor)
	return secondPage === undefined ? undefined : [firstPage, secondPage]
}

/**
 * Reads the first page and the pages after it by cursor, past the loaded count while the pages bring back loaded rows.
 * @param input - What the loader reads with.
 * @param rowsBeforeReread - The rows loaded before the reread.
 * @param hasNewerRefetch - Reports whether a refetch of the list came after the reread started.
 * @returns The first page and the pages past it the list keeps, undefined when a read failed or a newer refetch came.
 */
async function rereadPages<TData, TVariables extends AnyVariables, TNode extends rowWithId>(
	input: loaderInput<TData, TVariables, TNode>,
	rowsBeforeReread: loadedRows,
	hasNewerRefetch: () => boolean,
): Promise<ConnectionPage<TNode>[] | undefined> {
	const pages: ConnectionPage<TNode>[] = []
	let cursor: string | null | undefined
	do {
		const page = await readPage(input, cursor)
		if (page === undefined || hasNewerRefetch()) {
			return undefined
		}
		pages.push(page)
		cursor = page.pageInfo.endCursor
		if (!page.pageInfo.hasNextPage) {
			break
		}
	} while (shouldRereadAnotherPage(pages, rowsBeforeReread))
	return [pages[0], ...keptPages(pages.slice(1), rowsBeforeReread)]
}

/**
 * Returns the reread pages past the first, without a last page past the loaded count that holds no loaded row.
 * @param pagesPastFirst - The pages the reread read past the first.
 * @param rowsBeforeReread - The rows loaded before the reread.
 * @returns The pages the list keeps.
 */
function keptPages<TNode extends rowWithId>(
	pagesPastFirst: ConnectionPage<TNode>[],
	rowsBeforeReread: loadedRows,
): ConnectionPage<TNode>[] {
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
function shouldRereadAnotherPage<TNode extends rowWithId>(
	pages: ConnectionPage<TNode>[],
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
function loadedRowsOf<TNode extends rowWithId>(pages: ConnectionPage<TNode>[]): loadedRows {
	return { pageCountPastFirst: pages.length - 1, rowIds: idsOf(pages), lastPageIds: idsOf(pages.slice(-1)) }
}

/**
 * Returns the pages, or none when they hold the first page alone.
 * @param pages - The pages, the first page first.
 * @returns The pages the loader keeps.
 */
function pagesUnlessFirstOnly<TNode>(pages: ConnectionPage<TNode>[]): ConnectionPage<TNode>[] {
	return pages.length > 1 ? pages : []
}

/**
 * Returns the ids of the rows the given pages hold.
 * @param pages - The pages, the first possibly not loaded yet.
 * @returns The ids.
 */
function idsOf<TNode extends rowWithId>(pages: (ConnectionPage<TNode> | undefined)[]): Set<string> {
	return new Set(rowsOf(pages).map((row) => row.id))
}

/**
 * Reads one page after the given cursor from the network, sending null as the cursor of the first page.
 * @param input - What the loader reads with.
 * @param after - The cursor the page starts after, none for the first page.
 * @returns The page, or undefined when it could not be read.
 */
async function readPage<TData, TVariables extends AnyVariables, TNode>(
	input: loaderInput<TData, TVariables, TNode>,
	after: string | null | undefined,
): Promise<ConnectionPage<TNode> | undefined> {
	const { client, options, onFirstPageRead } = input
	const cursor = after ?? null
	const variables = { ...options.variables, after: cursor } as TVariables
	const result = await client.query(options.query, variables, { requestPolicy: 'network-only' }).toPromise()
	if (cursor === null && result.data !== undefined) {
		onFirstPageRead(result.data)
	}
	return pageIn(result.data, options.select)
}

/**
 * Reports whether a query state answers the given variables rather than ones the query ran with before.
 * @param result - The query state.
 * @param variables - The variables the query runs with now.
 * @returns Whether the state belongs to them.
 */
function isAnswerTo<TData>(result: UseQueryState<TData>, variables: object): boolean {
	return JSON.stringify(result.operation?.variables) === JSON.stringify(variables)
}

/**
 * Returns the page a document carries, undefined when the document or its connection is missing.
 * @param data - The document, if one arrived.
 * @param select - The page selector.
 * @returns The page.
 */
function pageIn<TData, TNode>(
	data: TData | null | undefined,
	select: (data: TData) => ConnectionPage<TNode> | null | undefined,
): ConnectionPage<TNode> | undefined {
	return data ? (select(data) ?? undefined) : undefined
}

/**
 * Returns the rows of the given pages in order, each id listed once.
 * @param pages - The pages, the first possibly not loaded yet.
 * @returns The rows.
 */
function rowsOf<TNode extends rowWithId>(pages: (ConnectionPage<TNode> | undefined)[]): TNode[] {
	const rowIds = new Set<string>()
	const rows: TNode[] = []
	for (const edge of pages.flatMap((page) => page?.edges ?? [])) {
		if (!rowIds.has(edge.node.id)) {
			rowIds.add(edge.node.id)
			rows.push(edge.node)
		}
	}
	return rows
}

/**
 * Returns a loader holding no page.
 * @param variablesKey - The variables the loader belongs to.
 * @returns The loader.
 */
function newLoader<TNode>(variablesKey: string): pageLoader<TNode> {
	return {
		...emptySnapshot<TNode>(variablesKey),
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
function reset<TNode>(loader: pageLoader<TNode>, variablesKey: string) {
	Object.assign(loader, emptySnapshot<TNode>(variablesKey), {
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
function snapshotOf<TNode>(loader: pageLoader<TNode>): loaderSnapshot<TNode> {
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
function emptySnapshot<TNode>(variablesKey: string): loaderSnapshot<TNode> {
	return { variablesKey, pages: [], isFetchingNextPage: false, hasFailed: false }
}
