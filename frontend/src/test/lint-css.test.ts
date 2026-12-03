// SPDX-License-Identifier: AGPL-3.0-or-later

/// <reference types="node" />
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, onTestFinished, test } from 'vitest'

/** frontendFolder is the folder the lint:css script runs in. */
const frontendFolder = join(import.meta.dirname, '..', '..')

/** configWithoutRules is the text of a Stylelint config that holds no rule. */
const configWithoutRules = '{ "rules": {} }\n'

/** sheetSettingDesignToken is the text of a stylesheet that sets a design token. */
const sheetSettingDesignToken = '.alphone-plugin-invoices-total {\n\t--wpds-color-stroke-surface-neutral: red;\n}\n'

/** designTokenRule is the admin's rule against setting a design token. */
const designTokenRule = 'plugin-wpds/no-setting-wpds-custom-properties'

test("checks a stylesheet with the admin's rules when its folder holds a config of its own", () => {
	const sheetFolder = mkdtempSync(join(tmpdir(), 'alphone-lint-css-'))
	onTestFinished(() => rmSync(sheetFolder, { recursive: true, force: true }))
	const sheetPath = join(sheetFolder, 'invoices.css')
	writeFileSync(join(sheetFolder, '.stylelintrc.json'), configWithoutRules)
	writeFileSync(sheetPath, sheetSettingDesignToken)

	const lintRun = spawnSync('pnpm', ['run', 'lint:css', sheetPath], { cwd: frontendFolder, encoding: 'utf8' })

	expect(lintRun.stdout + lintRun.stderr).toContain(designTokenRule)
	expect(lintRun.status).toBe(2)
})
