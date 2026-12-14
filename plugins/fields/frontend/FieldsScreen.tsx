// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	Badge,
	Button,
	ErrorNotice,
	InputControl,
	ListEmpty,
	LoadingScreen,
	PageScreen,
	RepeatRows,
	RowControls,
	SectionTitle,
	SelectControl,
	Stack,
	Text,
	ValidatedInputControl,
	__,
	formatList,
	formatNumber,
	keyFromLabel,
	list,
	rejectionMessage,
	sprintf,
	useGraph,
	useGraphMutation,
	useGraphQuery,
	useLastAnswer,
	useRejectedField,
	useRowOrder,
	useToaster,
	writeFailure,
} from '@alphone/frontend-sdk'
import type { GraphFailure, ToastAction } from '@alphone/frontend-sdk'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent, RefObject } from 'react'

import { reasonOf } from './entryOutcome'
import { moveFocusIfStillAtStart } from './focus'
import type { FieldCatalogueQuery, FieldKind } from './gql/graphql'
import { ENTRY_ID_KEY, kindItems, kindOf, subKindItems } from './kind'
import {
	archiveFieldMutation,
	defineFieldMutation,
	fieldCatalogueOperation,
	fieldCatalogueQuery,
	orderFieldsMutation,
} from './operations'
import { useRestore } from './useRestore'

/** FieldRow is one catalogue entry as the screen renders it. */
interface FieldRow {
	id: string
	name: string
	label: string
	kind: string
	subFields: SubFieldRow[]
}

/** SubFieldRow is one sub field of a repeater as the screen renders it. */
interface SubFieldRow {
	name: string
	label: string
	kind: string
}

/** DraftSubField is one sub field the add form holds before it is named. */
interface DraftSubField {
	label: string
	kind: FieldKind
}

/** KnownNames are the live fields, every stored field and the names the server refuses. */
interface KnownNames {
	live: FieldRow[]
	every: FieldRow[]
	reserved: string[]
}

/** FocusMark is the place of a row that held focus as it went and of the control in it that did. */
interface FocusMark {
	at: number
	control: number
}

/** TrashFocus names the row whose trash takes focus. */
interface TrashFocus {
	id: string
}

/** ActiveArchive is the field an archive is under way for, whether the read after it runs and where focus sat. */
interface ActiveArchive {
	id: string
	isReadRunning: boolean
	focusedElement: Element | null
}

/** ArchiveState is what the rows read and call to archive a field: the lock, the trash to focus and the archive. */
interface ArchiveState {
	isLocked: boolean
	focus: TrashFocus | null
	archive: (field: FieldRow) => void
}

/** TRASH is the place of the trash among the buttons of a row's controls. */
const TRASH = 2

/** TOASTS matches the region godmin's toasts show in. */
const TOASTS = '.godmin-toasts'

/** RACE_REASONS are the reasons a define answers when another field took its name first. */
const RACE_REASONS = new Set(['field_name_taken', 'field_kind_locked'])

/** LABEL_REASONS are the reasons a define answers about the label it was sent. */
const LABEL_REASONS = new Set(['field_label_required', 'field_label_too_long'])

/**
 * Renders the catalogue of contact fields an operator defines.
 * @returns The fields screen.
 */
export function FieldsScreen() {
	const [catalogue] = useGraphQuery({ query: fieldCatalogueQuery, requestPolicy: 'cache-and-network' })
	const answer = useLastAnswer(catalogue.data)
	const reload = useCatalogueRefresh()
	const loadFailureNotice = <ErrorNotice>{__('The fields could not be loaded.', 'alphone-fields')}</ErrorNotice>

	if (catalogue.fetching && !answer) {
		return (
			<PageScreen title={__('Fields', 'alphone-fields')} headingLevel={2}>
				<LoadingScreen label={__('Loading fields…', 'alphone-fields')} />
			</PageScreen>
		)
	}
	if (catalogue.error && !answer) {
		return (
			<PageScreen title={__('Fields', 'alphone-fields')} headingLevel={2}>
				{loadFailureNotice}
			</PageScreen>
		)
	}
	const rows = catalogueRows(answer)
	return (
		<PageScreen title={__('Fields', 'alphone-fields')} headingLevel={2}>
			<Stack direction="column" gap="lg">
				{catalogue.error ? loadFailureNotice : null}
				<FieldList fields={rows.live} onChanged={reload} readFailure={catalogue.error} />
				<Stack direction="column" gap="sm">
					<SectionTitle>{__('Add a field', 'alphone-fields')}</SectionTitle>
					<AddFieldForm knownNames={rows} onAnswered={reload} />
				</Stack>
			</Stack>
		</PageScreen>
	)
}

/**
 * Returns the live fields, every stored field and the reserved names a catalogue answer holds.
 * @param data - The catalogue answer, absent while none has arrived.
 * @returns The rows, each list empty when the answer lacks it.
 */
function catalogueRows(data: FieldCatalogueQuery | undefined): KnownNames {
	return {
		live: (data?.fields ?? []) as FieldRow[],
		every: (data?.every ?? []) as FieldRow[],
		reserved: data?.reservedFieldNames ?? [],
	}
}

/**
 * Returns the refresh rerunning the catalogue query against the network.
 * @returns The refresh callback.
 */
function useCatalogueRefresh() {
	const graph = useGraph()
	return () => {
		graph.refetch([fieldCatalogueOperation])
	}
}

/**
 * Renders the live fields in the order the reader set, each row moving and archiving its field, or a placeholder.
 * @param props - The live fields in the server's order, the reload after an archive or an order, the read's failure.
 * @returns The field list.
 */
function FieldList({
	fields,
	onChanged,
	readFailure,
}: {
	fields: FieldRow[]
	onChanged: () => void
	readFailure: GraphFailure | undefined
}) {
	const toaster = useToaster()
	const [, orderFields] = useGraphMutation(orderFieldsMutation)
	const fieldOrder = useRowOrder(fields, {
		saveOrder: (ids) => orderFields({ ids }),
		successMessage: __('The fields order has been saved.', 'alphone-fields'),
		onSuccess: onChanged,
		onError: (error) => {
			toaster.show(writeFailure(__('Could not order the fields.', 'alphone-fields'), error))
			onChanged()
		},
	})
	const regionRef = useRef<HTMLDivElement>(null)
	const archiveState = useArchive(fieldOrder.rows, onChanged, readFailure, regionRef)
	const bodyRef = useRef<HTMLTableSectionElement>(null)
	const onLeave = useKeepListFocus(regionRef, bodyRef, fieldOrder.rows)
	const isEmpty = fieldOrder.rows.length === 0

	return (
		<div
			ref={regionRef}
			className="godmin-table-scroll"
			role="region"
			aria-label={__('Fields', 'alphone-fields')}
			tabIndex={isEmpty ? -1 : 0}
		>
			{isEmpty ? (
				<NoFields />
			) : (
				<FieldTable
					rows={fieldOrder.rows}
					bodyRef={bodyRef}
					onMove={fieldOrder.move}
					archiveState={archiveState}
					onLeave={onLeave}
				/>
			)}
		</div>
	)
}

/**
 * Renders the placeholder of a catalogue holding no live field.
 * @returns The empty state.
 */
function NoFields() {
	return (
		<ListEmpty
			icon={list}
			title={__('No fields yet', 'alphone-fields')}
			description={__('Add a field to store more about every contact.', 'alphone-fields')}
		/>
	)
}

/**
 * Reports whether this render holds a read failure no earlier render held.
 * @param failure - The failure of the latest read.
 * @returns Whether the failure is new.
 */
function useNewFailure(failure: GraphFailure | undefined) {
	const [seen, setSeen] = useState(failure)
	if (seen !== failure) {
		setSeen(failure)
	}
	return Boolean(failure) && seen !== failure
}

/**
 * Reports whether focus sits where no reader put it: on the page or in the toast region.
 * @returns Whether focus sits on the page or in the toast region.
 */
function isFocusOnPageOrToasts() {
	const activeElement = document.activeElement as Element
	return activeElement === document.body || activeElement.closest(TOASTS) !== null
}

/**
 * Keeps the ids of the fields whose archive worked while their rows still show.
 * @param rows - The rows in the order shown.
 * @returns The ids, held in a ref.
 */
function useShownArchivedFieldIds(rows: readonly FieldRow[]) {
	const shownArchivedFieldIdsRef = useRef(new Set<string>())
	useLayoutEffect(() => {
		for (const id of shownArchivedFieldIdsRef.current) {
			if (!rows.some((row) => row.id === id)) {
				shownArchivedFieldIdsRef.current.delete(id)
			}
		}
	})
	return shownArchivedFieldIdsRef
}

/**
 * Holds a restored field until its row shows, then focuses its trash when focus sits on the page or in the toasts.
 * @param rows - The rows in the order shown.
 * @param setTrashFocus - Sets the trash to focus.
 * @returns The setter of the id of the restored field whose row is awaited.
 */
function useRestoredFocus(rows: readonly FieldRow[], setTrashFocus: (trashFocus: TrashFocus) => void) {
	const [restoredFieldId, setRestoredFieldId] = useState<string | null>(null)
	if (restoredFieldId !== null && rows.some((row) => row.id === restoredFieldId)) {
		setRestoredFieldId(null)
		if (isFocusOnPageOrToasts()) {
			setTrashFocus({ id: restoredFieldId })
		}
	}
	return setRestoredFieldId
}

/**
 * Holds the archive a trash runs at once, one at a time, and the Undo its toast offers.
 * @param rows - The rows in the order shown.
 * @param onChanged - The reload run after every answer an archive or a restore gets.
 * @param readFailure - The latest read's failure, which frees the trashes waiting for that read.
 * @param region - The region the list renders in, which takes focus from the page or the toasts after a failed restore.
 * @returns The lock on every trash, the trash to focus and the archive.
 */
function useArchive(
	rows: readonly FieldRow[],
	onChanged: () => void,
	readFailure: GraphFailure | undefined,
	region: RefObject<HTMLDivElement | null>,
): ArchiveState {
	const toaster = useToaster()
	const [, archiveField] = useGraphMutation(archiveFieldMutation)
	const shownArchivedFieldIdsRef = useShownArchivedFieldIds(rows)
	const archivedFieldIdsRef = useRef(new Set<string>())
	const restore = useRestore(rows, onChanged, shownArchivedFieldIdsRef, archivedFieldIdsRef)
	const [activeArchive, setActiveArchive] = useState<ActiveArchive | null>(null)
	const [trashFocus, setTrashFocus] = useState<TrashFocus | null>(null)
	const setRestoredFieldId = useRestoredFocus(rows, setTrashFocus)
	const hasNewReadFailure = useNewFailure(readFailure)
	if (activeArchive !== null && !rows.some((row) => row.id === activeArchive.id)) {
		setActiveArchive(null)
	}
	if (trashFocus !== null && !rows.some((row) => row.id === trashFocus.id)) {
		setTrashFocus(null)
	}
	if (hasNewReadFailure && activeArchive?.isReadRunning) {
		setActiveArchive(null)
		moveFocusIfStillAtStart(activeArchive.focusedElement, () => setTrashFocus({ id: activeArchive.id }))
	}
	const moveFocusAfterRestore = (id: string, isRestored: boolean) => {
		if (isRestored) {
			setRestoredFieldId(id)
		} else if (isFocusOnPageOrToasts()) {
			region.current?.focus()
		}
	}
	const undoActionOf = (field: FieldRow): ToastAction => ({
		label: __('Undo', 'alphone-fields'),
		onAct: () => {
			setActiveArchive((currentArchive) => (currentArchive?.id === field.id ? null : currentArchive))
			void restore(field).then((isRestored) => moveFocusAfterRestore(field.id, isRestored))
		},
	})
	const archive = (field: FieldRow) => {
		const focusedElement = document.activeElement
		setActiveArchive({ id: field.id, isReadRunning: false, focusedElement })
		void archiveField({ id: field.id }).then((archiveResult) => {
			if (archiveResult.error) {
				setActiveArchive(null)
				toaster.show(writeFailure(__('Could not archive the field.', 'alphone-fields'), archiveResult.error))
				moveFocusIfStillAtStart(focusedElement, () => setTrashFocus({ id: field.id }))
			} else {
				shownArchivedFieldIdsRef.current.add(field.id)
				archivedFieldIdsRef.current.add(field.id)
				setActiveArchive({ id: field.id, isReadRunning: true, focusedElement })
				toaster.show(sprintf(__('"%(label)s" archived.', 'alphone-fields'), { label: field.label }), undoActionOf(field))
			}
			onChanged()
		})
	}
	return { isLocked: activeArchive !== null, focus: trashFocus, archive }
}

/**
 * Renders the table of the live fields, each row moving and archiving its field.
 * @param props - The rows in the order shown, the body ref and what the arrows, the trash and a leaving row call.
 * @returns The field table.
 */
function FieldTable({
	rows,
	bodyRef,
	onMove,
	archiveState,
	onLeave,
}: {
	rows: readonly FieldRow[]
	bodyRef: RefObject<HTMLTableSectionElement | null>
	onMove: (fieldId: string, offset: number) => void
	archiveState: ArchiveState
	onLeave: (leftFocus: FocusMark) => void
}) {
	return (
		<table className="godmin-table">
			<thead>
				<tr>
					<th scope="col">{__('Label', 'alphone-fields')}</th>
					<th scope="col">{__('Kind', 'alphone-fields')}</th>
					<th scope="col">{__('API name', 'alphone-fields')}</th>
					<th scope="col" className="godmin-table__actions" />
				</tr>
			</thead>
			<tbody ref={bodyRef} onKeyDown={ignoreRepeatedEnterOnTrash}>
				{rows.map((field, index) => (
					<FieldTableRow
						key={field.id}
						field={field}
						index={index}
						fieldCount={rows.length}
						isArchiveLocked={archiveState.isLocked}
						trashFocus={archiveState.focus?.id === field.id ? archiveState.focus : undefined}
						onArchive={() => archiveState.archive(field)}
						onMove={(offset) => onMove(field.id, offset)}
						onLeave={onLeave}
					/>
				))}
			</tbody>
		</table>
	)
}

/**
 * Keeps focus in the list as its rows change, a trash giving it to the region, and returns a leaving row's report.
 * @param regionRef - The region the list renders in.
 * @param bodyRef - The table body the rows render in, empty while no row is left.
 * @param rows - The rows in the order shown.
 * @returns The report of the control that held focus in a row as it went.
 */
function useKeepListFocus(
	regionRef: RefObject<HTMLDivElement | null>,
	bodyRef: RefObject<HTMLTableSectionElement | null>,
	rows: readonly FieldRow[],
) {
	const leftFocusRef = useRef<FocusMark | null>(null)
	const onLeave = useCallback((leftFocus: FocusMark) => {
		leftFocusRef.current = leftFocus
	}, [])
	const shownRowIds = rows.map((row) => row.id).join(' ')
	const rowCount = rows.length
	useLayoutEffect(() => {
		const leftFocus = leftFocusRef.current
		leftFocusRef.current = null
		if (leftFocus === null) {
			keepFocusInView(bodyRef)
			return
		}
		const focusTargetRow =
			leftFocus.control === TRASH ? undefined : bodyRef.current?.rows[Math.min(leftFocus.at, rowCount - 1)]
		const focusTarget =
			focusTargetRow?.querySelectorAll('button')[leftFocus.control] ?? (regionRef.current as HTMLDivElement)
		focusTarget.focus()
	}, [regionRef, bodyRef, shownRowIds, rowCount])
	return onLeave
}

/**
 * Scrolls the control holding focus in the table body into view.
 * @param bodyRef - The table body the rows render in, empty while no row is left.
 */
function keepFocusInView(bodyRef: RefObject<HTMLTableSectionElement | null>) {
	const activeElement = document.activeElement as Element
	if (bodyRef.current?.contains(activeElement)) {
		activeElement.scrollIntoView({ block: 'nearest' })
	}
}

/**
 * Reports where focus sat in a row as the row goes.
 * @param rowRef - The row element.
 * @param onLeave - The report to make.
 */
function useReportFocusOnLeave(rowRef: RefObject<HTMLTableRowElement | null>, onLeave: (leftFocus: FocusMark) => void) {
	useLayoutEffect(() => {
		const rowElement = rowRef.current as HTMLTableRowElement
		return () => {
			const focusedButtonIndex = focusedButtonIndexOf(rowElement)
			if (focusedButtonIndex >= 0) {
				onLeave({ at: rowElement.sectionRowIndex, control: focusedButtonIndex })
			}
		}
	}, [rowRef, onLeave])
}

/**
 * Returns the place among a row's buttons of the one holding focus.
 * @param row - The row element.
 * @returns The place, or -1 when focus sits elsewhere.
 */
function focusedButtonIndexOf(row: HTMLTableRowElement) {
	return [...row.querySelectorAll('button')].indexOf(document.activeElement as HTMLButtonElement)
}

/**
 * Keeps a held Enter on a trash from pressing it again.
 * @param event - The key press inside the table body.
 */
function ignoreRepeatedEnterOnTrash(event: KeyboardEvent<HTMLTableSectionElement>) {
	const keyTarget = event.target as HTMLElement
	if (isRepeatedEnter(event) && keyTarget === trashButtonOf(keyTarget.closest('tr') as HTMLTableRowElement)) {
		event.preventDefault()
	}
}

/**
 * Reports whether a key press is an Enter held down.
 * @param event - The key press.
 * @returns Whether it repeats Enter.
 */
function isRepeatedEnter(event: KeyboardEvent<HTMLTableSectionElement>) {
	return event.repeat && event.key === 'Enter'
}

/**
 * Returns the trash of a row showing its controls.
 * @param row - The row element.
 * @returns The trash button.
 */
function trashButtonOf(row: HTMLTableRowElement) {
	return row.querySelectorAll('button')[TRASH]
}

/**
 * Renders one live field beside the arrows that move it and the trash that archives it.
 * @param props - The field, its place, the list's length, the trash lock and focus, and what the buttons call.
 * @returns The table row.
 */
function FieldTableRow({
	field,
	index,
	fieldCount,
	isArchiveLocked,
	trashFocus,
	onArchive,
	onMove,
	onLeave,
}: {
	field: FieldRow
	index: number
	fieldCount: number
	isArchiveLocked: boolean
	trashFocus: TrashFocus | undefined
	onArchive: () => void
	onMove: (offset: number) => void
	onLeave: (leftFocus: FocusMark) => void
}) {
	const rowRef = useRef<HTMLTableRowElement>(null)
	useReportFocusOnLeave(rowRef, onLeave)

	useEffect(() => {
		if (trashFocus) {
			trashButtonOf(rowRef.current as HTMLTableRowElement).focus()
		}
	}, [trashFocus])

	return (
		<tr ref={rowRef}>
			<td className="godmin-table__title">
				<div className="godmin-table__cell">{field.label}</div>
			</td>
			<td>
				<KindCell field={field} />
			</td>
			<td>
				<div className="godmin-table__cell">
					<code>{field.name}</code>
				</div>
			</td>
			<td className="godmin-table__actions">
				<div className="godmin-table__cell">
					<RowControls
						index={index}
						count={fieldCount}
						isRemovable={!isArchiveLocked}
						labels={{
							moveUp: sprintf(__('Move %(label)s up', 'alphone-fields'), { label: field.label }),
							moveDown: sprintf(__('Move %(label)s down', 'alphone-fields'), { label: field.label }),
							remove: sprintf(__('Archive %(label)s', 'alphone-fields'), { label: field.label }),
						}}
						onMove={onMove}
						onRemove={onArchive}
					/>
				</div>
			</td>
		</tr>
	)
}

/**
 * Renders the kind of one field in its cell box, with the labels of its sub fields on a line after the box.
 * @param props - The catalogue row.
 * @returns The kind cell content.
 */
function KindCell({ field }: { field: FieldRow }) {
	return (
		<>
			<div className="godmin-table__cell">
				<Badge intent="stable">{kindLabel(field.kind)}</Badge>
			</div>
			{field.subFields.length === 0 ? null : <Text variant="body-sm">{labelList(field.subFields)}</Text>}
		</>
	)
}

/**
 * Returns the human label of one field kind.
 * @param kind - The kind the definition declares.
 * @returns The label shown in the catalogue.
 */
function kindLabel(kind: string) {
	return kindOf({ value: kind }).label
}

/**
 * Returns the labels of the given sub fields as one list in the reader's language.
 * @param subFields - The sub fields of a repeater, in order.
 * @returns The joined labels.
 */
function labelList(subFields: SubFieldRow[]) {
	return formatList(subFields.map((subField) => subField.label))
}

/**
 * Returns the sub fields as the define mutation takes them, each named from its label.
 * @param drafts - The sub fields the operator listed, in order.
 * @returns The sub fields, each under a name no sibling repeats and entries do not keep their id under.
 */
function namedSubFields(drafts: DraftSubField[]) {
	const taken: string[] = [ENTRY_ID_KEY]
	return drafts.map((draft) => {
		const name = keyFromLabel(draft.label, { style: 'camel', taken })
		taken.push(name)
		return { name, label: draft.label, kind: draft.kind }
	})
}

/**
 * Returns the name a new field takes from its label.
 * @param label - The label of the new field.
 * @param known - Every stored field and the names the server refuses.
 * @param refused - The names the server refused as taken on this visit.
 * @returns The name, numbered past every name already taken.
 */
function fieldName(label: string, known: KnownNames, refused: readonly string[]) {
	const stored = known.every.map((row) => row.name)
	return keyFromLabel(label, { style: 'camel', taken: [...known.reserved, ...refused, ...stored] })
}

/**
 * Reports whether a live field already carries a label, ignoring case and outer spaces.
 * @param label - The label typed.
 * @param liveFields - The live fields.
 * @returns True when a live field carries it.
 */
function isLabelOfLiveField(label: string, liveFields: FieldRow[]) {
	const normalizedLabel = label.trim().toLowerCase()
	return liveFields.some((row) => row.label.trim().toLowerCase() === normalizedLabel)
}

/**
 * Reports whether a failed define is about the label the form holds, a repeater sending sub field labels too.
 * @param reason - The reason the define answered with.
 * @param repeater - Whether the define sent a repeater.
 * @returns Whether the message belongs under the label.
 */
function aboutFormLabel(reason: string, repeater: boolean) {
	return !repeater && LABEL_REASONS.has(reason)
}

/**
 * Renders the form defining one new field, naming it from its label.
 * @param props - The names a new field steps past and the reload run after every answer the server gives.
 * @returns The add field form.
 */
function AddFieldForm({ knownNames, onAnswered }: { knownNames: KnownNames; onAnswered: () => void }) {
	const toaster = useToaster()
	const [label, setLabel] = useState('')
	const [isLabelTakenNoticeShown, setIsLabelTakenNoticeShown] = useState(false)
	const [kind, setKind] = useState<FieldKind>('TEXT')
	const [subFields, setSubFields] = useState<DraftSubField[]>([])
	const [rejectedNames, setRejectedNames] = useState<readonly string[]>([])
	const kindOptions = kindItems()
	const [{ fetching: isDefining }, runDefine] = useGraphMutation(defineFieldMutation)
	const rejectedLabel = useRejectedField(label)
	const { ref: labelFieldRef, validity: labelValidity } = rejectedLabel
	const isRepeater = kind === 'REPEATER'
	const showDefineFailure = (defineError: GraphFailure, name: string) => {
		const reason = reasonOf(defineError)
		if (RACE_REASONS.has(reason)) {
			setRejectedNames((names) => [...names, name])
		}
		if (!aboutFormLabel(reason, isRepeater) || !rejectedLabel.reject(rejectionMessage(defineError), label)) {
			toaster.show(writeFailure(__('Could not add the field.', 'alphone-fields'), defineError))
		}
	}
	const addField = async () => {
		const isLabelTaken = isLabelOfLiveField(label, knownNames.live)
		setIsLabelTakenNoticeShown(isLabelTaken)
		if (isLabelTaken) {
			return
		}
		const name = fieldName(label, knownNames, rejectedNames)
		const sentSubFields = isRepeater ? namedSubFields(subFields) : undefined
		const defineResult = await runDefine({ name, label, kind, subFields: sentSubFields })
		if (!defineResult.error?.networkError) {
			onAnswered()
		}
		if (!defineResult.error) {
			setLabel((typedLabel) => (typedLabel === label ? '' : typedLabel))
			setSubFields((shownSubFields) => (shownSubFields === subFields ? [] : shownSubFields))
			toaster.show(__('Field added.', 'alphone-fields'))
			return
		}
		showDefineFailure(defineResult.error, name)
	}

	return (
		<form
			className="godmin-form godmin-form--inline"
			onSubmit={(event) => {
				event.preventDefault()
				void addField()
			}}
		>
			{isLabelTakenNoticeShown ? (
				<ErrorNotice>{__('A field with that label already exists.', 'alphone-fields')}</ErrorNotice>
			) : null}
			<div className="godmin-form__row">
				<div className="godmin-form__grow">
					<ValidatedInputControl
						ref={labelFieldRef}
						label={__('Label', 'alphone-fields')}
						autoComplete="off"
						value={label}
						customValidity={labelValidity}
						onChange={(event) => {
							setLabel(event.target.value)
							setIsLabelTakenNoticeShown(false)
						}}
					/>
				</div>
				<SelectControl
					label={__('Kind', 'alphone-fields')}
					items={kindOptions}
					value={kindOptions.find((option) => option.value === kind)}
					onValueChange={(item) => setKind(kindOf(item).value)}
				/>
			</div>
			{isRepeater ? <SubFieldRows rows={subFields} onChange={setSubFields} /> : null}
			<Button type="submit" loading={isDefining}>
				{__('Add field', 'alphone-fields')}
			</Button>
		</form>
	)
}

/**
 * Renders the sub fields a new repeater holds, each with its label and kind.
 * @param props - The listed sub fields and what to call with a change.
 * @returns The sub fields editor.
 */
function SubFieldRows({
	rows,
	onChange,
}: {
	rows: DraftSubField[]
	onChange: (rows: DraftSubField[]) => void
}) {
	const subKindOptions = subKindItems()

	return (
		<Stack direction="column" gap="sm">
			<SectionTitle level={3}>{__('Sub fields', 'alphone-fields')}</SectionTitle>
			<RepeatRows
				rows={rows}
				onChange={onChange}
				newRow={(): DraftSubField => ({ label: '', kind: 'TEXT' })}
				renderRow={(row, update) => (
					<div className="godmin-form__row">
						<InputControl
							className="godmin-form__grow"
							label={__('Label', 'alphone-fields')}
							autoComplete="off"
							value={row.label}
							onChange={(event) => update({ ...row, label: event.target.value })}
						/>
						<SelectControl
							label={__('Kind', 'alphone-fields')}
							items={subKindOptions}
							value={subKindOptions.find((option) => option.value === row.kind)}
							onValueChange={(item) => update({ ...row, kind: kindOf(item).value })}
						/>
					</div>
				)}
				rowLabel={(index) => sprintf(__('Sub field %(number)s', 'alphone-fields'), { number: formatNumber(index + 1) })}
				labels={{
					add: __('Add sub field', 'alphone-fields'),
					empty: __('No sub fields yet.', 'alphone-fields'),
					moveUp: __('Move sub field up', 'alphone-fields'),
					moveDown: __('Move sub field down', 'alphone-fields'),
					remove: __('Remove sub field', 'alphone-fields'),
				}}
			/>
		</Stack>
	)
}
