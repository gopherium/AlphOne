// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, test } from 'vitest'

import { declarations } from './stylesheet'

test('fades a done task and strikes through its title alone, never the contact name beside it', () => {
	const weak = '--wpds-color-foreground-content-neutral-weak'

	expect(declarations('.alphone-tasks__title--done')).toEqual({
		color: `var(${weak})`,
	})
	expect(declarations('.alphone-tasks__title--done .alphone-tasks__title-link')).toEqual({
		'text-decoration': 'line-through',
	})
})

test('sets the contact link on the title line, its focus ring clear of the last word, without growing the line', () => {
	const gap = '--wpds-dimension-gap-sm'
	const line = '--wpds-typography-line-height-sm'
	const button = '--wpds-dimension-size-sm'

	expect(declarations('.alphone-tasks__open-contact')).toMatchObject({
		'vertical-align': 'top',
		'max-width': `calc(100% - var(${gap}))`,
		'margin-inline-start': `var(${gap})`,
		'margin-block': `calc((var(${line}) - var(${button})) / 2)`,
	})
})

test('draws the contact name as a small quiet note beside the title, regular weight in the weak colour', () => {
	const weak = '--wpds-color-foreground-content-neutral-weak'
	const regular = '--wpds-typography-font-weight-default'
	const small = '--wpds-typography-font-size-sm'

	expect(declarations('.alphone-tasks__open-contact')).toMatchObject({
		'font-size': `var(${small})`,
		'font-weight': `var(${regular})`,
	})
	expect(declarations('.alphone-tasks__title .alphone-tasks__open-contact')).toEqual({
		color: `var(${weak})`,
	})
})

test('darkens the contact name while it is pointed at, pressed or focused, like a quiet WordPress button', () => {
	const active = '--wpds-color-foreground-interactive-neutral-active'

	expect(declarations('.alphone-tasks__title .alphone-tasks__open-contact:is(:hover, :active, :focus)')).toEqual({
		color: `var(${active})`,
	})
})

test('puts the contact name on its own line under the title on a phone, its icon flush with the title', () => {
	const padding = '--wpds-dimension-padding-sm'
	const border = '--wpds-border-width-xs'
	const gap = '--wpds-dimension-gap-xs'

	expect(declarations('.alphone-tasks__open-contact', '(max-width: 639px)')).toEqual({
		display: 'flex',
		width: 'fit-content',
		'max-width': `calc(100% + var(${padding}) + var(${border}))`,
		'margin-inline-start': `calc(-1 * (var(${padding}) + var(${border})))`,
		'margin-block': `var(${gap}) 0`,
	})
})

test('keeps a long contact name on one line, cut short with an ellipsis', () => {
	expect(declarations('.alphone-tasks__contact-name')).toEqual({
		'min-width': '0',
		overflow: 'hidden',
		'text-overflow': 'ellipsis',
		'white-space': 'nowrap',
	})
})

test('gives the time column one width on every row, the widest times of the format locale held in it unseen', () => {
	const weak = '--wpds-color-foreground-content-neutral-weak'

	expect(declarations('.alphone-tasks__time')).toEqual({
		display: 'flex',
		flex: 'none',
		'flex-direction': 'column',
		color: `var(${weak})`,
		'font-variant-numeric': 'tabular-nums',
		'white-space': 'nowrap',
	})
	expect(declarations('.alphone-tasks__time::before')).toEqual({ content: 'attr(data-morning)' })
	expect(declarations('.alphone-tasks__time::after')).toEqual({ content: 'attr(data-evening)' })
	expect(declarations('.alphone-tasks__time::before,\n.alphone-tasks__time::after')).toEqual({
		height: '0',
		overflow: 'hidden',
		visibility: 'hidden',
	})
})

test('gives the time and the title one lead group, 256px wide at least beside a due date, a share on a phone', () => {
	const phone = '(max-width: 639px)'
	const dueDateListsSelector = ':is(.alphone-tasks__contact-block, .alphone-tasks__overdue)'

	expect(declarations('.alphone-tasks__lead')).toEqual({ flex: '999', 'min-width': '0' })
	expect(declarations(`${dueDateListsSelector} .alphone-tasks__row`)).toEqual({ 'flex-wrap': 'wrap' })
	expect(declarations(`${dueDateListsSelector} .alphone-tasks__lead`)).toEqual({ 'flex-basis': '256px' })
	expect(declarations(`${dueDateListsSelector} .alphone-tasks__lead`, phone)).toEqual({ 'flex-basis': '45%' })
	expect(declarations('.alphone-tasks__lead', phone)).toEqual({ 'flex-basis': '57%' })
	expect(declarations('.alphone-tasks__title')).toEqual({
		flex: '1',
		'min-width': '0',
		'overflow-wrap': 'anywhere',
	})
	expect(declarations('.alphone-tasks__contact-block .alphone-tasks__title')).toEqual({})
	expect(declarations('.alphone-tasks__title', phone)).toEqual({})
})

test('keeps the due date and Postpone in one group, on two lines only in a row too narrow for both', () => {
	expect(declarations('.alphone-tasks__schedule')).toEqual({
		flex: '1 0 auto',
		'flex-wrap': 'wrap',
		'align-self': 'flex-start',
		'max-width': '100%',
	})
	expect(declarations('.alphone-tasks__schedule:empty')).toEqual({ display: 'none' })
	expect(declarations('.alphone-tasks__push')).toEqual({ flex: 'none', 'margin-inline-start': 'auto' })
})

test('lowers the first title line to the middle of Postpone, on the rows that show Postpone', () => {
	const buttonHeight = '--wpds-dimension-size-md'
	const lineHeight = '--wpds-typography-line-height-sm'

	expect(declarations('.alphone-tasks__row:has(.alphone-tasks__push) .alphone-tasks__lead')).toEqual({
		'margin-block': `calc((var(${buttonHeight}) - var(${lineHeight})) / 2)`,
	})
})

test('centres the checkbox on the first title line at every text size, with and without Postpone in the row', () => {
	const checkboxHeight = '--wpds-dimension-size-2xs'
	const titleFontSize = '--wpds-typography-font-size-md'
	const buttonHeight = '--wpds-dimension-size-md'
	const lineHeight = '--wpds-typography-line-height-sm'

	expect(declarations('.alphone-tasks__check')).toEqual({
		flex: 'none',
		'align-self': 'flex-start',
		'margin-block': `calc((1lh - var(${checkboxHeight})) / 2)`,
		'font-size': `var(${titleFontSize})`,
		'line-height': `var(${lineHeight})`,
	})
	const postponeRowCheckbox = declarations('.alphone-tasks__row:has(.alphone-tasks__push) .alphone-tasks__check')
	expect(postponeRowCheckbox['margin-block'].replace(/\s+/g, ' ')).toBe(
		`calc( (var(${buttonHeight}) - var(${lineHeight}) + 1lh - var(${checkboxHeight})) / 2 )`,
	)
})

test('keeps the High badge at its own width, centred on the first title line without growing the line', () => {
	const lineHeight = '--wpds-typography-line-height-sm'
	const badgeHeight = '--wpds-dimension-size-sm'

	expect(declarations('.alphone-tasks__priority')).toEqual({
		flex: 'none',
		'margin-block': `calc((var(${lineHeight}) - var(${badgeHeight})) / 2)`,
	})
})

test('draws each day arrow square with no side padding, as WordPress draws an icon button', () => {
	expect(declarations('.alphone-tasks__day-navigation-link')).toEqual({
		'--wp-ui-button-aspect-ratio': '1',
		'--wp-ui-button-min-width': 'unset',
		'--wp-ui-button-padding-inline': '0px',
	})
})

test('pulls the Done toggle text onto the list edge by the padding and border of its button', () => {
	const padding = '--wpds-dimension-padding-md'
	const border = '--wpds-border-width-xs'

	expect(declarations('.alphone-tasks__done-toggle')).toEqual({
		'margin-inline-start': `calc(-1 * (var(${padding}) + var(${border})))`,
	})
})

test('turns the Done chevron over while the group is open, with no animation when less motion is asked for', () => {
	expect(declarations('.alphone-tasks__done-toggle[data-panel-open] .alphone-tasks__done-chevron')).toEqual({
		rotate: '180deg',
	})
	expect(declarations('.alphone-tasks__done-chevron')).toEqual({})
	expect(declarations('.alphone-tasks__done-chevron', 'not (prefers-reduced-motion)')).toEqual({
		transition: 'rotate 0.15s ease-out',
	})
})
