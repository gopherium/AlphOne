// SPDX-License-Identifier: AGPL-3.0-or-later

import { Badge, __, _n, _x, formatNumber, sprintf } from '@alphone/frontend-sdk'
import { listDate } from '@alphone/frontend-sdk/dataviews'
import type { Field } from '@alphone/frontend-sdk/dataviews'
import { Link } from '@tanstack/react-router'

import type { ImportsQuery } from './gql/graphql'

/** ImportSummary is one import as the imports list shows it. */
export type ImportSummary = ImportsQuery['imports'][number]

/** ImportState is a state an import stands in, as the server stores it. */
type ImportState = 'ready' | 'committing' | 'committed'

/** BadgeIntent is the badge intent a state is drawn with. */
type BadgeIntent = 'informational' | 'low' | 'stable' | 'none'

/** states lists every state an import stands in, in the order the filter offers them. */
const states: readonly ImportState[] = ['ready', 'committing', 'committed']

/** stateIntents names the badge intent each known state is drawn with. */
const stateIntents: Record<string, BadgeIntent> = {
	ready: 'informational',
	committing: 'low',
	committed: 'stable',
}

/**
 * Returns the label each state reads as, read fresh so the loaded catalogue answers.
 * @returns The labels, keyed by the state the server stores.
 */
function stateLabels(): Record<string, string> {
	return {
		ready: _x('Ready', 'import state', 'alphone-importer'),
		committing: _x('Importing', 'import state', 'alphone-importer'),
		committed: _x('Imported', 'import state', 'alphone-importer'),
	}
}

/**
 * Builds the field of one count an import keeps, a whole number set on the right.
 * @param id - The field the count is read from.
 * @param label - The column heading.
 * @returns The field.
 */
function countField(
	id: 'rowCount' | 'importedCount' | 'skippedCount' | 'failedCount',
	label: string,
): Field<ImportSummary> {
	return {
		id,
		label,
		type: 'integer',
		render: ({ item }) => formatNumber(item[id]),
		filterBy: false,
	}
}

/**
 * Returns the counts line an import reads as: how its rows went once committed, or how many rows it holds before that.
 * @param item - The import the line describes.
 * @returns The counts line.
 */
function countsLine(item: ImportSummary): string {
	if (item.state !== 'committed') {
		return sprintf(_n('%s row', '%s rows', item.rowCount, 'alphone-importer'), formatNumber(item.rowCount))
	}
	const imported = sprintf(
		_n(
			'%(imported)s of %(rows)s imported',
			'%(imported)s of %(rows)s imported',
			item.importedCount,
			'alphone-importer',
		),
		{ imported: formatNumber(item.importedCount), rows: formatNumber(item.rowCount) },
	)
	const skipped = sprintf(
		_n('%s skipped', '%s skipped', item.skippedCount, 'alphone-importer'),
		formatNumber(item.skippedCount),
	)
	const failed = sprintf(
		_n('%s failed', '%s failed', item.failedCount, 'alphone-importer'),
		formatNumber(item.failedCount),
	)
	return sprintf(__('%(imported)s, %(skipped)s, %(failed)s', 'alphone-importer'), { imported, skipped, failed })
}

/**
 * Builds the fields the imports list shows.
 * @returns The fields.
 */
export function importFields(): Field<ImportSummary>[] {
	const labels = stateLabels()
	return [
		{
			id: 'filename',
			label: __('File', 'alphone-importer'),
			type: 'text',
			enableGlobalSearch: true,
			enableHiding: false,
			filterBy: false,
			render: ({ item }) => (
				<Link to="/import/$importId" params={{ importId: item.id }} data-item-id={item.id}>
					{item.filename}
				</Link>
			),
		},
		{
			id: 'state',
			label: __('State', 'alphone-importer'),
			type: 'text',
			elements: states.map((state) => ({ value: state, label: labels[state] })),
			filterBy: { operators: ['isAny'] },
			render: ({ item }) => (
				<Badge intent={stateIntents[item.state] ?? 'none'}>{labels[item.state] ?? item.state}</Badge>
			),
		},
		{
			id: 'counts',
			label: __('Counts', 'alphone-importer'),
			type: 'text',
			filterBy: false,
			render: ({ item }) => countsLine(item),
		},
		countField('rowCount', __('Rows', 'alphone-importer')),
		countField('importedCount', _x('Imported', 'import count', 'alphone-importer')),
		countField('skippedCount', _x('Skipped', 'import count', 'alphone-importer')),
		countField('failedCount', _x('Failed', 'import count', 'alphone-importer')),
		{
			id: 'started',
			label: __('Started', 'alphone-importer'),
			getValue: ({ item }) => new Date(item.createdAt).getTime(),
			render: ({ item }) => listDate(item.createdAt),
			filterBy: false,
		},
	]
}
