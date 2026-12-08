// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { itemAtDraw } from './mix.ts'
import type { MixEntry } from './mix.ts'

/** nineReadsOneWrite is a mix sending the read nine times in ten. */
const nineReadsOneWrite: MixEntry<string>[] = [
	{ item: 'read', weight: 9 },
	{ item: 'write', weight: 1 },
]

test('a draw lands on the entry whose share of the weights holds it', () => {
	assert.equal(itemAtDraw(nineReadsOneWrite, 0), 'read')
	assert.equal(itemAtDraw(nineReadsOneWrite, 0.89), 'read')
	assert.equal(itemAtDraw(nineReadsOneWrite, 0.9), 'write')
	assert.equal(itemAtDraw(nineReadsOneWrite, 0.99), 'write')
})

test('a mix of one entry always gives that entry', () => {
	assert.equal(itemAtDraw([{ item: 'only', weight: 3 }], 0.5), 'only')
})

test('an empty mix is rejected', () => {
	assert.throws(() => itemAtDraw([], 0.5), /the mix needs at least one entry/)
})

test('a weight that is not a positive whole number is rejected', () => {
	for (const weight of [0, -1, 1.5, Number.NaN]) {
		assert.throws(() => itemAtDraw([{ item: 'read', weight }], 0.5), /weight of read must be a whole number/)
	}
})

test('a draw outside 0 up to 1 is rejected', () => {
	for (const draw of [-0.1, 1, 2, Number.NaN]) {
		assert.throws(() => itemAtDraw(nineReadsOneWrite, draw), /the draw must be from 0 up to 1/)
	}
})
