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
 * Renders the form adding a task, its fields on one row and Add task under it, from the given day at normal priority.
 * @returns The quick add form.
 */
export function QuickAddForm({
	day,
	contactId,
	className,
	viewDay,
}: {
	day: string
	contactId?: string
	className?: string
	viewDay?: (date: string) => void
}) {
	const graph = useGraph()
	const toaster = useToaster()
	const titleInputRef = useRef<HTMLInputElement>(null)
	const [title, setTitle] = useState('')
	const [dueOnChoice, setDueOnChoice] = useState<{ day: string; date: string } | null>(null)
	const [dueTime, setDueTime] = useState('')
	const [priority, setPriority] = useState(0)
	const [{ fetching: isAdding }, runAdd] = useGraphMutation(createTaskMutation)
	const rejectedTitle = useRejectedField(title)
	const { ref: titleFieldRef, validity: titleValidity } = rejectedTitle
	const attachTitleInput = useCallback((element: HTMLInputElement | null) => {
		titleInputRef.current = element
		titleFieldRef(element)
	}, [titleFieldRef])
	const shownDayRef = useRef(day)
	useLayoutEffect(() => {
		shownDayRef.current = day
	})
	const dueOn = dueOnChoice !== null && dueOnChoice.day === day ? dueOnChoice.date : day
	const addTask = async () => {
		const addResult = await runAdd({ input: { title, dueOn, ...timeInput(dueTime), priority, contactId } })
		if (addResult.data) {
			setTitle((typedTitle) => (typedTitle === title ? '' : typedTitle))
			setDueOnChoice(null)
			setDueTime('')
			setPriority(0)
			if (viewDay === undefined || dueOn === shownDayRef.current) {
				toaster.show(__('Task added.', 'alphone'))
			} else {
				toaster.show(addedMessage(dueOn), { label: _x('View', 'toast action', 'alphone'), onAct: () => viewDay(dueOn) })
			}
			graph.refetch(taskListReads)
			titleInputRef.current?.focus()
		} else if (!rejectedTitle.reject(titleRejectionMessage(addResult.error), title)) {
			toaster.show(writeFailure(__('Could not add the task.', 'alphone'), addResult.error))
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
					onChange={(event) => setDueOnChoice({ day, date: event.target.value })}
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
				disabled={title.trim() === '' || !isValidDate(dueOn) || isAdding}
				loading={isAdding}
			>
				{__('Add task', 'alphone')}
			</Button>
		</form>
	)
}
