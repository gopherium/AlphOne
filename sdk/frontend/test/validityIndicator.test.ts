// SPDX-License-Identifier: AGPL-3.0-or-later

import { ValidityIndicator as wordpressValidityIndicator } from '@wordpress/ui'
import { expect, test } from 'vitest'

import { ValidityIndicator } from '../index'

test("hands plugins WordPress's own ValidityIndicator", () => {
	expect(ValidityIndicator).toBe(wordpressValidityIndicator)
})
