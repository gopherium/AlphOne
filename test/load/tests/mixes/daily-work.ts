// SPDX-License-Identifier: AGPL-3.0-or-later

import { sendOperation, sessionFrom } from '../../lib/graph.ts'
import type { Operation } from '../../lib/graph.ts'
import { itemAtDraw } from '../../lib/mix.ts'
import type { MixEntry } from '../../lib/mix.ts'
import { contact, contactPage, createContact, createTask, tasksToday } from '../../lib/operations.ts'
import type { SeedSample } from '../../lib/operations.ts'
import { loadOptions } from '../../lib/profiles.ts'
import { seedSample } from '../../lib/sample.ts'

/** options run the load shape the LOAD_ settings name. */
export const options = loadOptions(__ENV)

/** session is where the test sends its operations. */
const session = sessionFrom(__ENV)

/** dailyWork is a day of work: searching and reading contacts, reading today's tasks, one write in ten. */
const dailyWork: MixEntry<Operation<SeedSample>>[] = [
	{ item: contactPage, weight: 8 },
	{ item: contact, weight: 5 },
	{ item: tasksToday, weight: 5 },
	{ item: createContact, weight: 1 },
	{ item: createTask, weight: 1 },
]

/**
 * Returns the sample of seeded contacts every user reads and searches.
 * @returns The sample.
 */
export function setup(): SeedSample {
	return seedSample(session, __ENV)
}

/**
 * Sends one operation of the day of work.
 * @param sample - The seeded contacts the setup read.
 */
export default function (sample: SeedSample): void {
	sendOperation(session, itemAtDraw(dailyWork, Math.random()), sample)
}
