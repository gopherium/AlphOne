// SPDX-License-Identifier: AGPL-3.0-or-later

import { operationData } from './graph.ts'
import type { Session } from './graph.ts'
import { seededContacts } from './operations.ts'
import type { SeedSample, SeededContact } from './operations.ts'
import { itemsFromPages } from './pages.ts'
import type { Page } from './pages.ts'
import { countSetting } from './settings.ts'
import type { Env } from './settings.ts'

/**
 * Returns a sample of the seeded contacts, as many as LOAD_SAMPLE_SIZE names, for a test's users to read and search.
 * @param session - The session to read through.
 * @param env - The environment holding the LOAD_ settings.
 * @returns The sample.
 */
export function seedSample(session: Session, env: Env): SeedSample {
	const size = countSetting(env, 'LOAD_SAMPLE_SIZE', 200)
	const contacts = itemsFromPages(size, (offset) => seededContactPage(session, offset))
	if (contacts.length === 0) {
		throw new Error('found no seeded contacts, run make load-seed first')
	}
	return { contacts }
}

/**
 * Returns the page of seeded contacts that starts at an offset, at the page size the server chooses.
 * @param session - The session to read through.
 * @param offset - How many seeded contacts come before the page.
 * @returns The page.
 */
function seededContactPage(session: Session, offset: number): Page<SeededContact> {
	const data = operationData(session, seededContacts, offset) as { contactPage: Page<SeededContact> } | null
	if (data === null) {
		throw new Error('the server rejected the read of the seeded contacts, check ALPHONE_URL and ALPHONE_TOKEN')
	}
	return data.contactPage
}
