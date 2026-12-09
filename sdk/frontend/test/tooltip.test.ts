// SPDX-License-Identifier: AGPL-3.0-or-later

import { Tooltip as wordpressTooltip } from '@wordpress/ui'
import { expect, test } from 'vitest'

import { Tooltip } from '../index'

test('hands plugins the WordPress tooltip', () => {
	expect(Tooltip).toBe(wordpressTooltip)
})
