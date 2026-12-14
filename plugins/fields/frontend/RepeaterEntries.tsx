// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	Button,
	Card,
	ConfirmDialog,
	LoadMore,
	LogList,
	SectionTitle,
	Stack,
	Text,
	__,
	sprintf,
	useAdminSettings,
	useGraph,
	useGraphMutation,
	useToaster,
} from '@alphone/frontend-sdk'
import type { AdminSettingsRead, GraphFailure } from '@alphone/frontend-sdk'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { EntryCells } from './cells'
import { draftCells, entriesOf, holdsInput, localDay, typedEntry } from './entries'
import type { RepeaterRow } from './entries'
import { entryFailure, entryMessage, outcomeOf, refetchAfter } from './entryOutcome'
import { EntryRow } from './EntryRow'
import { focusFirstControl } from './focus'
import { addContactFieldEntryMutation } from './operations'
import { useEntryActions } from './useEntryActions'
import type { MissingRepeaterHandler, Removal } from './useEntryActions'

/**
 * Returns how many entries a first page draws: none until the page size arrives, every one when it cannot be read.
 * @param settingsRead - The read of the admin settings.
 * @param entryCount - The entries the repeater holds.
 * @returns The count to draw.
 */
function firstPageSizeOf({ settings, failed }: AdminSettingsRead, entryCount: number) {
	if (settings === undefined) {
		return failed ? entryCount : 0
	}
	return settings.listPageSize
}

/**
 * Renders one repeater of a contact as a card: its heading in the header, one add form and a page of its entries.
 * @param props - The contact, the repeater, its stored value and the report of a missing repeater.
 * @returns The repeater card.
 */
export function RepeaterEntries({
	contactId,
	field,
	storedValue,
	onMissingRepeater,
}: {
	contactId: string
	field: RepeaterRow
	storedValue: unknown
	onMissingRepeater: MissingRepeaterHandler
}) {
	const headingId = useId()
	const entries = useMemo(() => entriesOf(storedValue), [storedValue])
	const firstPageSize = firstPageSizeOf(useAdminSettings(), entries.length)
	const actions = useEntryActions({ contactId, field, entries, firstPageSize, onMissingRepeater })
	const drawnEntries = actions.drawnEntries
	const loadMoreQuery = {
		hasNextPage: drawnEntries.length > 0 && drawnEntries.length < entries.length,
		isFetchingNextPage: false,
		fetchNextPage: async () => actions.loadMore(),
	}

	return (
		<Card.Root role="group" aria-labelledby={headingId}>
			<Card.Header>
				<SectionTitle level={3} id={headingId}>
					{field.label}
				</SectionTitle>
			</Card.Header>
			<Card.Content>
				<Stack direction="column" gap="sm">
					<AddEntryForm
						contactId={contactId}
						field={field}
						focusCount={actions.addFormFocusCount}
						onAddDone={actions.focusAddFormAfterAdd}
						onMissingRepeater={onMissingRepeater}
					/>
					{entries.length === 0 && <Text role="status">{__('No entries yet.', 'alphone-fields')}</Text>}
					{drawnEntries.length > 0 && (
						<LogList aria-labelledby={headingId}>
							{drawnEntries.map((entry) => (
								<EntryRow
									key={entry.id}
									entry={entry}
									subFields={field.subFields}
									rowState={actions.rowStateOf(entry.id)}
									entryHandlers={actions.entryHandlers}
								/>
							))}
						</LogList>
					)}
					<LoadMore query={loadMoreQuery}>{__('Load more entries', 'alphone-fields')}</LoadMore>
				</Stack>
				{actions.removal ? <RemoveEntryDialog removal={actions.removal} /> : null}
			</Card.Content>
		</Card.Root>
	)
}

/**
 * Renders the red confirm that asks before an entry is removed.
 * @param props - The removal it asks about.
 * @returns The confirm.
 */
function RemoveEntryDialog({ removal }: { removal: Removal }) {
	return (
		<ConfirmDialog
			intent="irreversible"
			title={__('Remove this entry?', 'alphone-fields')}
			description={__('This action cannot be undone.', 'alphone-fields')}
			confirmLabel={__('Remove', 'alphone-fields')}
			cancelLabel={__('Cancel', 'alphone-fields')}
			onConfirm={removal.confirm}
			onClose={removal.close}
		/>
	)
}

/**
 * Renders the form adding one entry, its dates starting on today.
 * @param props - The contact, the repeater, the count of focus requests and what runs on an add or a missing repeater.
 * @returns The add form.
 */
function AddEntryForm({
	contactId,
	field,
	focusCount,
	onAddDone,
	onMissingRepeater,
}: {
	contactId: string
	field: RepeaterRow
	focusCount: number
	onAddDone: (focusedElement: Element | null) => void
	onMissingRepeater: MissingRepeaterHandler
}) {
	const [editedCells, setEditedCells] = useState<ReadonlyMap<string, string>>(() => new Map())
	const editedCellsRef = useRef(editedCells)
	const [{ fetching: isAddingEntry }, runAddEntry] = useGraphMutation(addContactFieldEntryMutation)
	const graph = useGraph()
	const toaster = useToaster()
	const formRef = useRef<HTMLFormElement>(null)
	const entryDraft = draftCells(field.subFields, editedCells, localDay(new Date()))
	const addEntryLabel = sprintf(__('Add an entry to %(label)s', 'alphone-fields'), { label: field.label })
	const addFailureSummary = __('Could not add the entry.', 'alphone-fields')

	useEffect(() => {
		if (focusCount > 0) {
			focusFirstControl(formRef.current as HTMLFormElement)
		}
	}, [focusCount])

	useLayoutEffect(() => {
		editedCellsRef.current = editedCells
	})

	const addEntry = async () => {
		const focusedElement = document.activeElement
		const sentCells = editedCells
		const addEntryResult = await runAddEntry({
			contactId,
			field: field.name,
			entry: typedEntry(field.subFields, entryDraft),
		})
		refetchAfter(graph, addEntryResult.error)
		const outcome = outcomeOf(addEntryResult.error)
		if (outcome === 'done') {
			setEditedCells((cells) => cellsEditedSince(cells, sentCells))
			toaster.show(__('Entry added.', 'alphone-fields'))
			if (cellsEditedSince(editedCellsRef.current, sentCells).size === 0) {
				onAddDone(focusedElement)
			}
		} else if (outcome === 'field-gone') {
			onMissingRepeater(entryMessage(addEntryResult.error as GraphFailure, addFailureSummary), focusedElement)
		} else {
			toaster.show(entryFailure(addFailureSummary, addEntryResult.error as GraphFailure))
		}
	}

	return (
		<form
			ref={formRef}
			className="godmin-form"
			aria-label={addEntryLabel}
			onSubmit={(event) => {
				event.preventDefault()
				void addEntry()
			}}
		>
			<EntryCells
				subFields={field.subFields}
				draft={entryDraft}
				onChange={(name, text) => setEditedCells((cells) => new Map(cells).set(name, text))}
			/>
			<Button
				type="submit"
				disabled={!holdsInput(field.subFields, editedCells) || isAddingEntry}
				loading={isAddingEntry}
			>
				{addEntryLabel}
			</Button>
		</form>
	)
}

/**
 * Returns the cells whose text changed since a send.
 * @param editedCells - The cells the reader changed, as they are when the send is answered.
 * @param sentCells - The cells the reader changed, as they were when the send left.
 * @returns The cells whose text differs from what was sent.
 */
function cellsEditedSince(
	editedCells: ReadonlyMap<string, string>,
	sentCells: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
	return new Map([...editedCells].filter(([name, text]) => sentCells.get(name) !== text))
}
