// SPDX-License-Identifier: AGPL-3.0-or-later

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { declarationsIn } from '@alphone/frontend-sdk/testing'
import { expect, test } from 'vitest'

/** canvasGutter is the space the admin keeps at both sides of a page. */
const canvasGutter = 'var(--godmin-canvas-gutter)'

/**
 * Returns the text of one file of the plugin's frontend.
 * @param fileName - The file name, read from the plugin's frontend folder.
 * @returns The text.
 */
function frontendFileText(fileName: string): string {
	return readFileSync(join(import.meta.dirname, '..', fileName), 'utf8')
}

/**
 * Returns the declarations of one rule of the conversations page in the WhatsApp sheet.
 * @param selector - The selector of the rule after the class of the page.
 * @returns The declarations, keyed by property.
 */
function pageDeclarations(selector: string): Record<string, string> {
	return declarationsIn(frontendFileText('whatsapp.css'), `.alphone-plugin-whatsapp-conversations ${selector}`)
}

/**
 * Returns the selectors of every rule of a stylesheet, each one of a selector list on its own.
 * @param sheet - The text of the stylesheet.
 * @returns The selectors, in the order the stylesheet names them.
 */
function ruleSelectors(sheet: string): string[] {
	const sheetWithoutComments = sheet.replace(/\/\*[\s\S]*?\*\//g, '')
	return [...sheetWithoutComments.matchAll(/([^{};]+)\{/g)]
		.map((match) => match[1].trim())
		.filter((selectorList) => !selectorList.startsWith('@'))
		.flatMap((selectorList) => selectorList.split(/,(?![^(]*\))/))
		.map((selector) => selector.trim())
}

test('spans the page with each conversation row, its icon lined up with the page title', () => {
	const iconInset = '--wpds-dimension-padding-xs'
	const rowPadding = '--wpds-dimension-padding-sm'
	const weakTextColor = '--wpds-color-foreground-content-neutral-weak'

	expect(pageDeclarations('.godmin-navigation-list')).toEqual({ 'margin-inline': `calc(-1 * ${canvasGutter})` })
	expect(pageDeclarations('.godmin-navigation-item')).toEqual({
		margin: '0',
		'padding-block': `var(${rowPadding})`,
		'padding-inline': `calc(${canvasGutter} - var(${iconInset})) ${canvasGutter}`,
		border: '0',
		'border-radius': '0',
		color: `var(${weakTextColor})`,
	})
})

test('draws a line above each conversation and its name in bold, as WordPress draws a list', () => {
	const lineWidth = '--wpds-border-width-xs'
	const lineColor = '--wpds-color-stroke-surface-neutral-weak'
	const nameWeight = '--wpds-typography-font-weight-emphasis'

	expect(pageDeclarations('.godmin-navigation-list > li')).toEqual({
		'border-block-start': `var(${lineWidth}) solid var(${lineColor})`,
	})
	expect(pageDeclarations('.alphone-conversation__name')).toEqual({ 'font-weight': `var(${nameWeight})` })
})

test('fills a row under the pointer or the focus and draws the focus ring inside it, as WordPress draws a list', () => {
	const activeBackgroundColor = '--wpds-color-background-interactive-neutral-weak-active'
	const activeTextColor = '--wpds-color-foreground-interactive-neutral-active'
	const ringWidth = '--wpds-border-width-focus'

	expect(pageDeclarations('.godmin-navigation-item:is(:hover, :focus)')).toEqual({
		background: `var(${activeBackgroundColor})`,
		color: `var(${activeTextColor})`,
	})
	expect(pageDeclarations('.godmin-navigation-item:focus-visible')).toEqual({
		'outline-offset': `calc(-1 * var(${ringWidth}))`,
	})
})

test('leaves the space under the number filter to the page', () => {
	expect(pageDeclarations('.alphone-conversation-filter')).toEqual({ 'margin-block-end': '0' })
})

test('starts every rule with a class of the plugin, so no rule reaches another screen', () => {
	const selectors = ruleSelectors(frontendFileText('whatsapp.css'))

	expect(selectors.length).toBeGreaterThan(0)
	expect(selectors.filter((selector) => !selector.startsWith('.alphone-plugin-whatsapp-'))).toEqual([])
})

test('loads its rules with the conversations page, never with the files the first paint loads', () => {
	expect(frontendFileText('ConversationsScreen.tsx')).toContain("import './whatsapp.css'")
	for (const firstPaintFile of ['index.ts', 'routes.tsx']) {
		expect(frontendFileText(firstPaintFile), firstPaintFile).not.toContain('whatsapp.css')
	}
})
