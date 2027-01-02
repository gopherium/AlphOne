// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, test as setup } from '@playwright/test'

import { accountButton } from '../account'
import { authFile, credentials } from '../env'

setup('logs in and stores the session', async ({ page }) => {
	await page.goto('/')

	await page.getByLabel('Email').fill(credentials.email)
	await page.getByLabel('Password').fill(credentials.password)
	await page.getByRole('button', { name: 'Log in' }).click()

	await expect(page.getByRole('heading', { name: 'Tasks' })).toBeVisible()
	await expect(accountButton(page)).toBeVisible()

	await page.context().storageState({ path: authFile })
})
