// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, test } from '@playwright/test'

test('an empty state sits centered in the canvas', async ({ page }) => {
	await page.goto('/tasks?date=2030-01-01')
	await expect(page.getByText('Nothing due today')).toBeVisible()

	const geometry = await page.evaluate(() => {
		const canvas = document.querySelector('.godmin-layout__canvas')
		const emptyState = document.querySelector('.godmin-empty')
		if (canvas === null || emptyState === null) {
			throw new Error('the screen rendered no canvas or no empty state')
		}
		const canvasStyle = getComputedStyle(canvas)
		const canvasBox = canvas.getBoundingClientRect()
		const contentLeft = canvasBox.left + parseFloat(canvasStyle.paddingLeft)
		const contentRight = canvasBox.right - parseFloat(canvasStyle.paddingRight)
		const emptyStateBox = emptyState.getBoundingClientRect()
		return {
			canvasCenter: (contentLeft + contentRight) / 2,
			emptyStateCenter: emptyStateBox.left + emptyStateBox.width / 2,
		}
	})

	expect(geometry.emptyStateCenter).toBeCloseTo(geometry.canvasCenter, 0)
})
