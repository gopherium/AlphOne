// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, test } from 'vitest'

import { declarations } from './stylesheet'

/** quickAddFieldsSelector selects the quick add date, time and priority, every row child but the title. */
const quickAddFieldsSelector = '.alphone-tasks__add .godmin-form__row > :not(.godmin-form__grow)'

/** phoneMediaCondition is the condition of the small viewport block. */
const phoneMediaCondition = '(max-width: 639px)'

test('keeps the controls of a form row on one line while a message shows under one of them', () => {
	const row = '.godmin-form__row:has(input[data-validity-visible]:invalid)'
	expect(declarations(row)).toEqual({ 'align-items': 'flex-start' })
	const belowTheLabel = declarations(`${row} > button`)['margin-block-start']
	expect(belowTheLabel).toContain('--wpds-typography-line-height-xs')
	expect(belowTheLabel).toContain('--wpds-dimension-gap-sm')
})

test('lets only the quick add title grow, the date, the time and the priority keeping their basis', () => {
	expect(declarations(quickAddFieldsSelector)).toEqual({ 'flex-grow': '0' })
})

test('gives the quick add title its own line on a phone, the date, time and priority sharing the lines below', () => {
	expect(declarations('.alphone-tasks__add .godmin-form__grow', phoneMediaCondition)).toEqual({ 'flex-basis': '100%' })
	expect(declarations(quickAddFieldsSelector, phoneMediaCondition)).toEqual({ 'flex-grow': '1' })
})
