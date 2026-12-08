// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	Button,
	ButtonLink,
	Collapsible,
	Icon,
	IconButton,
	ListEmpty,
	LoadingScreen,
	LoadMore,
	ErrorNotice,
	PageScreen,
	SectionTitle,
	Stack,
	Tooltip,
	__,
	chevronDown,
	chevronLeft,
	chevronRight,
	formatNumber,
	inbox,
	sprintf,
} from '@alphone/frontend-sdk'
import { useConnection } from '@alphone/frontend-sdk'
import type { ConnectionResult } from '@alphone/frontend-sdk'
import { Link, useNavigate } from '@tanstack/react-router'
import type { ComponentProps } from 'react'

import { formatDay, shiftDate } from './format'
import { dayTasksQuery, overdueTasksQuery } from './operations'
import { QuickAddForm } from './QuickAddForm'
import { TaskList } from './TaskList'
import type { ListedTask, RowControls } from './TaskList'
import { useRowControls } from './useRowControls'

const tasksPageSize = 50

/**
 * Renders a day of tasks with its overdue work, quick add field, and done
 * group.
 * @returns The tasks screen.
 */
export function TasksScreen({ date, today }: { date: string; today: string }) {
	const tasks = useConnection({
		query: dayTasksQuery,
		variables: { date, status: 'open', first: tasksPageSize },
		select: (data) => data.tasks,
	})
	const done = useConnection({
		query: dayTasksQuery,
		variables: { date, status: 'done', first: tasksPageSize },
		select: (data) => data.tasks,
	})
	const overdue = useConnection({
		query: overdueTasksQuery,
		variables: { dueBefore: today, status: 'open', first: tasksPageSize },
		select: (data) => data.tasks,
		pause: date !== today,
	})
	const controls = useRowControls(today)
	const navigate = useNavigate()

	return (
		<PageScreen
			title={__('Tasks', 'alphone')}
			headingLevel={2}
			subtitle={formatDay(date)}
			actions={
				<>
					<DayNavigation date={date} today={today} />
					<ButtonLink variant="solid" size="compact" render={<Link to="/tasks/new" search={{ date }} />}>
						{__('New task', 'alphone')}
					</ButtonLink>
				</>
			}
		>
			{date === today ? <OverdueSection tasks={overdue} controls={controls} /> : null}
			<QuickAddForm day={date} viewDay={(day) => void navigate({ to: '/tasks', search: { date: day } })} />
			<TaskSections tasks={tasks} done={done} controls={controls} />
		</PageScreen>
	)
}

/**
 * Renders the controls that move between days.
 * @returns The day navigation.
 */
function DayNavigation({ date, today }: { date: string; today: string }) {
	return (
		<Stack direction="row" gap="xs" align="center">
			<DayArrowLink day={shiftDate(date, -1)} icon={chevronLeft} label={__('Previous day', 'alphone')} />
			{date === today ? null : (
				<ButtonLink
					variant="minimal"
					tone="neutral"
					size="compact"
					render={<Link to="/tasks" search={{ date: today }} />}
				>
					{__('Today', 'alphone')}
				</ButtonLink>
			)}
			<DayArrowLink day={shiftDate(date, 1)} icon={chevronRight} label={__('Next day', 'alphone')} />
		</Stack>
	)
}

/**
 * Renders an icon-only link to a day, with its label in a tooltip.
 * @returns The day arrow link.
 */
function DayArrowLink({
	day,
	icon,
	label,
}: {
	day: string
	icon: ComponentProps<typeof ButtonLink.Icon>['icon']
	label: string
}) {
	return (
		<Tooltip.Root>
			<Tooltip.Trigger
				render={
					<ButtonLink
						className="alphone-tasks__day-navigation-link"
						variant="minimal"
						tone="neutral"
						size="compact"
						aria-label={label}
						render={<Link to="/tasks" search={{ date: day }} />}
					>
						<ButtonLink.Icon icon={icon} />
					</ButtonLink>
				}
			/>
			<Tooltip.Popup>{label}</Tooltip.Popup>
		</Tooltip.Root>
	)
}

/**
 * Renders the open tasks left over from earlier days.
 * @returns The overdue section.
 */
function OverdueSection({
	tasks,
	controls,
}: {
	tasks: ConnectionResult<ListedTask>
	controls: RowControls
}) {
	if (tasks.isError) {
		return (
			<ErrorNotice>{__('Overdue tasks could not be loaded.', 'alphone')}</ErrorNotice>
		)
	}
	const rows = tasks.rows
	if (rows.length === 0) {
		return null
	}
	return (
		<Stack direction="column" gap="sm" className="alphone-tasks__overdue">
			<SectionTitle>{__('Overdue', 'alphone')}</SectionTitle>
			<TaskList label={__('Overdue tasks', 'alphone')} tasks={rows} controls={controls} showDueDate />
			<LoadMore query={tasks}>{__('Load more overdue', 'alphone')}</LoadMore>
		</Stack>
	)
}

/**
 * Renders the loading, error, and loaded states of the day's tasks.
 * @returns The task sections.
 */
function TaskSections({
	tasks,
	done,
	controls,
}: {
	tasks: ConnectionResult<ListedTask>
	done: ConnectionResult<ListedTask>
	controls: RowControls
}) {
	if (tasks.isPending) {
		return <LoadingScreen label={__('Loading tasks…', 'alphone')} />
	}
	if (tasks.isError) {
		return (
			<ErrorNotice>{__('Tasks could not be loaded.', 'alphone')}</ErrorNotice>
		)
	}
	const open = tasks.rows
	return (
		<Stack direction="column" gap="lg">
			{open.length === 0 ? (
				<ListEmpty
					icon={inbox}
					title={__('Nothing due today', 'alphone')}
					description={__('Add a task above, or open a contact and create one from their page.', 'alphone')}
				/>
			) : (
				<TaskList label={__('Open tasks', 'alphone')} tasks={open} controls={controls} />
			)}
			<LoadMore query={tasks}>{__('Load more', 'alphone')}</LoadMore>
			<DoneGroup tasks={done} controls={controls} />
		</Stack>
	)
}

/**
 * Renders the collapsible group of tasks completed on the day.
 * @returns The done group.
 */
function DoneGroup({
	tasks,
	controls,
}: {
	tasks: ConnectionResult<ListedTask>
	controls: RowControls
}) {
	if (tasks.isError) {
		return null
	}
	const rows = tasks.rows
	if (rows.length === 0) {
		return null
	}
	return (
		<Collapsible.Root>
			<Collapsible.Trigger
				render={
					<Button variant="minimal" tone="neutral" size="compact" className="alphone-tasks__done-toggle">
						{sprintf(__('Done (%(count)s)', 'alphone'), {
							count: `${formatNumber(rows.length)}${tasks.hasNextPage ? '+' : ''}`,
						})}
						<Icon icon={chevronDown} className="alphone-tasks__done-chevron" aria-hidden="true" />
					</Button>
				}
			/>
			<Collapsible.Panel>
				<Stack direction="column" gap="sm">
					<TaskList label={__('Done tasks', 'alphone')} tasks={rows} controls={controls} />
					<LoadMore query={tasks}>{__('Load more done', 'alphone')}</LoadMore>
				</Stack>
			</Collapsible.Panel>
		</Collapsible.Root>
	)
}
