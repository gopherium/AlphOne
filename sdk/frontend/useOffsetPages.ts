// SPDX-License-Identifier: AGPL-3.0-or-later

import type { AnyVariables, TypedDocumentNode } from 'urql'

import { usePagedList } from './pageLoader'
import type { ConnectionResult, ListPage, RowWithId } from './pageLoader'

/** OffsetPage is one page of a list read by offset, beside the count of rows the whole list holds. */
export interface OffsetPage<TRow> {
	items: TRow[]
	total: number
}

/** OffsetPagesOptions names the document a list is read from and how its page is found. */
interface OffsetPagesOptions<TData, TVariables extends AnyVariables, TRow> {
	query: TypedDocumentNode<TData, TVariables>
	/** variables leave out the offset, which each page's read adds. */
	variables: TVariables & { offset?: undefined }
	select: (data: TData) => OffsetPage<TRow> | null | undefined
	pause?: boolean
}

/** offsetPosition is where an offset page starts, after that many rows of the list, or at the top for null. */
interface offsetPosition {
	offset: number | null
}

/**
 * Pages one list by offset, listing every row from one reading and reading every page again on a refetch.
 * @param options - The document, its variables, the page selector, and the pause flag.
 * @returns The merged rows beside the load more controls.
 */
export function useOffsetPages<TData, TVariables extends AnyVariables, TRow extends RowWithId>(
	options: OffsetPagesOptions<TData, TVariables, TRow>,
): ConnectionResult<TRow, TData> {
	return usePagedList<TData, TVariables, TRow, offsetPosition>({
		query: options.query,
		variables: { ...options.variables, offset: undefined },
		firstPosition: { offset: null },
		pageAt: (data, { offset }) => listPageFrom(options.select(data), offset ?? 0),
		pause: options.pause,
	})
}

/**
 * Returns an offset page as the rows it holds and the offset the page after it starts at.
 * @param page - The page, if the document holds one.
 * @param offset - The offset the page starts at.
 * @returns The page of the list, the last one when it is empty or reaches the total, undefined when there is none.
 */
function listPageFrom<TRow>(
	page: OffsetPage<TRow> | null | undefined,
	offset: number,
): ListPage<TRow, offsetPosition> | undefined {
	if (!page) {
		return undefined
	}
	const nextOffset = offset + page.items.length
	const isLastPage = nextOffset === offset || nextOffset >= page.total
	return { rows: page.items, nextPosition: isLastPage ? undefined : { offset: nextOffset } }
}
