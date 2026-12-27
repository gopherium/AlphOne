// SPDX-License-Identifier: AGPL-3.0-or-later

import * as godmin from '@gopherium/godmin'
import * as godminRouter from '@gopherium/godmin/router'
import { expect, test } from 'vitest'

import {
	ConfirmDialog,
	DrilldownItem,
	FormDialog,
	ListEmpty,
	ListNoResults,
	markLatest,
	MenuCount,
	NavigationItem,
	NavigationList,
	NavigationScreen,
	RenameDialog,
	SMALL_VIEWPORT,
	UnsavedChangesDialog,
	listSearch,
	openOnTap,
	useBulkRun,
	useDialogRun,
	useListRun,
	useListView,
	useMediaQuery,
	useRowOrder,
	useToaster,
	useUnsavedText,
	viewNarrows,
} from '../index'
import type {
	BulkRun,
	BulkWords,
	ConfirmDialogProps,
	DialogAnswer,
	DialogRun,
	FormDialogProps,
	ListDefaults,
	ListRun,
	ListRunState,
	ListSearch,
	ListView,
	RenameDialogProps,
	RowOrder,
	RowOrderOptions,
	RunSettled,
	ToasterHandle,
	UnsavedChangesDialogProps,
	UnsavedText,
} from '../index'

/** The words a plugin's bulk run reports its outcome in, typed through the SDK. */
const WORDS: BulkWords<{ id: string }> = {
	done: (count) => `Done: ${count}.`,
	failed: (failures, asked) => `Failed: ${failures.length} of ${asked}.`,
}

/**
 * Expects the SDK to hand out godmin's own functions, each one present.
 * @param handed - The functions the SDK hands out.
 * @param shipped - The functions godmin ships under the same names.
 */
function expectGodminOwn(handed: unknown[], shipped: unknown[]) {
	expect(handed).toEqual(shipped)
	expect(handed.map((piece) => typeof piece)).toEqual(handed.map(() => 'function'))
}

test('hands plugins the list kit the admin runs, the very functions godmin ships', () => {
	expectGodminOwn(
		[useBulkRun, useDialogRun, useListRun],
		[godmin.useBulkRun, godmin.useDialogRun, godmin.useListRun],
	)
})

test('hands plugins the empty states and the narrowing check, the very ones godmin ships', () => {
	expectGodminOwn([ListEmpty, ListNoResults, viewNarrows], [godmin.ListEmpty, godmin.ListNoResults, godmin.viewNarrows])
})

test('hands plugins the list view helpers the admin keeps its lists in, the very ones godmin ships', () => {
	expectGodminOwn(
		[listSearch, openOnTap, useListView],
		[godminRouter.listSearch, godminRouter.openOnTap, godminRouter.useListView],
	)
})

test('hands plugins the small screen query and the hook that reads it, the very ones godmin ships', () => {
	expectGodminOwn([useMediaQuery], [godmin.useMediaQuery])
	expect(SMALL_VIEWPORT).toBe(godmin.SMALL_VIEWPORT)
})

test('hands plugins the list view types godmin writes them in, the view a DataViews view', () => {
	const opening: ListDefaults = {
		fields: ['status'],
		sort: { field: 'created', direction: 'desc' },
		layouts: { wide: 'table', phone: 'list' },
		layoutSettings: { table: { fields: ['status'] } },
	}
	const kept: ListSearch = { filters: [{ field: 'status', operator: 'isAny', value: ['open'] }] }
	const shown: Pick<ListView, 'phone' | 'view'> = { phone: false, view: { type: 'table', fields: [] } }

	expect([opening.titleField, kept.filters?.[0].field, shown.phone, shown.view.type]).toEqual([
		undefined,
		'status',
		false,
		'table',
	])
})

test('hands plugins the sidebar menu parts the admin draws, the very ones godmin ships', () => {
	expectGodminOwn(
		[NavigationScreen, MenuCount, NavigationList, NavigationItem, DrilldownItem],
		[
			godmin.NavigationScreen,
			godmin.MenuCount,
			godminRouter.NavigationList,
			godminRouter.NavigationItem,
			godminRouter.DrilldownItem,
		],
	)
})

test('hands plugins the question the admin asks before leaving unsaved work, the very one godmin ships', () => {
	expectGodminOwn([UnsavedChangesDialog], [godminRouter.UnsavedChangesDialog])
})

test('hands plugins the dialogs the admin asks in, the very ones godmin ships', () => {
	expectGodminOwn(
		[ConfirmDialog, FormDialog, RenameDialog],
		[godmin.ConfirmDialog, godmin.FormDialog, godmin.RenameDialog],
	)
})

test('hands plugins the toaster the admin reports a failed write in, the very one godmin ships', () => {
	const handle: Pick<ToasterHandle, 'show'> | undefined = undefined

	expectGodminOwn([useToaster], [godmin.useToaster])
	expect(handle).toBeUndefined()
})

test('hands plugins the store that keeps what a failed write left unsaved, the very one godmin ships', () => {
	const unsaved: UnsavedText = new Map([['contact', 'Maria Perez']])

	expectGodminOwn([useUnsavedText, markLatest], [godmin.useUnsavedText, godmin.markLatest])
	expect(unsaved.get('contact')).toBe('Maria Perez')
})

test('hands plugins the hook that saves the order of a list, the very one godmin ships', () => {
	const rowOrderOptions: Pick<RowOrderOptions<{ id: string }>, 'successMessage'> = {
		successMessage: 'The fields order has been saved.',
	}
	const rowOrder: Pick<RowOrder<{ id: string }>, 'rows'> = { rows: [{ id: 'birthDate' }] }

	expectGodminOwn([useRowOrder], [godmin.useRowOrder])
	expect([rowOrderOptions.successMessage, rowOrder.rows[0].id]).toEqual([
		'The fields order has been saved.',
		'birthDate',
	])
})

test('hands plugins the types the list kit is written in', () => {
	const props: Pick<ConfirmDialogProps, 'confirmLabel' | 'cancelLabel'> = {
		confirmLabel: 'Revoke',
		cancelLabel: 'Cancel',
	}
	const run: BulkRun<{ id: string }> | undefined = undefined
	const write: DialogRun<{ id: string }> | undefined = undefined
	const list: ListRun | undefined = undefined
	const state: ListRunState | undefined = undefined
	const settled: RunSettled = () => undefined

	expect([props.confirmLabel, run, write, list, state, settled(true), WORDS.done(2, undefined)]).toEqual([
		'Revoke',
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		'Done: 2.',
	])
})

test('hands plugins the types the dialogs are written in', () => {
	const held: DialogAnswer = { close: false }
	const form: Pick<FormDialogProps, 'submitLabel' | 'description'> = {
		submitLabel: 'Duplicate',
		description: 'A copy keeps every field.',
	}
	const rename: Pick<RenameDialogProps, 'submitLabel'> = { submitLabel: 'Save' }
	const leaving: Pick<UnsavedChangesDialogProps, 'discardLabel' | 'keepLabel'> = {
		discardLabel: 'Discard',
		keepLabel: 'Keep editing',
	}

	expect([held, form.submitLabel, form.description, rename.submitLabel, leaving.discardLabel]).toEqual([
		{ close: false },
		'Duplicate',
		'A copy keeps every field.',
		'Save',
		'Discard',
	])
})
