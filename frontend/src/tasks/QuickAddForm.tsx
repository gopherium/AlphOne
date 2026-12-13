// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	Button,
	InputControl,
	ValidatedInputControl,
	__,
	_x,
	useGraph,
	useGraphMutation,
	useRejectedField,
	useToaster,
	writeFailure,
} from '@alphone/frontend-sdk'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'

import { addedMessage, isValidDate, timeInput, titleRejectionMessage } from './format'
import { createTaskMutation, taskListReads } from './operations'
import { PrioritySelect } from './PrioritySelect'

/**
 * Renders the form adding a task, its fields on one row and Add task under it, from the shown day at normal priority.
 * @returns The quick add form.
 */
export function QuickAddForm({
	shownDay,
	contactId,
	className,
	viewDay,
}: {
	shownDay: string
	contactId?: string
	className?: string
	viewDay?: (dueOn: string) => void
}) {
	const graph = useGraph()
	const toaster = useToaster()
	const titleInputRef = useRef<HTMLInputElement>(null)
	const [title, setTitle] = useState('')
	const [dueOnChoice, setDueOnChoice] = useState<{ shownDay: string; dueOn: string } | null>(null)
	const [dueTime, setDueTime] = useState('')
	const [priority, setPriority] = useState(0)
	const [{ fetching: isAddingTask }, runAddTask] = useGraphMutation(createTaskMutation)
	const rejectedTitle = useRejectedField(title)
	const { ref: titleFieldRef, validity: titleValidity } = rejectedTitle
	const attachTitleInput = useCallback((element: HTMLInputElement | null) => {
		titleInputRef.current = element
		titleFieldRef(element)
	}, [titleFieldRef])
	const shownDayRef = useRef(shownDay)
	useLayoutEffect(() => {
		shownDayRef.current = shownDay
	})
	const dueOn = dueOnChoice !== null && dueOnChoice.shownDay === shownDay ? dueOnChoice.dueOn : shownDay
	const addTask = async () => {
		const addTaskResult = await runAddTask({ input: { title, dueOn, ...timeInput(dueTime), priority, contactId } })
		if (addTaskResult.data) {
			setTitle((typedTitle) => (typedTitle === title ? '' : typedTitle))
			setDueOnChoice((pickedDueOnChoice) => (pickedDueOnChoice?.dueOn === dueOn ? null : pickedDueOnChoice))
			setDueTime((typedTime) => (typedTime === dueTime ? '' : typedTime))
			setPriority((pickedPriority) => (pickedPriority === priority ? 0 : pickedPriority))
			if (viewDay === undefined || dueOn === shownDayRef.current) {
				toaster.show(__('Task added.', 'alphone'))
			} else {
				toaster.show(addedMessage(dueOn), { label: _x('View', 'toast action', 'alphone'), onAct: () => viewDay(dueOn) })
			}
			graph.refetch(taskListReads)
			titleInputRef.current?.focus()
		} else if (!rejectedTitle.reject(titleRejectionMessage(addTaskResult.error), title)) {
			toaster.show(writeFailure(__('Could not add the task.', 'alphone'), addTaskResult.error))
		}
	}

	return (
		<form
			className={`godmin-form godmin-form--inline alphone-tasks__add${className === undefined ? '' : ` ${className}`}`}
			onSubmit={(event) => {
				event.preventDefault()
				void addTask()
			}}
		>
			<div className="godmin-form__row">
				<div className="godmin-form__grow">
					<ValidatedInputControl
						ref={attachTitleInput}
						label={__('Task title', 'alphone')}
						value={title}
						customValidity={titleValidity}
						onChange={(event) => setTitle(event.target.value)}
					/>
				</div>
				<InputControl
					label={__('Due date', 'alphone')}
					type="date"
					value={dueOn}
					onChange={(event) => setDueOnChoice({ shownDay, dueOn: event.target.value })}
				/>
				<InputControl
					label={__('Time', 'alphone')}
					type="time"
					value={dueTime}
					onChange={(event) => setDueTime(event.target.value)}
				/>
				<PrioritySelect value={priority} onChange={setPriority} />
			</div>
			<Button
				type="submit"
				disabled={title.trim() === '' || !isValidDate(dueOn) || isAddingTask}
				loading={isAddingTask}
			>
				{__('Add task', 'alphone')}
			</Button>
		</form>
	)
}
