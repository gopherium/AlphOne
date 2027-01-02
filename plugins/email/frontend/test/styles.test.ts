// SPDX-License-Identifier: AGPL-3.0-or-later

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { declarationsIn } from '@alphone/frontend-sdk/testing'
import { expect, test } from 'vitest'

/**
 * Returns the text of one file of the plugin's frontend.
 * @param name - The file name, read from the plugin's frontend folder.
 * @returns The text.
 */
function source(name: string): string {
	return readFileSync(join(import.meta.dirname, '..', name), 'utf8')
}

/**
 * Returns the declarations of the rule for exactly one selector in the email sheet.
 * @param selector - The selector of the rule.
 * @param media - The condition of the media block holding the rule, the top level when absent.
 * @returns The declarations, keyed by property.
 */
function declarations(selector: string, media?: string): Record<string, string> {
	return declarationsIn(source('email.css'), selector, media)
}

/** oneColumn is the class of the inbox while it keeps the sender column alone. */
const oneColumn = '.alphone-plugin-email-inbox--one-column'

/** belowWideBreakpoint is the condition of the block where the sender cap shrinks. */
const belowWideBreakpoint = '(max-width: 1279px)'

/** smallViewport is the condition of the block where a thread runs from edge to edge. */
const smallViewport = '(max-width: 781px)'

/**
 * Returns every selector of a sheet's rules, comments and media conditions left out.
 * @param sheet - The text of the stylesheet.
 * @returns The selectors, each part of a selector list on its own, in the order the sheet names them.
 */
function selectorsIn(sheet: string): string[] {
	const heads = [...sheet.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{/g)].map((match) => match[1].trim())
	return heads.filter((head) => !head.startsWith('@')).flatMap((head) => head.split(',').map((part) => part.trim()))
}

test('draws the row above the inbox as the list header row: 48px at least, 20px at the sides, a rule under it', () => {
	const stroke = '--wpds-color-stroke-surface-neutral'

	expect(declarations('.alphone-plugin-email-inbox__header')).toEqual({
		'box-sizing': 'border-box',
		'flex-shrink': '0',
		'min-block-size': '48px',
		'padding-inline': '20px',
		'border-block-end': `1px solid var(${stroke})`,
	})
})

test('stacks the subject line over the preview, the cell filling its column and giving way to it', () => {
	const gap = '--wpds-dimension-gap-xs'

	expect(declarations('.alphone-plugin-email-inbox__cell')).toEqual({
		display: 'flex',
		'flex-direction': 'column',
		gap: `var(${gap})`,
		'min-inline-size': '0',
		'max-inline-size': '100%',
	})
})

test('caps the address under the sender at 22em like the sender line, so the sender column stops too', () => {
	expect(declarations('.alphone-plugin-email-inbox__address')).toEqual({ 'max-inline-size': '22em' })
})

test('lets the box around each column cell give way to its column, so the subject cuts at the column edge', () => {
	expect(declarations('.alphone-plugin-email-inbox td > .dataviews-view-table__cell-content-wrapper')).toEqual({
		'min-inline-size': '0',
		'max-inline-size': 'none',
	})
})

test('draws the subject line of the cell in the normal foreground past the sender cap, its marks free to wrap', () => {
	const normal = '--wpds-color-foreground-content-neutral'

	expect(declarations('.alphone-plugin-email-inbox__cell > .alphone-plugin-email-inbox__line')).toEqual({
		'flex-wrap': 'wrap',
		'max-inline-size': 'none',
		color: `var(${normal})`,
	})
})

test('keeps a subject 4em wide beside its marks and no wider than its words, so the marks drop under it first', () => {
	const subjectSelector =
		'.alphone-plugin-email-inbox__cell > .alphone-plugin-email-inbox__line > .alphone-plugin-email-inbox__text'

	expect(declarations(subjectSelector)).toEqual({ flex: '1 1 4em', 'max-inline-size': 'max-content' })
})

test('sets a line and the marks beside it in a row capped at the same width', () => {
	const gap = '--wpds-dimension-gap-xs'

	expect(declarations('.alphone-plugin-email-inbox__line')).toEqual({
		display: 'flex',
		'align-items': 'center',
		gap: `var(${gap})`,
		'max-inline-size': '22em',
	})
})

test('keeps the marks beside a line whole while the line gives way', () => {
	expect(declarations('.alphone-plugin-email-inbox__line > :not(.alphone-plugin-email-inbox__text)')).toEqual({
		flex: 'none',
	})
})

test('sets the badges and the file glyph of a line in one box centred on it, so they wrap together', () => {
	const gap = '--wpds-dimension-gap-xs'

	expect(declarations('.alphone-plugin-email-inbox__marks')).toEqual({
		display: 'inline-flex',
		'align-items': 'center',
		gap: `var(${gap})`,
	})
})

test('sets the file glyph in a box of its own size, so it centres on its line and adds nothing to the row', () => {
	expect(declarations('.alphone-plugin-email-inbox__file')).toEqual({ display: 'inline-flex' })
})

test('cuts a line too long for its cell with an ellipsis', () => {
	expect(declarations('.alphone-plugin-email-inbox__text')).toEqual({
		overflow: 'hidden',
		'text-overflow': 'ellipsis',
		'white-space': 'nowrap',
	})
})

test('draws the address and the preview in the weak foreground', () => {
	const weak = '--wpds-color-foreground-content-neutral-weak'

	expect(declarations('.alphone-plugin-email-inbox__weak')).toEqual({ color: `var(${weak})` })
})

test('stacks the sender over the subject in one column 4px apart, the subject small and weak under it', () => {
	const gap = '--wpds-dimension-gap-xs'
	const weak = '--wpds-color-foreground-content-neutral-weak'
	const [size, weight, height] = ['font-size-sm', 'font-weight-default', 'line-height-xs']

	expect(declarations('.alphone-plugin-email-inbox__lines')).toEqual({
		display: 'flex',
		'flex-direction': 'column',
		gap: `var(${gap})`,
	})
	expect(declarations('.alphone-plugin-email-inbox__lines > .alphone-plugin-email-inbox__line:last-child')).toEqual({
		color: `var(${weak})`,
		'font-size': `var(--wpds-typography-${size})`,
		'font-weight': `var(--wpds-typography-${weight})`,
		'line-height': `var(--wpds-typography-${height})`,
	})
})

test('lets a badge pass the edge of the link around both lines in one column, so none is cut', () => {
	const titleCell = `${oneColumn} .dataviews-view-table td .dataviews-view-table__cell-content-wrapper`

	expect(declarations(`${titleCell}.dataviews-title-field--clickable`)).toEqual({ overflow: 'visible' })
})

test('gives the no mailbox state a callout 320px tall at least, padded 64px and 32px, with no side margin', () => {
	expect(declarations('.alphone-plugin-email-inbox__callout')).toEqual({
		'min-block-size': '320px',
		'padding-block': '64px',
		'padding-inline': '32px',
		'margin-inline': '0',
	})
})

test('starts every rule with a class of its own, so no rule reaches a plugin that loaded its sheet first', () => {
	const selectors = selectorsIn(source('email.css'))

	expect(selectors.length).toBeGreaterThan(0)
	expect(selectors.filter((selector) => !selector.startsWith('.alphone-plugin-email'))).toEqual([])
})

test('keeps the width blocks at the end of the sheet', () => {
	const sheet = source('email.css')
	const blocks = [...sheet.matchAll(/@media[^{]*\{/g)]
	const start = blocks[0]?.index ?? sheet.length

	expect(blocks.map((block) => block[0])).toEqual([`@media ${belowWideBreakpoint} {`, `@media ${smallViewport} {`])
	expect(/\n[^\t\n}@]/.test(sheet.slice(start + 1))).toBe(false)
})

test('caps the sender and its address at 14em below 1280px, so the subject keeps room for its marks', () => {
	expect(declarations('.alphone-plugin-email-inbox__line', belowWideBreakpoint)).toEqual({ 'max-inline-size': '14em' })
	expect(declarations('.alphone-plugin-email-inbox__address', belowWideBreakpoint)).toEqual({
		'max-inline-size': '14em',
	})
})

test('lets each line of the narrow sender cell fill it in place of a cap, so a phone never scrolls sideways', () => {
	expect(declarations(`${oneColumn} .dataviews-view-table__primary-column-content`)).toEqual({ 'flex-grow': '1' })
	expect(declarations(`${oneColumn} .alphone-plugin-email-inbox__line`)).toEqual({
		'inline-size': '0',
		'min-inline-size': '100%',
	})
})

test("lets the narrow subject line's marks overhang it by 2px, so a badge row grows as much as a Sent row", () => {
	expect(declarations(`${oneColumn} .alphone-plugin-email-inbox__marks`)).toEqual({ 'margin-block': '-2px' })
})

test('centres a thread page in a column 768px wide at most, where a word too long for its line breaks anywhere', () => {
	expect(declarations('.alphone-plugin-email-thread')).toEqual({
		'inline-size': '100%',
		'max-inline-size': '768px',
		'margin-inline': 'auto',
		'overflow-wrap': 'anywhere',
	})
})

test('gives way to a long name in the header of a card, so it wraps before the arrow', () => {
	expect(declarations('.alphone-plugin-email-thread__byline')).toEqual({ 'min-inline-size': '0' })
})

test('cuts the start of a closed mail with an ellipsis at the end of one line', () => {
	expect(declarations('.alphone-plugin-email-thread__preview')).toEqual({
		overflow: 'hidden',
		'text-overflow': 'ellipsis',
		'white-space': 'nowrap',
	})
})

test('draws the headers of a mail as a table as wide as its words, the weak labels 16px before their values', () => {
	const headers = '.alphone-plugin-email-thread__headers'
	const weak = '--wpds-color-foreground-content-neutral-weak'
	const gap = '--wpds-dimension-gap-lg'
	const [size, weight, height] = ['font-size-md', 'font-weight-default', 'line-height-sm']

	expect(declarations(headers)).toEqual({
		'inline-size': 'fit-content',
		'border-collapse': 'collapse',
		'font-size': `var(--wpds-typography-${size})`,
		'line-height': `var(--wpds-typography-${height})`,
	})
	expect(declarations(`${headers} th`)).toEqual({
		'padding-block': '0 6px',
		'padding-inline': `0 var(${gap})`,
		color: `var(${weak})`,
		'font-weight': `var(--wpds-typography-${weight})`,
		'text-align': 'start',
		'vertical-align': 'baseline',
		'white-space': 'nowrap',
	})
	expect(declarations(`${headers} td`)).toEqual({
		'padding-block': '0 6px',
		'padding-inline': '0',
		'vertical-align': 'baseline',
	})
})

test('keeps the line breaks and the spaces of the text of a mail', () => {
	expect(declarations('.alphone-plugin-email-thread__text')).toEqual({
		'white-space': 'pre-wrap',
		'unicode-bidi': 'plaintext',
	})
})

test('draws the words beside the text of a mail in the weak foreground', () => {
	const weak = '--wpds-color-foreground-content-neutral-weak'

	expect(declarations('.alphone-plugin-email-thread__weak')).toEqual({ color: `var(${weak})` })
})

test('runs the cards of a thread from edge to edge below 782px, their words in line with the title', () => {
	const padding = '--wpds-dimension-padding-lg'

	expect(declarations('.alphone-plugin-email-thread__cards', smallViewport)).toEqual({
		'margin-inline': 'calc(-1 * var(--godmin-canvas-gutter, 0px))',
	})
	expect(declarations('.alphone-plugin-email-thread__card', smallViewport)).toEqual({
		'--wp-ui-card-padding': `var(${padding})`,
		'border-inline-width': '0',
		'border-radius': '0',
	})
})

test('loads with the inbox and the thread screens alone, never with what the first paint or a contact holds', () => {
	const sourceFiles = readdirSync(join(import.meta.dirname, '..')).filter((name) => /\.tsx?$/.test(name))

	const filesImportingTheSheet = sourceFiles.filter((name) => source(name).includes('email.css')).sort()

	expect(filesImportingTheSheet).toEqual(['EmailInboxScreen.tsx', 'EmailThreadScreen.tsx'])
})
