// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, test } from '@playwright/test'
import type { Locator } from '@playwright/test'

/** The most two lined up edges may differ by, in pixels. */
const lineUpTolerance = 2

/** Box is the part of a bounding box the layout checks read. */
type Box = { x: number; y: number; height: number }

/**
 * Returns where a control sits on the page.
 * @param control - The control to read.
 * @returns Its box.
 */
async function boxOf(control: Locator): Promise<Box> {
	const box = await control.boundingBox()
	expect(box).not.toBeNull()
	return box as Box
}

for (const width of [1920, 1280]) {
	test(
		`keeps the fields of a form row level while a message shows under one, with Add task under the row at ${width}`,
		async ({ page }) => {
			await page.setViewportSize({ width, height: 900 })
			await page.goto('/tasks?date=2030-01-01')
			await page.route('**/api/graphql', async (route) => {
				if (route.request().postData()?.includes('CreateTask')) {
					await route.fulfill({
						json: {
							data: null,
							errors: [{ message: 'task: empty title', extensions: { code: 'VALIDATION', reason: 'task_title_required' } }],
						},
					})
					return
				}
				await route.continue()
			})

			const titleField = page.getByLabel('Task title', { exact: true })
			const addTaskButton = page.getByRole('button', { name: 'Add task' })
			const titleBoxBeforeAdd = await boxOf(titleField)
			await titleField.fill('Call Maria Perez')
			await addTaskButton.click()

			const message = page.locator('form').getByText('A task needs a title.')
			await expect(message).toBeVisible()
			await expect(titleField).toBeFocused()
			const titleBox = await boxOf(titleField)
			expect(titleBox.y).toBeCloseTo(titleBoxBeforeAdd.y, 0)
			const messageBox = await boxOf(message)
			expect(messageBox.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height)
			expect(Math.abs(messageBox.x - titleBox.x)).toBeLessThanOrEqual(lineUpTolerance)
			const otherFields = [
				page.getByLabel('Due date', { exact: true }),
				page.getByLabel('Time', { exact: true }),
				page.getByRole('combobox', { name: 'Priority' }),
			]
			for (const control of otherFields) {
				expect(Math.abs((await boxOf(control)).y - titleBox.y)).toBeLessThanOrEqual(lineUpTolerance)
			}
			const formRowBox = await boxOf(page.locator('.alphone-tasks__add .godmin-form__row'))
			expect((await boxOf(addTaskButton)).y).toBeGreaterThanOrEqual(formRowBox.y + formRowBox.height)
		},
	)
}
