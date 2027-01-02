// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Locator, Page } from '@playwright/test'

/**
 * Returns the button of the admin bar that opens the Account menu, there only while somebody is signed in.
 * @param page - The page showing the admin.
 * @returns The button.
 */
export function accountButton(page: Page): Locator {
	return page.getByRole('button', { name: 'Account', exact: true })
}

/**
 * Signs out from the Account menu.
 * @param page - The page showing the admin.
 */
export async function logOut(page: Page): Promise<void> {
	await accountButton(page).click()
	await page.getByRole('menuitem', { name: 'Log out' }).click()
}
