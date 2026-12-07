// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { itemsFromPages } from './pages.ts'
import type { Page } from './pages.ts'

/**
 * Returns a reader over a list that answers pages of a fixed size and records each offset it is asked for.
 * @param list - The whole list the pages come from.
 * @param pageSize - How many items one page holds.
 * @param offsets - The offsets asked for, in order.
 * @returns The reader.
 */
function pagesOf(list: number[], pageSize: number, offsets: number[]): (offset: number) => Page<number> {
	return (offset) => {
		offsets.push(offset)
		return { items: list.slice(offset, offset + pageSize), total: list.length }
	}
}

test('items are read page after page until the size is reached', () => {
	const offsets: number[] = []
	assert.deepEqual(itemsFromPages(5, pagesOf([1, 2, 3, 4, 5, 6, 7, 8], 2, offsets)), [1, 2, 3, 4, 5])
	assert.deepEqual(offsets, [0, 2, 4])
})

test('one page that holds the size is one read', () => {
	const offsets: number[] = []
	assert.deepEqual(itemsFromPages(3, pagesOf([1, 2, 3, 4], 50, offsets)), [1, 2, 3])
	assert.deepEqual(offsets, [0])
})

test('reading stops when every item of the list is read', () => {
	const offsets: number[] = []
	assert.deepEqual(itemsFromPages(10, pagesOf([1, 2, 3], 2, offsets)), [1, 2, 3])
	assert.deepEqual(offsets, [0, 2])
})

test('an empty list gives no items after one read', () => {
	const offsets: number[] = []
	assert.deepEqual(itemsFromPages(10, pagesOf([], 2, offsets)), [])
	assert.deepEqual(offsets, [0])
})

test('reading stops at an empty page even when the total promises more', () => {
	let reads = 0
	const items = itemsFromPages(10, (offset) => {
		reads += 1
		return { items: offset === 0 ? [1, 2] : [], total: 100 }
	})
	assert.deepEqual(items, [1, 2])
	assert.equal(reads, 2)
})
