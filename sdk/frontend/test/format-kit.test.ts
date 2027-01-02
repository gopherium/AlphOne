// SPDX-License-Identifier: AGPL-3.0-or-later

import * as gottext from '@gopherium/gottext'
import { expect, test } from 'vitest'

import {
	formatBytes,
	formatDate,
	formatList,
	formatMoney,
	formatNumber,
	formatTime,
	formatWeekday,
	rememberFormatLocale,
} from '../index'

test('hands plugins the format functions the admin writes in, the very ones gottext ships', () => {
	const sdkFunctions = [
		formatBytes,
		formatDate,
		formatList,
		formatMoney,
		formatNumber,
		formatTime,
		formatWeekday,
		rememberFormatLocale,
	]

	expect(sdkFunctions).toEqual([
		gottext.formatBytes,
		gottext.formatDate,
		gottext.formatList,
		gottext.formatMoney,
		gottext.formatNumber,
		gottext.formatTime,
		gottext.formatWeekday,
		gottext.rememberFormatLocale,
	])
	expect(sdkFunctions).not.toContain(undefined)
})
