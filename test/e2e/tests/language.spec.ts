// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, test } from '@playwright/test'

import { provisionUser } from '../provision'

import { credentials } from '../env'

test.use({ storageState: { cookies: [], origins: [] } })

/** reader is the second account, so the shared one keeps reading English. */
const reader = {
	email: `e2e-reader-${Date.now()}@example.com`,
	name: 'Maria Perez',
	password: 'correct horse battery',
}

test('reads the interface in the language the reader chose', async ({ page, browser }) => {
	await page.goto('/')
	await page.getByLabel('Email').fill(credentials.email)
	await page.getByLabel('Password').fill(credentials.password)
	await page.getByRole('button', { name: 'Log in' }).click()
	await expect(page.getByRole('heading', { name: 'Tasks' })).toBeVisible()

	await provisionUser(page, browser, reader)
	await expect(page.getByText(reader.email)).toBeVisible()

	const readerContext = await browser.newContext({ storageState: { cookies: [], origins: [] } })
	const readerPage = await readerContext.newPage()
	await readerPage.goto('/')
	await readerPage.getByLabel('Email').fill(reader.email)
	await readerPage.getByLabel('Password').fill(reader.password)
	await readerPage.getByRole('button', { name: 'Log in' }).click()
	await expect(readerPage.getByRole('heading', { name: 'Tasks' })).toBeVisible()

	await readerPage.goto('/language')
	await readerPage.getByRole('combobox', { name: 'Language' }).click()
	await readerPage.getByRole('option', { name: 'es-ES' }).click()
	await readerPage.getByRole('button', { name: 'Save changes' }).click()
	await expect(readerPage.getByText('The language changes when the page next loads.')).toBeVisible()

	await readerPage.reload()

	await expect(readerPage.getByRole('heading', { level: 1, name: 'Idioma' })).toBeVisible()
	await expect(readerPage.getByRole('button', { name: 'Guardar cambios' })).toBeVisible()
	await expect(readerPage.getByRole('navigation', { name: 'Administración' })).toBeVisible()

	await expect(page.getByRole('navigation', { name: 'Admin' })).toBeVisible()
	await readerContext.close()
})
