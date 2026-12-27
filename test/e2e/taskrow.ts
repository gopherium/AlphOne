// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from '@playwright/test'
import type { Locator } from '@playwright/test'

/** TaskRowPlacement says where the due date and Postpone of a task row sit, and how much of the row its title takes. */
export type TaskRowPlacement = {
	isDueOnTitleLine: boolean
	isPostponeOnTitleLine: boolean
	isDueLevelWithPostpone: boolean
	titleShare: number
}

/**
 * Measures where the due date and Postpone of a task row sit against its title.
 * @param row - The task row.
 * @returns The placement, false for a part the row does not show.
 */
export async function taskRowPlacement(row: Locator): Promise<TaskRowPlacement> {
	await expect(row.getByRole('button', { name: 'Postpone', exact: true })).toBeVisible()
	return row.evaluate((node) => {
		const boxOf = (selector: string) => node.querySelector(selector)?.getBoundingClientRect() ?? new DOMRect()
		const middleOf = (box: DOMRect) => (box.height > 0 ? box.top + box.height / 2 : Number.NaN)
		const titleBox = boxOf('.alphone-tasks__title')
		const dueMiddle = middleOf(boxOf('.alphone-tasks__due'))
		const postponeMiddle = middleOf(boxOf('.alphone-tasks__push'))
		const isOnTitleLine = (middle: number) => middle > titleBox.top && middle < titleBox.bottom
		return {
			isDueOnTitleLine: isOnTitleLine(dueMiddle),
			isPostponeOnTitleLine: isOnTitleLine(postponeMiddle),
			isDueLevelWithPostpone: Math.abs(dueMiddle - postponeMiddle) <= 1,
			titleShare: titleBox.width / node.getBoundingClientRect().width,
		}
	})
}
