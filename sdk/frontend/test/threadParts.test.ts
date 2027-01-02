// SPDX-License-Identifier: AGPL-3.0-or-later

import * as godmin from '@gopherium/godmin'
import * as compose from '@wordpress/compose'
import { expect, test } from 'vitest'

import { CopyButton, FileRow, FileRowList, MoreItemsSeparator, useResizeObserver } from '../index'

test('hands plugins the parts a thread draws its messages with, the very ones godmin ships', () => {
	expect([CopyButton, FileRow, FileRowList, MoreItemsSeparator]).toEqual([
		godmin.CopyButton,
		godmin.FileRow,
		godmin.FileRowList,
		godmin.MoreItemsSeparator,
	])
	expect([CopyButton, FileRow, FileRowList, MoreItemsSeparator]).not.toContain(undefined)
})

test('hands plugins the size hook WordPress ships', () => {
	expect(useResizeObserver).toBeDefined()
	expect(useResizeObserver).toBe(compose.useResizeObserver)
})
