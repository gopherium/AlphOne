// SPDX-License-Identifier: AGPL-3.0-or-later

import { listDate as godminListDate, startListDates } from '@gopherium/godmin/dates'
import { displayLocale } from '@gopherium/gottext'
import { getSettings } from '@wordpress/date'

/** lastStartLocale names the interface language the list dates were last started in. */
let lastStartLocale: string | undefined

/** lastStartSettings holds the date settings the last start here left behind. */
let lastStartSettings: ReturnType<typeof getSettings> | undefined

/**
 * Starts the list dates in the interface language unless they already stand in it.
 */
export function startDatesInDisplayLocale(): void {
	const locale = displayLocale()
	if (lastStartLocale !== locale || getSettings() !== lastStartSettings) {
		startListDates(locale)
		lastStartLocale = locale
		lastStartSettings = getSettings()
	}
}

/**
 * Returns a moment as the abbreviated date and time a list shows, in the interface language.
 * @param dateTime - The moment, as a Date or as the text a server stored.
 * @returns The date and time, such as Oct 13, 2026 5:04 pm.
 */
export function listDate(dateTime: Date | string): string {
	startDatesInDisplayLocale()
	return godminListDate(dateTime)
}
