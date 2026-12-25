// SPDX-License-Identifier: AGPL-3.0-or-later

import { assertElementPatched, setViewport } from '@gopherium/godmin/testing'
import { expect, test } from 'vitest'

test('@wordpress/element works on React 19', async () => {
	await expect(assertElementPatched()).resolves.toBeUndefined()
})

test('a media query answers by the width a test sets', () => {
	setViewport({ width: 599 })
	expect(window.matchMedia('(min-width: 600px)').matches).toBe(false)

	setViewport({ width: 600 })
	expect(window.matchMedia('(min-width: 600px)').matches).toBe(true)
})
