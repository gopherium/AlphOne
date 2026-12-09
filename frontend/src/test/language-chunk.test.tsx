// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, test } from 'vitest'

import { createAppRouter } from '../router'

test('loads the Language page in a chunk of its own, off the first paint', () => {
	const { component } = createAppRouter().routesById['/language'].options

	expect(typeof (component as { preload?: unknown }).preload).toBe('function')
})
