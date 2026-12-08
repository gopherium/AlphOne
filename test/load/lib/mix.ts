// SPDX-License-Identifier: AGPL-3.0-or-later

/** MixEntry is one entry of a request mix and how many shares of the draws it takes. */
export interface MixEntry<Item> {
	item: Item
	weight: number
}

/**
 * Returns the item of the entry a draw lands on, each entry holding as many shares of the draws as its weight.
 * @param entries - The entries of the mix, each with a positive whole weight.
 * @param draw - A number from 0 up to but not including 1, such as one from Math.random.
 * @returns The item of the entry the draw lands on.
 */
export function itemAtDraw<Item>(entries: MixEntry<Item>[], draw: number): Item {
	if (entries.length === 0) {
		throw new Error('the mix needs at least one entry')
	}
	if (!(draw >= 0 && draw < 1)) {
		throw new Error(`the draw must be from 0 up to 1, got ${draw}`)
	}
	const total = entries.reduce((sum, entry) => sum + entryWeight(entry), 0)
	let remaining = draw * total
	for (const entry of entries) {
		remaining -= entry.weight
		if (remaining < 0) {
			return entry.item
		}
	}
	return entries[entries.length - 1].item
}

/**
 * Returns the weight of an entry, rejecting one that is not a positive whole number.
 * @param entry - The mix entry.
 * @returns The entry's weight.
 */
function entryWeight<Item>(entry: MixEntry<Item>): number {
	if (!Number.isInteger(entry.weight) || entry.weight < 1) {
		throw new Error(`the weight of ${String(entry.item)} must be a whole number from 1, got ${entry.weight}`)
	}
	return entry.weight
}
