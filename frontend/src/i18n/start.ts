// SPDX-License-Identifier: AGPL-3.0-or-later

import { DEFAULT_TEXT_DOMAIN, defaultDomainCatalogFor } from '@gopherium/godmin'
import { globCatalogs, startLocale } from '@gopherium/gottext'
import type { Catalog, CatalogEntry } from '@gopherium/gottext'
import { DOMAIN as BRICK_DOMAIN, catalogFor as brickCatalogFor } from '@gopherium/react-auth'

import type { FrontendPlugin } from '@alphone/frontend-sdk'

import { DEFAULT_LOCALE, fetchBoot } from './api'
import type { BootAnswer } from './api'
import { plugins } from '../plugins'

/** DOMAIN is the text domain AlphOne's own strings answer under. */
export const DOMAIN = 'alphone'

/** alphoneCatalogs holds the catalogues built from the committed sources. */
const alphoneCatalogs = import.meta.glob<{ default: Catalog }>('../languages/*.json')

/**
 * Returns the catalogue entry each plugin declares, skipping the ones declaring none.
 * @param registered - The plugins the build wired in.
 * @returns The declared entries, in registration order.
 */
export function declaredEntries(registered: FrontendPlugin[]): CatalogEntry[] {
	return registered.flatMap((plugin) => (plugin.locale === undefined ? [] : [plugin.locale]))
}

/**
 * Returns one catalogue entry per text domain the interface reads.
 * @returns The entries, AlphOne's own first and the bricks' last.
 */
export function localeEntries(): CatalogEntry[] {
	return [
		{ domain: DOMAIN, load: globCatalogs(alphoneCatalogs) },
		...declaredEntries(plugins),
		{ domain: BRICK_DOMAIN, load: brickCatalogFor },
		{ domain: DEFAULT_TEXT_DOMAIN, load: defaultDomainCatalogFor },
	]
}

/**
 * Settles the locale the interface stands in and loads the catalogues it reads.
 * @returns The answer of the read that settled the locale.
 */
export async function startAppLocale(): Promise<BootAnswer> {
	const read = fetchBoot()
	await startLocale(async () => (await read).locale, localeEntries(), { defaultLocale: DEFAULT_LOCALE })
	return read
}
