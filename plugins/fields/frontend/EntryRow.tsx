// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	Button,
	IconButton,
	LogItem,
	LogTime,
	Stack,
	Text,
	__,
	pencil,
	sprintf,
	trash,
} from '@alphone/frontend-sdk'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'

import { entryText } from './cellText'
import type { EntryText, SubFieldRow } from './cellText'
import { EntryCells } from './cells'
import { entryName, entryParts, isBlank } from './entries'
import type { StoredEntry } from './entries'
import { focusFirstControl } from './focus'
import type { EntryHandlers, RowState } from './useEntryActions'

/**
 * Renders one entry as a log item: its day, its text and a line per other cell, with its actions, or its editor.
 * @param props - The entry, the sub fields it holds, how the row shows and the actions its buttons run.
 * @returns The log item.
 */
export function EntryRow({
	entry,
	subFields,
	rowState,
	entryHandlers,
}: {
	entry: StoredEntry
	subFields: SubFieldRow[]
	rowState: RowState
	entryHandlers: EntryHandlers
}) {
	const parts = entryParts(subFields, entry.cells)
	const name = entryName(parts)
	const editRef = useRef<HTMLButtonElement>(null)

	useEffect(() => {
		if (rowState.focus) {
			;(editRef.current as HTMLButtonElement).focus()
		}
	}, [rowState.focus])

	if (rowState.mode === 'edit') {
		return (
			<LogItem aria-label={name}>
				<EntryEditor
					subFields={subFields}
					cells={entry.cells}
					name={name}
					isSaving={rowState.isWriting}
					isLocked={rowState.isLocked}
					onSave={(sentDraft, currentDraft) => void entryHandlers.save(entry.id, sentDraft, currentDraft)}
					onCancel={() => entryHandlers.cancel(entry.id)}
				/>
			</LogItem>
		)
	}
	return (
		<LogItem
			aria-label={name}
			label={parts.day ? <LogTime dateTime={parts.day.at}>{parts.day.text}</LogTime> : undefined}
			actions={
				<RowActions
					name={name}
					isLocked={rowState.isLocked}
					editRef={editRef}
					onEdit={() => entryHandlers.edit(entry.id)}
					onRemove={() => entryHandlers.remove(entry.id)}
				/>
			}
			body={parts.body}
		>
			{parts.lines.map((line) => (
				<Text key={line.key} variant="body-sm" render={<p />}>
					{line.text}
				</Text>
			))}
		</LogItem>
	)
}

/**
 * Renders a row's Edit entry and Remove entry buttons, each named after the entry.
 * @param props - The entry's name, whether the row is locked, the Edit entry ref and the two actions.
 * @returns The buttons.
 */
function RowActions({
	name,
	isLocked,
	editRef,
	onEdit,
	onRemove,
}: {
	name: string
	isLocked: boolean
	editRef: RefObject<HTMLButtonElement | null>
	onEdit: () => void
	onRemove: () => void
}) {
	return (
		<>
			<IconButton
				ref={editRef}
				icon={pencil}
				variant="minimal"
				tone="neutral"
				size="compact"
				disabled={isLocked}
				label={sprintf(__('Edit entry: %(name)s', 'alphone-fields'), { name })}
				onClick={onEdit}
			/>
			<IconButton
				icon={trash}
				variant="minimal"
				tone="neutral"
				size="compact"
				disabled={isLocked}
				label={sprintf(__('Remove entry: %(name)s', 'alphone-fields'), { name })}
				onClick={onRemove}
			/>
		</>
	)
}

/**
 * Renders the form editing one entry in place, its cells drafted from the stored entry.
 * @param props - The sub fields, the stored cells, the entry's name, the row's state and the two actions.
 * @returns The editor form.
 */
function EntryEditor({
	subFields,
	cells,
	name,
	isSaving,
	isLocked,
	onSave,
	onCancel,
}: {
	subFields: SubFieldRow[]
	cells: Record<string, unknown>
	name: string
	isSaving: boolean
	isLocked: boolean
	onSave: (sentDraft: EntryText, currentDraft: () => EntryText) => void
	onCancel: () => void
}) {
	const [draft, setDraft] = useState(() => entryText(subFields, cells))
	const draftRef = useRef(draft)
	const formRef = useRef<HTMLFormElement>(null)

	useEffect(() => {
		focusFirstControl(formRef.current as HTMLFormElement)
	}, [])

	useLayoutEffect(() => {
		draftRef.current = draft
	})

	return (
		<form
			ref={formRef}
			className="godmin-form"
			aria-label={sprintf(__('Edit entry: %(name)s', 'alphone-fields'), { name })}
			onSubmit={(event) => {
				event.preventDefault()
				onSave(draft, () => draftRef.current)
			}}
		>
			<EntryCells
				subFields={subFields}
				draft={draft}
				onChange={(key, text) => setDraft((previousDraft) => ({ ...previousDraft, [key]: text }))}
			/>
			<Stack direction="row" gap="sm" align="center">
				<Button type="submit" size="compact" disabled={isLocked || isBlank(draft)} loading={isSaving}>
					{__('Save entry', 'alphone-fields')}
				</Button>
				<Button variant="minimal" tone="neutral" size="compact" disabled={isLocked} onClick={onCancel}>
					{__('Cancel', 'alphone-fields')}
				</Button>
			</Stack>
		</form>
	)
}
