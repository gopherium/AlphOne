// SPDX-License-Identifier: AGPL-3.0-or-later

import { operationData } from './graph.ts'
import type { Session } from './graph.ts'
import { seededContacts } from './operations.ts'
import type { SeedSample, SeededContact } from './operations.ts'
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
	const data = operationData(session, seededContacts, { limit: size }) as
		{ contactPage: { items: SeededContact[] } } | null
	if (data === null) {
		throw new Error('the server rejected the read of the seeded contacts, check ALPHONE_URL and ALPHONE_TOKEN')
	}
	if (data.contactPage.items.length === 0) {
		throw new Error('found no seeded contacts, run make load-seed first')
	}
	return { contacts: data.contactPage.items }
}
