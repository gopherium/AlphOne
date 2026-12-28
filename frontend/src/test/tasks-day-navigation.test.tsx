// SPDX-License-Identifier: AGPL-3.0-or-later

import { HttpResponse, graphql, server } from '@alphone/frontend-sdk/testing'
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test } from 'vitest'

import { buttonLinkClasses, compactClasses, renderAt } from './render'
import { callID, dayTasks, localDate, taskPage, taskRow, taskServer, today, tomorrow } from './tasksScreen'
import type { TaskRow } from './tasksScreen'

/** tooltipWait is how long a wait lasts for a tooltip to open. */
const tooltipWait = { timeout: 3000 }

let tasks: TaskRow[] = []
const { listedDates, serveDay } = taskServer(
	() => tasks,
	() => [],
)

beforeEach(() => {
	tasks = dayTasks()
	serveDay()
})

test('draws every header control compact, as a WordPress page header does', async () => {
	renderAt(`/tasks?date=${tomorrow}`)

	const addTaskLink = await screen.findByRole('link', { name: 'Add Task' })
	expect([...addTaskLink.classList]).toEqual(buttonLinkClasses('solid', 'compact'))
	for (const name of ['Previous day', 'Today', 'Next day']) {
		expect([...screen.getByRole('link', { name }).classList]).toEqual(expect.arrayContaining(compactClasses()))
	}
	for (const name of ['Previous day', 'Next day']) {
		expect(screen.getByRole('link', { name })).toHaveClass('alphone-tasks__day-navigation-link')
	}
})

test('names each day arrow in a tooltip while the pointer rests on it', async () => {
	renderAt(`/tasks?date=${tomorrow}`)

	const previousDayLink = await screen.findByRole('link', { name: 'Previous day' })
	await userEvent.hover(previousDayLink)
	expect(await screen.findByText('Previous day', {}, tooltipWait)).toBeVisible()

	const nextDayLink = screen.getByRole('link', { name: 'Next day' })
	await userEvent.unhover(previousDayLink)
	await userEvent.hover(nextDayLink)
	expect(await screen.findByText('Next day', {}, tooltipWait)).toBeVisible()
})

test('links each day arrow to the day before or after the day shown', async () => {
	renderAt(`/tasks?date=${tomorrow}`)

	await screen.findByRole('heading', { name: 'Tasks' })
	expect(screen.getByRole('link', { name: 'Previous day' })).toHaveAttribute('href', `/tasks?date=${today}`)
	expect(screen.getByRole('link', { name: 'Next day' })).toHaveAttribute('href', `/tasks?date=${localDate(2)}`)
	expect(screen.queryByRole('button', { name: 'Previous day' })).not.toBeInTheDocument()
})

test('lists the day named by the date search param', async () => {
	renderAt(`/tasks?date=${tomorrow}`)

	await screen.findByText('Call the supplier')
	expect(listedDates).toContain(tomorrow)
	expect(listedDates).not.toContain(today)
})

test('falls back to today when the date search param is unusable', async () => {
	renderAt('/tasks?date=not-a-date')

	await screen.findByText('Call the supplier')
	expect(listedDates).toContain(today)
})

test('walks to the next and previous day', async () => {
	server.use(
		graphql.query('DayTasks', ({ variables }) =>
			HttpResponse.json({
				data: {
					tasks: variables.status === 'open'
						? taskPage([taskRow(callID, `Work due ${String(variables.date)}`)])
						: taskPage([]),
				},
			}),
		),
	)
	renderAt(`/tasks?date=${tomorrow}`)
	await screen.findByText(`Work due ${tomorrow}`)

	await userEvent.click(screen.getByRole('link', { name: 'Next day' }))

	expect(await screen.findByText(`Work due ${localDate(2)}`)).toBeInTheDocument()

	await userEvent.click(screen.getByRole('link', { name: 'Previous day' }))

	expect(await screen.findByText(`Work due ${tomorrow}`)).toBeInTheDocument()
})

test('offers a way back to today only when looking at another day', async () => {
	renderAt('/tasks')
	await screen.findByText('Call the supplier')

	const todayButton = screen.getByRole('button', { name: 'Today' })
	expect(todayButton).toHaveAttribute('aria-disabled', 'true')
	expect([...todayButton.classList]).toEqual(expect.arrayContaining(compactClasses()))
	expect(screen.queryByRole('link', { name: 'Today' })).not.toBeInTheDocument()
	await userEvent.click(todayButton)
	act(() => screen.getByRole('link', { name: 'Previous day' }).focus())
	await userEvent.tab()
	expect(todayButton).toHaveFocus()
	await userEvent.keyboard('{Enter}')
	expect(screen.getByRole('link', { name: 'Next day' })).toHaveAttribute('href', `/tasks?date=${tomorrow}`)

	await userEvent.click(screen.getByRole('link', { name: 'Next day' }))
	await waitFor(() => expect(listedDates).toContain(tomorrow))
	const todayLink = await screen.findByRole('link', { name: 'Today' })
	expect(screen.queryByRole('button', { name: 'Today' })).not.toBeInTheDocument()
	await userEvent.click(todayLink)

	expect(await screen.findByRole('button', { name: 'Today' })).toHaveAttribute('aria-disabled', 'true')
	expect(screen.queryByRole('link', { name: 'Today' })).not.toBeInTheDocument()
})
