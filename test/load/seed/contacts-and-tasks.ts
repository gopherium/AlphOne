// SPDX-License-Identifier: AGPL-3.0-or-later

import exec from 'k6/execution'
import type { Options } from 'k6/options'

import { operationData, sendOperation, sessionFrom } from '../lib/graph.ts'
import { dateAfterDays, seedContact, seedTask } from '../lib/operations.ts'
import { countSetting, durationSetting } from '../lib/settings.ts'

/** seedDays is how many days from today the seeded tasks are spread over. */
const seedDays = countSetting(__ENV, 'LOAD_SEED_DAYS', 30)

/** options store LOAD_SEED_CONTACTS contacts with a few users, stopping at the first failed operation. */
export const options: Options = {
	scenarios: {
		seed: {
			executor: 'shared-iterations',
			vus: countSetting(__ENV, 'LOAD_SEED_USERS', 10),
			iterations: countSetting(__ENV, 'LOAD_SEED_CONTACTS', 2000),
			maxDuration: durationSetting(__ENV, 'LOAD_SEED_MAX_DURATION', '10m'),
		},
	},
	thresholds: { failed_operations: [{ threshold: 'rate==0', abortOnFail: true }] },
}

/** session is where the seed sends its operations. */
const session = sessionFrom(__ENV)

/** Stores one seeded contact and one task for it. */
export default function (): void {
	const number = exec.scenario.iterationInTest + 1
	const contactAnswer = operationData(session, seedContact, number) as { createContact: { id: string } } | null
	if (contactAnswer === null) {
		return
	}
	const dueOn = dateAfterDays(number % seedDays)
	sendOperation(session, seedTask, { number, dueOn, contactId: contactAnswer.createContact.id })
}
