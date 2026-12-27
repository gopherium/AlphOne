// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	Badge,
	Button,
	ButtonLink,
	Checkbox,
	Link,
	Stack,
	Text,
	__,
	_x,
	commentAuthorAvatar,
	formatTime,
} from '@alphone/frontend-sdk'
import { Link as RouterLink } from '@tanstack/react-router'

import { formatDue } from './format'

/** ListedTask is the part of a task every list row and its controls read. */
export interface ListedTask {
	id: string
	title: string
	status: string
	priority: number
	dueOn: string
	dueTime: string | null
	contact?: { id: string; name: string } | null
}

export interface RowControls {
	onChange: (task: ListedTask) => void
	onPush: (task: ListedTask) => void
	pendingID: string
}

/** WidestTimes holds the widest times the format locale writes, one each side of noon, sizing every time column. */
interface WidestTimes {
	morning: string
	evening: string
}

/**
 * Renders one labelled list of task rows.
 * @returns The task list.
 */
export function TaskList({
	label,
	tasks,
	controls,
	showDueDate = false,
}: {
	label: string
	tasks: readonly ListedTask[]
	controls: RowControls
	showDueDate?: boolean
}) {
	const widestTimes = { morning: formatTime('10:00'), evening: formatTime('22:00') }
	return (
		<Stack
			direction="column"
			className="alphone-tasks__list"
			aria-label={label}
			render={<ul />}
		>
			{tasks.map((task) => (
				<TaskRow
					key={task.id}
					task={task}
					controls={controls}
					showDueDate={showDueDate}
					widestTimes={widestTimes}
				/>
			))}
		</Stack>
	)
}

/**
 * Renders the time a task is due at in the column before its title, blank for a task with no time.
 * @returns The time column.
 */
function DueTime({ time, widestTimes }: { time: string | null; widestTimes: WidestTimes }) {
	const columnProps = {
		className: 'alphone-tasks__time',
		'data-morning': widestTimes.morning,
		'data-evening': widestTimes.evening,
	}
	if (time === null) {
		return <Text variant="body-md" {...columnProps} />
	}
	return (
		<Text variant="body-md" {...columnProps} render={<time dateTime={time} />}>
			{formatTime(time)}
		</Text>
	)
}

/**
 * Renders one task as a row with its completion and reschedule controls.
 * @returns The task row.
 */
function TaskRow({
	task,
	controls,
	showDueDate,
	widestTimes,
}: {
	task: ListedTask
	controls: RowControls
	showDueDate: boolean
	widestTimes: WidestTimes
}) {
	const isDone = task.status === 'done'
	return (
		<Stack
			direction="row"
			gap="md"
			align="center"
			className="alphone-tasks__row"
			aria-label={task.title}
			render={<li />}
		>
			<Checkbox
				aria-label={isDone ? __('Reopen', 'alphone') : __('Complete', 'alphone')}
				checked={isDone}
				disabled={controls.pendingID === task.id}
				className="alphone-tasks__check"
				onCheckedChange={() => controls.onChange(task)}
			/>
			<Stack direction="row" gap="md" align="start" className="alphone-tasks__lead">
				<DueTime time={task.dueTime} widestTimes={widestTimes} />
				<Text
					variant="body-md"
					className={`alphone-tasks__title${isDone ? ' alphone-tasks__title--done' : ''}`}
				>
					<Link
						variant="unstyled"
						className="alphone-tasks__title-link"
						render={<RouterLink to="/tasks/$taskId" params={{ taskId: task.id }} />}
					>
						{task.title}
					</Link>
					{task.contact ? <ContactLink contact={task.contact} /> : null}
				</Text>
				{task.priority > 0 ? (
					<Badge intent="high" className="alphone-tasks__priority">
						{_x('High', 'task priority', 'alphone')}
					</Badge>
				) : null}
			</Stack>
			<Stack direction="row" gap="md" align="center" className="alphone-tasks__schedule">
				{showDueDate ? (
					<Text variant="body-sm" className="alphone-tasks__due">
						{formatDue(task.dueOn)}
					</Text>
				) : null}
				{isDone ? null : (
					<Button
						variant="minimal"
						tone="neutral"
						size="compact"
						className="alphone-tasks__push"
						onClick={() => controls.onPush(task)}
					>
						{__('Postpone', 'alphone')}
					</Button>
				)}
			</Stack>
		</Stack>
	)
}

/**
 * Renders the person icon and name that open the contact a task is linked to.
 * @returns The contact link.
 */
function ContactLink({ contact }: { contact: { id: string; name: string } }) {
	return (
		<ButtonLink
			variant="minimal"
			tone="neutral"
			size="small"
			className="alphone-tasks__open-contact"
			render={<RouterLink to="/contacts/$contactId" params={{ contactId: contact.id }} />}
		>
			<ButtonLink.Icon icon={commentAuthorAvatar} />
			<span className="alphone-tasks__contact-name">{contact.name}</span>
		</ButtonLink>
	)
}
