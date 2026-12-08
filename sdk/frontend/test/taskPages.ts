// SPDX-License-Identifier: AGPL-3.0-or-later

import { gql } from 'urql'

/** tasksQuery reads one page of the day's tasks after a cursor. */
export const tasksQuery = gql`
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

/** TaskNode is one task row the tasks query lists. */
export interface TaskNode {
	id: string
	title: string
}

/**
 * Returns one page of task rows as the graph serializes it.
 * @param rows - The task rows the page lists.
 * @param hasNextPage - Whether the list holds rows past this page.
 * @returns The task connection holding the rows.
 */
export function pageOf(rows: TaskNode[], hasNextPage: boolean) {
	return {
		__typename: 'TaskConnection',
		edges: rows.map((row) => ({ __typename: 'TaskEdge', node: { __typename: 'Task', ...row }, cursor: row.id })),
		pageInfo: { __typename: 'PageInfo', hasNextPage, endCursor: rows.at(-1)?.id ?? null },
	}
}

/**
 * Lists the given titles as task rows keyed by their first word.
 * @param titles - The task titles.
 * @returns The task rows.
 */
export function rowsOf(...titles: string[]): TaskNode[] {
	return titles.map((title) => ({ id: title.split(' ')[0].toLowerCase(), title }))
}

/**
 * Returns the titles the hook exposes.
 * @param rows - The rows the hook exposes.
 * @returns The titles, in order.
 */
export function titles(rows: Pick<TaskNode, 'title'>[]) {
	return rows.map((row) => row.title)
}

/**
 * Returns the first task title in the query's own document.
 * @param data - The document the query read.
 * @returns The first title, or undefined when the document lists no task.
 */
export function firstTitleIn(data: unknown) {
	return (data as { tasks?: { edges: { node: TaskNode }[] } | null } | undefined)?.tasks?.edges[0]?.node.title
}

/**
 * Returns where a page after the cursor starts in the rows.
 * @param rows - The rows the server lists.
 * @param after - The cursor the read names, null for the first page.
 * @param isKeysetCursor - Whether a cursor names a position, as the server's keyset does, rather than a row.
 * @returns The index of the page's first row, the row count when no row follows the cursor or its row is gone.
 */
export function startOf(rows: TaskNode[], after: string | null, isKeysetCursor: boolean) {
	if (after === null) {
		return 0
	}
	if (isKeysetCursor) {
		const firstIndexPastCursor = rows.findIndex((row) => row.id > after)
		return firstIndexPastCursor < 0 ? rows.length : firstIndexPastCursor
	}
	const cursorRowIndex = rows.findIndex((row) => row.id === after)
	return cursorRowIndex < 0 ? rows.length : cursorRowIndex + 1
}

/**
 * Waits long enough for reads already answered to land.
 * @returns A promise that resolves after the wait.
 */
export function waitForAnsweredReads() {
	return new Promise((resolve) => setTimeout(resolve, 80))
}
