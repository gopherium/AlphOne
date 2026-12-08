// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	Button,
	ErrorNotice,
	InputControl,
	LoadingScreen,
	PageBreadcrumb,
	PageBreadcrumbs,
	PageScreen,
	Text,
	ValidatedInputControl,
	__,
	useGraph,
	useGraphMutation,
	useGraphQuery,
	useRejectedField,
	useToaster,
	writeFailure,
} from '@alphone/frontend-sdk'
import { Link } from '@tanstack/react-router'
import { useId, useState } from 'react'

import { isValidDate, statusMessage, timeChange, titleRejectionMessage } from './format'
import { taskDetailQuery, updateTaskMutation } from './operations'
import { PrioritySelect } from './PrioritySelect'

/** taskOperations names the documents a task write must refresh. */
const taskOperations = ['TaskDetail', 'DayTasks', 'OverdueTasks']

/** DetailedTask is one task as the detail document selects it. */
interface DetailedTask {
	id: string
	title: string
	status: string
	priority: number
	dueOn: string
	dueTime: string | null
	contact?: { id: string; name: string } | null
}

/**
 * Renders the link back to the task list, on one day when the page knows it.
 * @returns The breadcrumbs of a task page.
 */
export function TaskBreadcrumbs({ date }: { date?: string }) {
	return (
		<PageBreadcrumbs label={__('Breadcrumbs', 'alphone')}>
			<PageBreadcrumb render={<Link to="/tasks" search={{ date }} activeOptions={{ exact: true }} />}>
				{__('Tasks', 'alphone')}
			</PageBreadcrumb>
		</PageBreadcrumbs>
	)
}

/**
 * Renders one task with its editable fields and contact link.
 * @returns The task screen.
 */
export function TaskScreen({ taskId }: { taskId: string }) {
	const [taskResult] = useGraphQuery({
		query: taskDetailQuery,
		variables: { id: taskId },
		requestPolicy: 'cache-and-network',
	})
	const task = taskResult.data?.task

	if (taskResult.fetching && task === undefined) {
		return (
			<PageScreen title={__('Task', 'alphone')} breadcrumbs={<TaskBreadcrumbs />} headingLevel={2}>
				<LoadingScreen label={__('Loading task…', 'alphone')} />
			</PageScreen>
		)
	}
	if (taskResult.error || !task) {
		return (
			<PageScreen title={__('Task', 'alphone')} breadcrumbs={<TaskBreadcrumbs />} headingLevel={2}>
				<ErrorNotice>{__('The task could not be loaded.', 'alphone')}</ErrorNotice>
			</PageScreen>
		)
	}
	return <TaskRecord key={`${task.title}-${task.dueOn}-${task.dueTime}`} task={task} />
}

/**
 * Renders the link to the contact a task belongs to.
 * @returns The contact link.
 */
function ContactLink({ contact }: { contact: { id: string; name: string } }) {
	return (
		<Text className="alphone-tasks__contact">
			<Link to="/contacts/$contactId" params={{ contactId: contact.id }}>
				{contact.name}
			</Link>
		</Text>
	)
}

/**
 * Renders a loaded task as its page, its fields in a form and Complete or Reopen then Save in the page header.
 * @param props - The task.
 * @returns The task's page.
 */
function TaskRecord({ task }: { task: DetailedTask }) {
	const graph = useGraph()
	const toaster = useToaster()
	const formId = useId()
	const [title, setTitle] = useState(task.title)
	const [dueOn, setDueOn] = useState(task.dueOn)
	const [dueTime, setDueTime] = useState(task.dueTime ?? '')
	const [priority, setPriority] = useState(task.priority)
	const [{ fetching: isSaving }, runSave] = useGraphMutation(updateTaskMutation)
	const [{ fetching: isToggling }, runToggle] = useGraphMutation(updateTaskMutation)
	const rejectedTitle = useRejectedField(title)
	const { ref: titleFieldRef, validity: titleValidity } = rejectedTitle
	const nextStatus = task.status === 'done' ? 'open' : 'done'
	const showToastAndRefetch = (message: string) => {
		toaster.show(message)
		graph.refetch(taskOperations)
	}
	const showSaveFailure = (error: unknown) => {
		toaster.show(writeFailure(__('Could not save the task.', 'alphone'), error))
	}
	const saveTask = async () => {
		const saveResult = await runSave({
			id: task.id,
			input: { title, dueOn, ...timeChange(dueTime, task.dueTime), priority },
		})
		if (saveResult.data) {
			showToastAndRefetch(__('Task saved.', 'alphone'))
		} else if (!rejectedTitle.reject(titleRejectionMessage(saveResult.error), title)) {
			showSaveFailure(saveResult.error)
		}
	}
	const toggleStatus = async () => {
		const toggleResult = await runToggle({ id: task.id, input: { status: nextStatus } })
		if (toggleResult.data) {
			showToastAndRefetch(statusMessage(nextStatus))
		} else {
			showSaveFailure(toggleResult.error)
		}
	}

	return (
		<PageScreen
			title={task.title}
			breadcrumbs={<TaskBreadcrumbs date={task.dueOn} />}
			headingLevel={2}
			actions={
				<>
					<Button variant="outline" size="compact" loading={isToggling} onClick={() => void toggleStatus()}>
						{task.status === 'done' ? __('Reopen', 'alphone') : __('Complete', 'alphone')}
					</Button>
					<Button
						type="submit"
						form={formId}
						size="compact"
						disabled={title.trim() === '' || !isValidDate(dueOn) || isSaving}
						loading={isSaving}
						loadingAnnouncement={__('Saving changes', 'alphone')}
					>
						{__('Save changes', 'alphone')}
					</Button>
				</>
			}
		>
			{task.contact ? <ContactLink contact={task.contact} /> : null}
			<form
				id={formId}
				className="godmin-form"
				onSubmit={(event) => {
					event.preventDefault()
					void saveTask()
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
			</form>
		</PageScreen>
	)
}
