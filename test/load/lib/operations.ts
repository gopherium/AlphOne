// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Operation } from './graph.ts'

/** seededContactPrefix starts the name of every contact the seed creates. */
export const seededContactPrefix = 'Load Contact'

/** SeededContact is one seeded contact a test reads or searches for. */
export interface SeededContact {
	id: string
	name: string
}

/** SeedSample is what a test's setup reads from the seeded database and hands every user. */
export interface SeedSample {
	contacts: SeededContact[]
}

/** TaskSeed is the task the seed stores for one seeded contact. */
export interface TaskSeed {
	number: number
	dueOn: string
	contactId: string
}

/** seededContacts reads the page of seeded contacts that starts at an offset, sorted by name. */
export const seededContacts: Operation<number> = {
	name: 'seededContacts',
	document: 'query LoadSeededContacts($q: String, $offset: Int) '
		+ '{ contactPage(q: $q, offset: $offset) { total items { id name } } }',
	variables: (offset) => ({ q: seededContactPrefix, offset }),
}

/** contactPage searches the contact page for the first letters of a seeded contact's name. */
export const contactPage: Operation<SeedSample> = {
	name: 'contactPage',
	document: 'query LoadContactPage($q: String) { contactPage(q: $q, limit: 25) { total items { id name } } }',
	variables: (sample) => ({ q: randomItem(sample.contacts).name.slice(0, -1) }),
}

/** contact reads one seeded contact with its identities and tasks. */
export const contact: Operation<SeedSample> = {
	name: 'contact',
	document: 'query LoadContact($id: UUID!) { contact(id: $id) '
		+ '{ id name identities { channel identifier } tasks(first: 10) { edges { node { id title dueOn } } } } }',
	variables: (sample) => ({ id: randomItem(sample.contacts).id }),
}

/** tasksToday reads the tasks due today. */
export const tasksToday: Operation<SeedSample> = {
	name: 'tasksToday',
	document: 'query LoadTasksToday($date: Date) { tasks(date: $date, first: 50) '
		+ '{ edges { node { id title status dueOn } } } }',
	variables: () => ({ date: dateAfterDays(0) }),
}

/** createContact stores one contact. */
export const createContact: Operation<SeedSample> = {
	name: 'createContact',
	document: 'mutation LoadCreateContact($name: String!) { createContact(name: $name) { id } }',
	variables: () => ({ name: `Load Added Contact ${__VU}-${__ITER}` }),
}

/** createTask stores one task due today for a seeded contact. */
export const createTask: Operation<SeedSample> = {
	name: 'createTask',
	document: 'mutation LoadCreateTask($input: CreateTaskInput!) { createTask(input: $input) { task { id } } }',
	variables: (sample) => ({
		input: {
			title: `Load added task ${__VU}-${__ITER}`,
			dueOn: dateAfterDays(0),
			contactId: randomItem(sample.contacts).id,
		},
	}),
}

/** seedContact stores the seeded contact of one number. */
export const seedContact: Operation<number> = {
	name: 'seedContact',
	document: 'mutation LoadSeedContact($name: String!) { createContact(name: $name) { id } }',
	variables: (number) => ({ name: `${seededContactPrefix} ${String(number).padStart(5, '0')}` }),
}

/** seedTask stores the task of one seeded contact. */
export const seedTask: Operation<TaskSeed> = {
	name: 'seedTask',
	document: 'mutation LoadSeedTask($input: CreateTaskInput!) { createTask(input: $input) { task { id } } }',
	variables: (seed) => ({
		input: { title: `Load task ${seed.number}`, dueOn: seed.dueOn, contactId: seed.contactId },
	}),
}

/**
 * Returns the date a number of days after today, in UTC, as the graph's Date scalar writes it.
 * @param days - The number of days after today.
 * @returns The date as YYYY-MM-DD.
 */
export function dateAfterDays(days: number): string {
	const date = new Date()
	date.setUTCDate(date.getUTCDate() + days)
	return date.toISOString().slice(0, 10)
}

/**
 * Returns one item of a list, each item as likely as the others.
 * @param items - The list, not empty.
 * @returns One item of the list.
 */
function randomItem<Item>(items: Item[]): Item {
	if (items.length === 0) {
		throw new Error('the seed sample holds no contacts')
	}
	return items[Math.floor(Math.random() * items.length)]
}
