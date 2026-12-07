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
	/** data is the whole document of the first page query's newest answer. */
	data: TData | undefined
	/** isPending reports that the first page has not arrived. */
	isPending: boolean
	/** isError reports that a page could not be loaded. */
	isError: boolean
	/** hasNextPage reports that another page is available. */
	hasNextPage: boolean
	/** isFetchingNextPage reports that a further page is in flight. */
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

/** pageLoader reads one connection's pages one job at a time and drops a reread that a newer refetch interrupts. */
interface pageLoader<TNode> extends loaderSnapshot<TNode> {
	resetCount: number
	refetchCount: number
	isRunning: boolean
	isNextPageWanted: boolean
	isRereadWanted: boolean
}

/** loaderInput is what a loader reads with: the graph client, the options, the first page and the pause flag. */
interface loaderInput<TData, TVariables extends AnyVariables, TNode> {
	client: Client
	options: ConnectionOptions<TData, TVariables, TNode>
	firstPage: ConnectionPage<TNode> | undefined
	isPaused: boolean
}

/** loadedRows is what a reread reads again: the page count past the first, every loaded id and the last page's ids. */
interface loadedRows {
	pageCountPastFirst: number
	rowIds: Set<unknown>
	lastPageIds: Set<unknown>
}

/**
 * Pages one Relay connection by cursor, listing every row from one reading and reading every page again on a refetch.
 * @param options - The document, its variables, the page selector, and the pause flag.
 * @returns The merged rows beside the load more controls.
 */
export function useConnection<TData, TVariables extends AnyVariables, TNode>(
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
	const queryPage = pageIn(result.data, options.select)
	const firstPage = answers(result, variables) ? queryPage : undefined
	const [snapshot, setSnapshot] = useState<loaderSnapshot<TNode>>(() => emptySnapshot(variablesKey))
	const isPaused = options.pause === true
	const inputRef = useRef<loaderInput<TData, TVariables, TNode>>({ client: graph.client, options, firstPage, isPaused })
	useEffect(() => {
		inputRef.current = { client: graph.client, options, firstPage, isPaused }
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
		data: result.data,
		isPending: result.fetching && queryPage === undefined,
		isError: result.error !== undefined || snapshotForVariables.hasFailed,
		hasNextPage: lastPage?.pageInfo.hasNextPage === true,
		isFetchingNextPage: snapshotForVariables.isFetchingNextPage,
		fetchNextPage: async () => {
			loader.isNextPageWanted = true
			await runWaitingJobs(loader, inputRef, () => setSnapshot(snapshotOf(loader)))
		},
	}
}

/**
 * Puts each row of the query's first page in place of every kept row with its id, and shows the pages when one changed.
 * @param loader - The loader.
 * @param firstPage - The query's first page, if it answers the current variables.
 * @param showPages - Shows the loader's pages to the screen.
 */
function copyQueryRowsIntoPages<TNode>(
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
function pagesWithQueryRows<TNode>(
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
function pageWithQueryRows<TNode>(
	page: ConnectionPage<TNode>,
	queryRowsById: Map<unknown, TNode>,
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
function edgeWithQueryRow<TNode>(edge: { node: TNode }, queryRowsById: Map<unknown, TNode>): { node: TNode } {
	const queryRow = queryRowsById.get(idOf(edge.node))
	if (queryRow === undefined || JSON.stringify(queryRow) === JSON.stringify(edge.node)) {
		return edge
	}
	return { ...edge, node: queryRow }
}

/**
 * Returns the rows of a page by their id.
 * @param page - The page, if there is one.
 * @returns The rows by id, rows without one left out.
 */
function rowsByIdOf<TNode>(page: ConnectionPage<TNode> | undefined): Map<unknown, TNode> {
	return new Map(rowsOf([page]).filter((row) => idOf(row) !== undefined).map((row) => [idOf(row), row]))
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
function usePageLoader<TData, TVariables extends AnyVariables, TNode>(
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
async function runWaitingJobs<TData, TVariables extends AnyVariables, TNode>(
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
 * Replaces the kept pages with a reread, the query's rows copied in, or marks a failure, unless a newer refetch came.
 * @param loader - The loader.
 * @param inputRef - What the loader reads with.
 */
async function reread<TData, TVariables extends AnyVariables, TNode>(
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
	const { client, options } = inputRef.current
	const pages = await rereadPages(client, options, loadedRowsOf(loader.pages), hasNewerRefetch)
	if (resetCount !== loader.resetCount || hasNewerRefetch()) {
		return
	}
	const firstPage = inputRef.current.firstPage
	loader.hasFailed = pages === undefined
	loader.pages = pages === undefined ? loader.pages : pagesWithQueryRows(pagesUnlessFirstOnly(pages), firstPage)
}

/**
 * Reads the page after the last one kept, keeping the query's first page as the first one when the loader keeps none.
 * @param loader - The loader.
 * @param inputRef - What the loader reads with.
 * @param showPages - Shows the loader's pages to the screen.
 */
async function readNextPage<TData, TVariables extends AnyVariables, TNode>(
	loader: pageLoader<TNode>,
	inputRef: { current: loaderInput<TData, TVariables, TNode> },
	showPages: () => void,
) {
	const resetCount = loader.resetCount
	const pages = loader.pages.length > 0 ? loader.pages : pageListOf(inputRef.current.firstPage)
	const lastPage = pages.at(-1)
	if (!lastPage?.pageInfo.hasNextPage) {
		return
	}
	loader.pages = pages
	loader.isFetchingNextPage = true
	showPages()
	const nextPage = await readPage(inputRef.current.client, inputRef.current.options, lastPage.pageInfo.endCursor)
	if (resetCount === loader.resetCount) {
		loader.isFetchingNextPage = false
		loader.hasFailed = nextPage === undefined
		loader.pages = nextPage === undefined ? pagesUnlessFirstOnly(loader.pages) : [...loader.pages, nextPage]
	}
}

/**
 * Reads the first page and the pages after it by cursor, past the loaded count while the pages bring back loaded rows.
 * @param client - The graph client reading the pages.
 * @param options - The connection's document, variables and page selector.
 * @param rowsBeforeReread - The rows loaded before the reread.
 * @param hasNewerRefetch - Reports whether a refetch of the list came after the reread started.
 * @returns The first page and the pages past it the list keeps, undefined when a read failed or a newer refetch came.
 */
async function rereadPages<TData, TVariables extends AnyVariables, TNode>(
	client: Client,
	options: ConnectionOptions<TData, TVariables, TNode>,
	rowsBeforeReread: loadedRows,
	hasNewerRefetch: () => boolean,
): Promise<ConnectionPage<TNode>[] | undefined> {
	const pages: ConnectionPage<TNode>[] = []
	let cursor: string | null | undefined
	do {
		const page = await readPage(client, options, cursor)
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
function keptPages<TNode>(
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
function shouldRereadAnotherPage<TNode>(pages: ConnectionPage<TNode>[], rowsBeforeReread: loadedRows): boolean {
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
function loadedRowsOf<TNode>(pages: ConnectionPage<TNode>[]): loadedRows {
	return { pageCountPastFirst: pages.length - 1, rowIds: idsOf(pages), lastPageIds: idsOf(pages.slice(-1)) }
}

/**
 * Returns a list holding the page, empty when there is none.
 * @param page - The page, if there is one.
 * @returns The list.
 */
function pageListOf<TNode>(page: ConnectionPage<TNode> | undefined): ConnectionPage<TNode>[] {
	return page === undefined ? [] : [page]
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
 * @returns The ids, rows without one left out.
 */
function idsOf<TNode>(pages: (ConnectionPage<TNode> | undefined)[]): Set<unknown> {
	return new Set(rowsOf(pages).map(idOf).filter((id) => id !== undefined))
}

/**
 * Reads one page after the given cursor from the network.
 * @param client - The graph client reading the page.
 * @param options - The connection's document, variables and page selector.
 * @param after - The cursor the page starts after, none for the first page.
 * @returns The page, or undefined when it could not be read.
 */
async function readPage<TData, TVariables extends AnyVariables, TNode>(
	client: Client,
	options: ConnectionOptions<TData, TVariables, TNode>,
	after: string | null | undefined,
): Promise<ConnectionPage<TNode> | undefined> {
	const variables = { ...options.variables, after } as TVariables
	const answer = await client.query(options.query, variables, { requestPolicy: 'network-only' }).toPromise()
	return pageIn(answer.data, options.select)
}

/**
 * Reports whether a query state answers the given variables rather than ones the query ran with before.
 * @param result - The query state.
 * @param variables - The variables the query runs with now.
 * @returns Whether the state belongs to them.
 */
function answers<TData>(result: UseQueryState<TData>, variables: object): boolean {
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
 * Returns the rows of the given pages in order, each node with an id listed once.
 * @param pages - The pages, the first possibly not loaded yet.
 * @returns The rows.
 */
function rowsOf<TNode>(pages: (ConnectionPage<TNode> | undefined)[]): TNode[] {
	const seen = new Set<unknown>()
	const rows: TNode[] = []
	for (const edge of pages.flatMap((page) => page?.edges ?? [])) {
		const id = idOf(edge.node)
		if (id === undefined || !seen.has(id)) {
			seen.add(id)
			rows.push(edge.node)
		}
	}
	return rows
}

/**
 * Returns the id a node carries.
 * @param node - The node.
 * @returns The id, undefined when the node has none.
 */
function idOf(node: unknown): unknown {
	return (node as { id?: unknown }).id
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
