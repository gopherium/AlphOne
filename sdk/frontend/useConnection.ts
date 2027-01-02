// SPDX-License-Identifier: AGPL-3.0-or-later

import type { AnyVariables, TypedDocumentNode } from 'urql'

import { usePagedList } from './pageLoader'
import type { ConnectionResult, ListPage, RowWithId } from './pageLoader'

export type { ConnectionResult } from './pageLoader'

/** ConnectionPage is one Relay page as the graph serializes it. */
export interface ConnectionPage<TNode> {
	edges: { node: TNode }[]
	pageInfo: { hasNextPage: boolean; endCursor?: string | null }
}

/** ConnectionOptions names the document a connection is read from and how its page is found. */
interface ConnectionOptions<TData, TVariables extends AnyVariables, TNode> {
	query: TypedDocumentNode<TData, TVariables>
	variables: TVariables & { after?: string | null }
	select: (data: TData) => ConnectionPage<TNode> | null | undefined
	pause?: boolean
}

/** cursorPosition is where a connection's page starts: after the row a cursor names, or at the top without one. */
interface cursorPosition {
	after: string | null | undefined
}

/**
 * Pages one Relay connection by cursor, listing every row from one reading and reading every page again on a refetch.
 * @param options - The document, its variables, the page selector, and the pause flag.
 * @returns The merged rows beside the load more controls.
 */
export function useConnection<TData, TVariables extends AnyVariables, TNode extends RowWithId>(
	options: ConnectionOptions<TData, TVariables, TNode>,
): ConnectionResult<TNode, TData> {
	return usePagedList<TData, TVariables, TNode, cursorPosition>({
		query: options.query,
		variables: { ...options.variables, after: undefined },
		firstPosition: { after: null },
		pageAt: (data) => listPageOf(options.select(data)),
		pause: options.pause,
	})
}

/**
 * Returns a connection's page as the rows it holds and the cursor the page after it starts at.
 * @param page - The connection's page, if the document holds one.
 * @returns The page of the list, undefined when there is none.
 */
function listPageOf<TNode>(
	page: ConnectionPage<TNode> | null | undefined,
): ListPage<TNode, cursorPosition> | undefined {
	if (!page) {
		return undefined
	}
	const { hasNextPage, endCursor } = page.pageInfo
	return {
		rows: page.edges.map((edge) => edge.node),
		nextPosition: hasNextPage ? { after: endCursor } : undefined,
	}
}
