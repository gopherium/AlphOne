// SPDX-License-Identifier: AGPL-3.0-or-later

/** Page is one page of a list and how many items the whole list holds. */
export interface Page<Item> {
	items: Item[]
	total: number
}

/**
 * Returns up to size items of a list, read page after page until the size is reached or the list ends.
 * @param size - The most items to return.
 * @param pageAt - Reads the page that starts at an offset, at the page size the server chooses.
 * @returns The items read, in the order of the list.
 */
export function itemsFromPages<Item>(size: number, pageAt: (offset: number) => Page<Item>): Item[] {
	const items: Item[] = []
	while (items.length < size) {
		const page = pageAt(items.length)
		items.push(...page.items)
		if (page.items.length === 0 || items.length >= page.total) {
			break
		}
	}
	return items.slice(0, size)
}
