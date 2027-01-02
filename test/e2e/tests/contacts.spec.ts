// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

/**
 * Watches the page from now on for a question drawn, however briefly.
 * @param page - The page to watch.
 * @returns What tells whether a question has shown since the watch began.
 */
async function watchForQuestion(page: Page): Promise<() => Promise<boolean>> {
	const questionStateHandle = await page.evaluateHandle(() => {
		const questionSelector = '[role="alertdialog"]'
		const questionState = { hasQuestionShown: false }
		const questionObserver = new MutationObserver((changes) => {
			const addedElements = changes.flatMap(({ addedNodes }) => [...addedNodes]).filter((node) => node instanceof Element)
			questionState.hasQuestionShown ||= addedElements.some(
				(element) => element.matches(questionSelector) || element.querySelector(questionSelector) !== null,
			)
		})
		questionObserver.observe(document.body, { childList: true, subtree: true })
		return questionState
	})
	return () => questionStateHandle.evaluate((questionState) => questionState.hasQuestionShown)
}

test('creates a contact, adds and removes an identity, searches, and renames it', async ({
	page,
}) => {
	const stamp = Date.now()
	const name = `Customer ${stamp}`
	const newName = `Customer ${stamp} Ltd`
	const email = `user${stamp}@example.com`

	await page.goto('/')
	await page.getByRole('link', { name: 'Contacts' }).click()
	await expect(page.getByRole('heading', { name: 'Contacts' })).toBeVisible()

	await page.getByRole('link', { name: 'Add Contact' }).first().click()
	await page.getByRole('textbox', { name: 'Name' }).fill(name)
	await page.getByRole('button', { name: 'Create contact' }).click()
	await expect(page.getByRole('heading', { name })).toBeVisible()

	await expect(page.getByText('No identities yet.')).toBeVisible()
	await page.getByLabel('Value', { exact: true }).fill(email)
	await page.getByLabel('Label', { exact: true }).fill('Work')
	await page.getByRole('button', { name: 'Add identity' }).click()
	await expect(page.getByText(`Email: ${email} (Work)`)).toBeVisible()

	await page.getByRole('button', { name: `Remove ${email}` }).click()
	const removeDialog = page.getByRole('alertdialog', { name: `Remove ${email}?` })
	await removeDialog.getByRole('button', { name: 'Remove', exact: true }).click()
	await expect(removeDialog).toBeHidden()
	await expect(page.getByText('No identities yet.')).toBeVisible()
	await expect(page.getByRole('combobox', { name: 'Channel' })).toBeFocused()

	const menu = page.getByRole('navigation', { name: 'Admin' })
	await menu.getByRole('link', { name: 'Contacts' }).click()
	await page.getByRole('searchbox', { name: 'Search contacts…' }).fill(String(stamp))
	await page.getByRole('link', { name }).first().click()
	await expect(page.getByRole('heading', { name })).toBeVisible()

	await page.getByLabel('Name (Required)', { exact: true }).fill(newName)
	await page.getByRole('button', { name: 'Save changes', exact: true }).click()
	await expect(page.locator('.godmin-toasts').getByText('Name updated.')).toBeVisible()
	await expect(page.getByRole('heading', { name: newName })).toBeVisible()

	await menu.getByRole('link', { name: 'Contacts' }).click()
	await page.getByRole('searchbox', { name: 'Search contacts…' }).fill(String(stamp))
	await expect(page.getByRole('row').filter({ hasText: newName })).toHaveCount(1)
})

test('saves a contact name with Enter and leaves the focus in the field', async ({ page }) => {
	const stamp = Date.now()
	const name = `Client ${stamp}`
	const newName = `Client ${stamp} renamed`

	await page.goto('/contacts/new')
	await page.getByLabel('Name').fill(name)
	await page.getByRole('button', { name: 'Create contact' }).click()
	await expect(page.getByRole('heading', { name })).toBeVisible()

	const nameField = page.getByLabel('Name (Required)', { exact: true })
	await nameField.fill(newName)
	await nameField.press('Enter')

	await expect(page.locator('.godmin-toasts').getByText('Name updated.')).toBeVisible()
	await expect(nameField).toBeFocused()

	await page.reload()
	await expect(page.getByRole('heading', { name: newName })).toBeVisible()
})

test('sends one rename for Enter, none for a clean or blank name and none more while it saves', async ({ page }) => {
	const stamp = Date.now()
	const name = `Client ${stamp}`
	let renameCount = 0

	await page.goto('/contacts/new')
	await page.getByLabel('Name').fill(name)
	await page.getByRole('button', { name: 'Create contact' }).click()
	await expect(page.getByRole('heading', { name })).toBeVisible()
	await page.route('**/api/graphql', async (route) => {
		if (route.request().postData()?.includes('RenameContact')) {
			renameCount += 1
			await new Promise((resolve) => setTimeout(resolve, 300))
		}
		await route.continue()
	})

	const nameField = page.getByLabel('Name (Required)', { exact: true })
	await nameField.press('Enter')
	await nameField.fill('')
	await nameField.press('Enter')
	await nameField.fill(`${name} renamed`)
	await nameField.press('Enter')
	await nameField.press('Enter')

	await expect(page.locator('.godmin-toasts').getByText('Name updated.')).toBeVisible()
	expect(renameCount).toBe(1)
})

test('leaves the focus in the name field when Try again is pressed on a blank name', async ({ page }) => {
	const stamp = Date.now()
	const name = `Client ${stamp}`
	let renameCount = 0

	await page.goto('/contacts/new')
	await page.getByLabel('Name').fill(name)
	await page.getByRole('button', { name: 'Create contact' }).click()
	await expect(page.getByRole('heading', { name })).toBeVisible()
	await page.route('**/api/graphql', async (route) => {
		if (route.request().postData()?.includes('RenameContact')) {
			renameCount += 1
			await route.fulfill({ json: { data: null, errors: [{ message: 'bad gateway' }] } })
			return
		}
		await route.continue()
	})

	const nameField = page.getByLabel('Name (Required)', { exact: true })
	await nameField.fill(`${name} renamed`)
	await page.getByRole('button', { name: 'Save changes', exact: true }).click()
	const tryAgainButton = page.getByRole('button', { name: 'Try again', exact: true })
	await expect(tryAgainButton).toBeVisible()
	await nameField.fill('')
	await tryAgainButton.click()

	await expect(nameField).toBeFocused()
	await expect(nameField).toHaveAccessibleDescription('A contact needs a name.')
	expect(renameCount).toBe(1)
})

test('warns before a reload throws away an unsaved name', async ({ page }) => {
	const stamp = Date.now()
	const name = `Client ${stamp}`
	const newName = `Client ${stamp} again`

	await page.goto('/contacts/new')
	await page.getByLabel('Name').fill(name)
	await page.getByRole('button', { name: 'Create contact' }).click()
	await expect(page.getByRole('heading', { name })).toBeVisible()

	const nameField = page.getByLabel('Name (Required)', { exact: true })
	await nameField.click()
	await nameField.fill(newName)
	await expect(page.getByRole('heading', { name: newName })).toBeVisible()

	let dialogType = ''
	page.once('dialog', (dialog) => {
		dialogType = dialog.type()
		void dialog.accept()
	})
	await page.reload()

	expect(dialogType).toBe('beforeunload')
	await expect(nameField).toHaveValue(name)
})

test('leaves for the contacts without a question when the breadcrumb is pressed while the rename runs', async ({
	page,
}) => {
	const stamp = Date.now()
	const name = `Client ${stamp}`
	let releaseRename = () => {}
	const renameAnswerGate = new Promise<void>((resolve) => {
		releaseRename = resolve
	})

	await page.goto('/contacts/new')
	await page.getByLabel('Name').fill(name)
	await page.getByRole('button', { name: 'Create contact' }).click()
	await expect(page.getByRole('heading', { name })).toBeVisible()
	await page.route('**/api/graphql', async (route) => {
		if (route.request().postData()?.includes('RenameContact')) {
			await renameAnswerGate
		}
		await route.continue()
	})
	const hasQuestionShown = await watchForQuestion(page)

	await page.getByLabel('Name (Required)', { exact: true }).fill(`${name} renamed`)
	const saveButton = page.getByRole('button', { name: 'Save changes', exact: true })
	await saveButton.click()
	await expect(saveButton).toHaveAttribute('aria-disabled', 'true')
	await page.getByRole('navigation', { name: 'Breadcrumbs' }).getByRole('link', { name: 'Contacts' }).click()
	releaseRename()

	await expect(page.getByRole('heading', { name: 'Contacts' })).toBeVisible()
	await expect(page).toHaveURL(/\/contacts(\?.*)?$/)
	expect(await hasQuestionShown()).toBe(false)
})

test('renames a contact from its row in a dialog that hands the Name field the focus', async ({ page }) => {
	const stamp = Date.now()
	const name = `Client ${stamp}`
	const newName = `Client ${stamp} again`

	await page.goto('/contacts/new')
	await page.getByLabel('Name').fill(name)
	await page.getByRole('button', { name: 'Create contact' }).click()
	await expect(page.getByRole('heading', { name })).toBeVisible()

	await page.getByRole('navigation', { name: 'Admin' }).getByRole('link', { name: 'Contacts' }).click()
	await page.getByRole('searchbox', { name: 'Search contacts…' }).fill(String(stamp))
	const row = page.getByRole('row').filter({ hasText: name })
	await row.getByRole('button', { name: 'Actions' }).click()
	await page.getByRole('menuitem', { name: 'Rename', exact: true }).click()

	const dialog = page.getByRole('dialog', { name: 'Rename' })
	const nameField = dialog.getByRole('textbox', { name: 'Name' })
	await expect(nameField).toBeFocused()
	await nameField.fill(newName)
	await dialog.getByRole('button', { name: 'Save', exact: true }).click()

	await expect(dialog).toBeHidden()
	await expect(page.locator('.godmin-toasts').getByText('Name updated.')).toBeVisible()
	await expect(page.getByRole('row').filter({ hasText: newName })).toHaveCount(1)
})
