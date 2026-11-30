// SPDX-License-Identifier: AGPL-3.0-or-later

/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect, test } from 'vitest'

test("checks every stylesheet with the admin's rules, whatever config a plugin folder holds", () => {
	const { scripts } = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'package.json'), 'utf8'))

	expect(scripts['lint:css']).toContain('--config ./stylelint.config.js')
})
