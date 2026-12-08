// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	Button,
	InputControl,
	PageScreen,
	Text,
	ValidatedInputControl,
	__,
	sprintf,
	useGraph,
	useGraphMutation,
	useGraphQuery,
	useRejectedField,
	useToaster,
	writeFailure,
} from '@alphone/frontend-sdk'
import { useId, useState } from 'react'

import { contactNameQuery, contactsQuery } from '../contacts/operations'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { isValidDate, timeInput, titleRejectionMessage } from './format'
import { createTaskMutation } from './operations'
import { PrioritySelect } from './PrioritySelect'
import { TaskBreadcrumbs } from './TaskScreen'

const searchDebounceMs = 300
const contactSearchLimit = 20

interface PickableContact {
	id: string
	name: string
}

/** PickedContact is the contact a new task links to, its setter, and whether the contact the URL names still loads. */
interface PickedContact {
	contact: PickableContact | null
	setContact: (contact: PickableContact | null) => void
	isContactLoading: boolean
}

/**
 * Holds the contact a new task links to, starting on the one the URL names once it arrives.
 * @param contactId - The contact the URL names, none when absent.
 * @returns The linked contact, the setter the picker calls and whether the contact the URL names still loads.
 */
function usePickedContact(contactId: string | undefined): PickedContact {
	const [urlContactResult] = useGraphQuery({
		query: contactNameQuery,
		variables: { id: contactId ?? '' },
		pause: contactId === undefined,
	})
	const [pickedContact, setPickedContact] = useState<PickableContact | null>()
	if (pickedContact !== undefined) {
		return { contact: pickedContact, setContact: setPickedContact, isContactLoading: false }
	}
	return {
		contact: urlContactResult.data?.contact ?? null,
		setContact: setPickedContact,
		isContactLoading: urlContactResult.fetching,
	}
}

/**
 * Renders the full new-task form.
 * @returns The creation screen.
 */
export function NewTaskScreen({
	date,
	contactId,
	onCreated,
}: {
	date: string
	contactId?: string
	onCreated: (task: { id: string }) => void
}) {
	const graph = useGraph()
	const toaster = useToaster()
	const formId = useId()
	const [title, setTitle] = useState('')
	const [dueOn, setDueOn] = useState(date)
	const [dueTime, setDueTime] = useState('')
	const [priority, setPriority] = useState(0)
	const { contact, setContact, isContactLoading } = usePickedContact(contactId)
	const [{ fetching: isCreating }, runCreate] = useGraphMutation(createTaskMutation)
	const rejectedTitle = useRejectedField(title)
	const { ref: titleFieldRef, validity: titleValidity } = rejectedTitle
	const createTask = async () => {
		const createResult = await runCreate({
			input: {
				title,
				dueOn,
				...timeInput(dueTime),
				priority,
				...(contact === null ? {} : { contactId: contact.id }),
			},
		})
		if (createResult.data) {
			toaster.show(__('Task added.', 'alphone'))
			graph.refetch(['DayTasks', 'OverdueTasks'])
			onCreated(createResult.data.createTask.task)
		} else if (!rejectedTitle.reject(titleRejectionMessage(createResult.error), title)) {
			toaster.show(writeFailure(__('Could not create the task.', 'alphone'), createResult.error))
		}
	}

	return (
		<PageScreen
			title={__('New task', 'alphone')}
			breadcrumbs={<TaskBreadcrumbs date={date} />}
			headingLevel={2}
			actions={
				<Button
					type="submit"
					form={formId}
					size="compact"
					disabled={title.trim() === '' || !isValidDate(dueOn) || isCreating || isContactLoading}
					loading={isCreating}
				>
					{__('Create task', 'alphone')}
				</Button>
			}
		>
			<form
				id={formId}
				className="godmin-form"
				onSubmit={(event) => {
					event.preventDefault()
					void createTask()
				}}
			>
				<ValidatedInputControl
					ref={titleFieldRef}
					label={__('Title', 'alphone')}
					value={title}
					customValidity={titleValidity}
					onChange={(event) => setTitle(event.target.value)}
				/>
				<InputControl
					label={__('Due date', 'alphone')}
					type="date"
					value={dueOn}
					onChange={(event) => setDueOn(event.target.value)}
				/>
				<InputControl
					label={__('Time', 'alphone')}
					type="time"
					value={dueTime}
					onChange={(event) => setDueTime(event.target.value)}
				/>
				<PrioritySelect value={priority} onChange={setPriority} />
				<ContactPicker contact={contact} onPick={setContact} />
			</form>
		</PageScreen>
	)
}

/**
 * Renders the contact search and the chosen contact.
 * @returns The contact picker.
 */
function ContactPicker({
	contact,
	onPick,
}: {
	contact: PickableContact | null
	onPick: (contact: PickableContact | null) => void
}) {
	const [search, setSearch] = useState('')
	const query = useDebouncedValue(search, searchDebounceMs)
	const [found] = useGraphQuery({
		query: contactsQuery,
		variables: { q: query, first: contactSearchLimit },
		pause: query === '',
	})

	if (contact !== null) {
		return (
			<div className="alphone-tasks__picked">
				<Text>{contact.name}</Text>
				<Button variant="minimal" onClick={() => onPick(null)}>
					{sprintf(__('Remove %(name)s', 'alphone'), { name: contact.name })}
				</Button>
			</div>
		)
	}
	return (
		<div className="alphone-tasks__picker">
			<InputControl
				label={__('Link a contact', 'alphone')}
				value={search}
				onChange={(event) => setSearch(event.target.value)}
			/>
			<ContactResults
				contacts={found.data?.contacts.edges.map((edge) => edge.node) ?? []}
				settled={found.data !== undefined}
				onPick={onPick}
			/>
		</div>
	)
}

/**
 * Renders the contacts matching the picker's search.
 * @returns The contact results.
 */
function ContactResults({
	contacts,
	settled,
	onPick,
}: {
	contacts: readonly PickableContact[]
	settled: boolean
	onPick: (contact: PickableContact) => void
}) {
	if (!settled) {
		return null
	}
	if (contacts.length === 0) {
		return <Text role="status">{__('No contacts found.', 'alphone')}</Text>
	}
	return (
		<ul className="alphone-tasks__results">
			{contacts.map((contact) => (
				<li key={contact.id}>
					<Button variant="minimal" onClick={() => onPick(contact)}>
						{contact.name}
					</Button>
				</li>
			))}
		</ul>
	)
}
