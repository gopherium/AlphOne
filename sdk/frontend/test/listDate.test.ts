// SPDX-License-Identifier: AGPL-3.0-or-later

import { DEFAULT_TEXT_DOMAIN, defaultDomainCatalogFor } from '@gopherium/godmin'
import { startDates, listDate as godminListDate } from '@gopherium/godmin/dates'
import { rememberLocale } from '@gopherium/gottext'
import { resetLocale } from '@gopherium/gottext/testing'
import { resetLocaleData, setLocaleData } from '@wordpress/i18n'
import { afterEach, expect, test } from 'vitest'

import { listDate, startDatesInDisplayLocale } from '../dataviews'

/** Switches the interface to Spanish with the catalogue of godmin loaded. */
async function switchInterfaceToSpanish(): Promise<void> {
	setLocaleData(await defaultDomainCatalogFor('es-ES'), DEFAULT_TEXT_DOMAIN)
	rememberLocale('es-ES')
}

afterEach(() => {
	resetLocaleData(undefined, DEFAULT_TEXT_DOMAIN)
	resetLocale()
})

test('writes a moment a server stored as the date and time a list shows', () => {
	expect(listDate('2026-10-13T15:04:00Z')).toBe('Oct 13, 2026 3:04 pm')
})

test('writes a moment handed as a date the same way', () => {
	expect(listDate(new Date('2026-10-13T15:04:00Z'))).toBe('Oct 13, 2026 3:04 pm')
})

test('starts the dates in the reader’s language for a list that writes them through godmin', async () => {
	await switchInterfaceToSpanish()

	startDatesInDisplayLocale()

	expect(godminListDate('2026-08-03T09:05:00Z')).toBe('3 Ago 2026 09:05')
})

test('writes list dates in the language the reader settled on', async () => {
	await switchInterfaceToSpanish()

	expect(listDate('2026-08-03T09:05:00Z')).toBe('3 Ago 2026 09:05')
})

test('writes list dates again in the language a later boot settles on', async () => {
	expect(listDate('2026-08-03T09:05:00Z')).toBe('Aug 3, 2026 9:05 am')
	await switchInterfaceToSpanish()

	expect(listDate('2026-08-03T09:05:00Z')).toBe('3 Ago 2026 09:05')
})

test('writes list dates in the interface language after a start elsewhere left them in another', async () => {
	expect(listDate('2026-08-03T09:05:00Z')).toBe('Aug 3, 2026 9:05 am')
	setLocaleData(await defaultDomainCatalogFor('es-ES'), DEFAULT_TEXT_DOMAIN)
	startDates('es-ES')
	resetLocaleData(undefined, DEFAULT_TEXT_DOMAIN)

	expect(listDate('2026-08-03T09:05:00Z')).toBe('Aug 3, 2026 9:05 am')
})
