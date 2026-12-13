// SPDX-License-Identifier: AGPL-3.0-or-later

import { __, dialogWrite, useGraph, useGraphMutation, useToaster } from '@alphone/frontend-sdk'
import type { DialogAnswer, GraphFailure } from '@alphone/frontend-sdk'
import { useState } from 'react'

import type { EntryText } from './cellText'
import { neighbour, typedEntry } from './entries'
import type { RepeaterRow, StoredEntry } from './entries'
import { entryFailure, entryMessage, outcomeOf, refetchAfter } from './entryOutcome'
import { focusedConfirm, moveFocusIfStillAtStart } from './focus'
import { deleteContactFieldEntryMutation, updateContactFieldEntryMutation } from './operations'

/** RowFocus names the row whose first button focus moves to. */
export interface RowFocus {
	id: string
}

/** RowMode is how one row shows. */
type RowMode = 'show' | 'edit'

/** RowState is how one row shows and what it answers to. */
export interface RowState {
	mode: RowMode
	isWriting: boolean
	isLocked: boolean
	focus: RowFocus | undefined
}

/** EntryHandlers are the actions the buttons of a row run. */
export interface EntryHandlers {
	edit: (id: string) => void
	cancel: (id: string) => void
	save: (id: string, sentDraft: EntryText, currentDraft: () => EntryText) => Promise<void>
	remove: (id: string) => void
}

/** Removal is the confirm asking before one entry is removed: its write and its close. */
export interface Removal {
	confirm: (signal: AbortSignal) => Promise<DialogAnswer | undefined>
	close: () => void
}

/** MissingRepeaterHandler reports a repeater the catalogue no longer holds, and where focus was when the call began. */
export type MissingRepeaterHandler = (message: string, focusedElement: Element | null) => void

/** SettleSteps are what a settled call says it failed with and does once it succeeds. */
interface SettleSteps {
	failureSummary: string
	done: () => void
}

/**
 * Reports whether two entry texts hold the same text in every cell.
 * @param editorDraft - The text the editor holds.
 * @param sentDraft - The text a save sent.
 * @returns Whether every cell of both texts reads the same.
 */
function isSameEntryText(editorDraft: EntryText, sentDraft: EntryText): boolean {
	return Object.keys({ ...editorDraft, ...sentDraft }).every((key) => editorDraft[key] === sentDraft[key])
}

/**
 * Holds how many entries a repeater draws, which a row open or taking the focus raises and Load more raises by a page.
 * @param entries - Every entry.
 * @param firstPageSize - How many entries the first page draws.
 * @param keptEntryIds - The ids of the rows that stay drawn: the one open and the one taking the focus.
 * @returns The entries drawn and the way to open one more page.
 */
function useDrawnEntries(
	entries: readonly StoredEntry[],
	firstPageSize: number,
	keptEntryIds: readonly (string | undefined)[],
) {
	const [drawnCount, setDrawnCount] = useState(0)
	const lastKeptPosition = Math.max(...keptEntryIds.map((id) => entries.findIndex((entry) => entry.id === id) + 1))
	if (lastKeptPosition > drawnCount) {
		setDrawnCount(lastKeptPosition)
	}
	return {
		drawnEntries: entries.slice(0, Math.max(firstPageSize, drawnCount, lastKeptPosition)),
		loadMore: () => setDrawnCount((previousDrawnCount) => Math.max(previousDrawnCount, firstPageSize) + firstPageSize),
	}
}

/**
 * Holds the state the rows of one repeater share, and the actions that change it.
 * @param props - The contact, the repeater, every entry, the size of a first page and the report of a missing repeater.
 * @returns The add focus count, the focus move after an add, row handlers and states, the rows, Load more, the removal.
 */
export function useEntryActions({
	contactId,
	field,
	entries,
	firstPageSize,
	onMissingRepeater,
}: {
	contactId: string
	field: RepeaterRow
	entries: readonly StoredEntry[]
	firstPageSize: number
	onMissingRepeater: MissingRepeaterHandler
}) {
	const [editedEntryId, setEditedEntryId] = useState('')
	const [removalEntryId, setRemovalEntryId] = useState('')
	const [activeWriteEntryId, setActiveWriteEntryId] = useState('')
	const [settlingEntryIds, setSettlingEntryIds] = useState<readonly string[]>([])
	const [rowFocus, setRowFocus] = useState<RowFocus | null>(null)
	const [addFormFocusCount, setAddFormFocusCount] = useState(0)
	const { drawnEntries, loadMore } = useDrawnEntries(entries, firstPageSize, [
		editedEntryId,
		removalEntryId,
		rowFocus?.id,
	])
	const [, runUpdateEntry] = useGraphMutation(updateContactFieldEntryMutation)
	const graph = useGraph()
	const toaster = useToaster()

	const focusAddForm = () => setAddFormFocusCount((count) => count + 1)

	const focusAddFormAfterAdd = (focusedElement: Element | null) => {
		moveFocusIfStillAtStart(focusedElement, focusAddForm)
	}

	const leave = (id: string, focusedElement: Element | null) => {
		const neighbourId = neighbour(drawnEntries, id, settlingEntryIds)
		setEditedEntryId('')
		setSettlingEntryIds((settlingIds) => [...settlingIds, id])
		moveFocusIfStillAtStart(focusedElement, () =>
			neighbourId === '' ? focusAddForm() : setRowFocus({ id: neighbourId }),
		)
	}

	const settle = (
		id: string,
		focusedElement: Element | null,
		error: GraphFailure | undefined,
		steps: SettleSteps,
	): string | undefined => {
		refetchAfter(graph, error)
		const outcome = outcomeOf(error)
		if (outcome === 'done') {
			steps.done()
			return undefined
		}
		if (outcome === 'field-gone') {
			onMissingRepeater(entryMessage(error as GraphFailure, steps.failureSummary), focusedElement)
			return undefined
		}
		const entryFailureMessage = entryFailure(steps.failureSummary, error as GraphFailure)
		if (outcome === 'entry-gone') {
			toaster.show(entryFailureMessage)
			leave(id, focusedElement)
			return undefined
		}
		return entryFailureMessage
	}

	const entryHandlers: EntryHandlers = {
		edit: (id) => {
			setEditedEntryId(id)
		},
		cancel: (id) => {
			setEditedEntryId('')
			setRowFocus({ id })
		},
		save: async (id, sentDraft, currentDraft) => {
			const focusedElement = document.activeElement
			setActiveWriteEntryId(id)
			const updateEntryResult = await runUpdateEntry({
				contactId,
				field: field.name,
				entryId: id,
				entry: typedEntry(field.subFields, sentDraft),
			})
			setActiveWriteEntryId('')
			const entryFailureMessage = settle(id, focusedElement, updateEntryResult.error, {
				failureSummary: __('Could not save the entry.', 'alphone-fields'),
				done: () => {
					toaster.show(__('Entry saved.', 'alphone-fields'))
					if (isSameEntryText(currentDraft(), sentDraft)) {
						setEditedEntryId('')
						moveFocusIfStillAtStart(focusedElement, () => setRowFocus({ id }))
					}
				},
			})
			if (entryFailureMessage !== undefined) {
				toaster.show(entryFailureMessage)
			}
		},
		remove: (id) => {
			setEditedEntryId('')
			setRemovalEntryId(id)
		},
	}

	const removal: Removal = {
		confirm: async (signal) => {
			const id = removalEntryId
			const focusedElement = focusedConfirm()
			setActiveWriteEntryId(id)
			const variables = { contactId, field: field.name, entryId: id }
			const deleteEntryRequest = dialogWrite(graph.client, deleteContactFieldEntryMutation, variables, signal)
			const deleteEntryResult = await deleteEntryRequest.finally(() => setActiveWriteEntryId(''))
			const entryFailureMessage = settle(id, focusedElement, deleteEntryResult.error, {
				failureSummary: __('Could not remove the entry.', 'alphone-fields'),
				done: () => {
					toaster.show(__('Entry removed.', 'alphone-fields'))
					leave(id, focusedElement)
				},
			})
			return entryFailureMessage === undefined ? undefined : { error: entryFailureMessage }
		},
		close: () => setRemovalEntryId(''),
	}

	const rowStateOf = (id: string): RowState => ({
		mode: editedEntryId === id ? 'edit' : 'show',
		isWriting: activeWriteEntryId === id,
		isLocked: activeWriteEntryId !== '' || settlingEntryIds.includes(id),
		focus: rowFocus?.id === id ? rowFocus : undefined,
	})

	return {
		addFormFocusCount,
		focusAddFormAfterAdd,
		entryHandlers,
		rowStateOf,
		drawnEntries,
		loadMore,
		removal: removalEntryId === '' ? undefined : removal,
	}
}
