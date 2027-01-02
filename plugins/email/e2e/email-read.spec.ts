// SPDX-License-Identifier: AGPL-3.0-or-later

import { readFileSync } from 'node:fs'

import { expect, test } from '@playwright/test'
import type { APIRequestContext, Locator, Page } from '@playwright/test'

import { ingest, knowSender, mailboxAddress, minutesAgo, threadIdOf } from '../../../test/e2e/ingest'

/** quoteFile is the PDF the workspace sends in the second mail of a fed thread. */
const quoteFile = {
	name: 'quote.pdf',
	mediaType: 'application/pdf',
	content: Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n'),
}

/** lampPicture is the picture of one pixel the contact sends in the newest mail of a fed thread. */
const lampPicture = {
	name: 'lamp.png',
	mediaType: 'image/png',
	content: Buffer.from(
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
		'base64',
	),
}

/** FedThread is a thread of three mails with one contact. */
type FedThread = { contactId: string; sender: { name: string; email: string }; subject: string }

/**
 * Feeds a question, the workspace's reply with a PDF and the contact's next question with a picture as one thread.
 * @param request - The Playwright request context carrying the credential.
 * @returns The thread's contact and subject.
 */
async function feedQuoteThread(request: APIRequestContext): Promise<FedThread> {
	const stamp = Date.now()
	const sender = { name: `Maria Perez ${stamp}`, email: `maria.perez.${stamp}@example.com` }
	const subject = `Quote for a lamp ${stamp}`
	const questionMessageId = `quote.${stamp}@example.com`
	const contactId = await knowSender(request, sender)
	const ingestResults = [
		ingest({
			from: sender,
			subject,
			id: questionMessageId,
			receivedAt: minutesAgo(3),
			body: ['Could you send me a quote?'],
		}),
		ingest(
			{
				from: { name: 'Info', email: mailboxAddress },
				to: sender,
				subject: `Re: ${subject}`,
				id: `quote-sent.${stamp}@example.com`,
				receivedAt: minutesAgo(2),
				inReplyTo: questionMessageId,
				body: ['Here is the quote.'],
				files: [quoteFile],
			},
			{ isSentCopy: true },
		),
		ingest({
			from: sender,
			subject: `Re: ${subject}`,
			id: `quote-model.${stamp}@example.com`,
			receivedAt: minutesAgo(1),
			inReplyTo: questionMessageId,
			body: ['Is it this model?'],
			files: [lampPicture],
		}),
	]
	expect(ingestResults).toEqual(['stored', 'stored', 'stored'])
	return { contactId, sender, subject }
}

/**
 * Returns the buttons of the cards a thread page shows, from the oldest mail to the newest.
 * @param page - The page showing the thread.
 * @returns The buttons.
 */
function cardButtons(page: Page): Locator {
	return page.getByRole('heading', { level: 2 }).getByRole('button')
}

/**
 * Presses a link that downloads a file and reads what it gives.
 * @param page - The page showing the link.
 * @param linkName - The accessible name of the link.
 * @returns The name and the bytes of the file.
 */
async function downloadThrough(page: Page, linkName: string): Promise<{ name: string; content: Buffer }> {
	const downloadEvent = page.waitForEvent('download')
	await page.getByRole('link', { name: linkName, exact: true }).click()
	const download = await downloadEvent
	return { name: download.suggestedFilename(), content: readFileSync(await download.path()) }
}

test('a thread opens from the inbox on its newest mail, and the keyboard opens and closes the older ones', async ({
	page,
	request,
}) => {
	const { sender, subject } = await feedQuoteThread(request)
	await page.goto('/email')

	const row = page.getByRole('group', { name: 'Inbox' }).getByRole('row').filter({ hasText: subject })
	await row.getByRole('link', { name: sender.name }).last().click()

	await expect(page.getByRole('heading', { level: 1, name: subject })).toBeVisible()
	await expect(cardButtons(page)).toHaveCount(2)
	await expect(cardButtons(page).first()).toHaveAttribute('aria-expanded', 'false')
	await expect(cardButtons(page).last()).toHaveAttribute('aria-expanded', 'true')
	await expect(page.getByText('Is it this model?', { exact: true })).toBeVisible()

	await page.getByRole('button', { name: '1 older message', exact: true }).press('Enter')

	await expect(cardButtons(page)).toHaveCount(3)
	const replyCard = cardButtons(page).nth(1)
	await expect(replyCard).toBeFocused()
	await expect(replyCard).toHaveAccessibleName(/^Info/)
	await expect(replyCard).toHaveAccessibleDescription('Sent Here is the quote.')

	await page.keyboard.press('Enter')
	await expect(page.getByRole('link', { name: 'quote.pdf' })).toBeVisible()
	await page.keyboard.press('Space')
	await expect(replyCard).toHaveAttribute('aria-expanded', 'false')
	await expect(page.getByRole('link', { name: 'quote.pdf' })).toBeHidden()
})

test('the files of a thread download under their own names with the bytes their mails brought', async ({
	page,
	request,
}) => {
	const { subject } = await feedQuoteThread(request)
	await page.goto(`/email/threads/${await threadIdOf(request, subject)}`)
	await page.getByRole('button', { name: '1 older message', exact: true }).click()
	await cardButtons(page).nth(1).click()

	expect(await downloadThrough(page, 'Download “quote.pdf”')).toEqual({
		name: quoteFile.name,
		content: quoteFile.content,
	})
	expect(await downloadThrough(page, 'Download “lamp.png”')).toEqual({
		name: lampPicture.name,
		content: lampPicture.content,
	})
})

test('a mail longer than the server keeps says so and gives its original', async ({ page, request }) => {
	const stamp = Date.now()
	const sender = { name: `Maria Perez ${stamp}`, email: `maria.perez.${stamp}@example.com` }
	const subject = `List of lamps ${stamp}`
	await knowSender(request, sender)
	expect(
		ingest(
			{
				from: sender,
				subject,
				id: `list.${stamp}@example.com`,
				receivedAt: minutesAgo(0),
				body: ['Two wicker lamps and a shade.'],
			},
			{ bodyMaxBytes: 16 },
		),
	).toBe('stored')

	await page.goto(`/email/threads/${await threadIdOf(request, subject)}`)

	await expect(page.getByText('This email is too long to show in full.')).toBeVisible()
	await expect(page.getByText('Two wicker lamps', { exact: true })).toBeVisible()
	const original = await downloadThrough(page, 'Download the original')
	expect(original.name).toMatch(/\.eml$/)
	expect(original.content.toString('utf8')).toContain('Two wicker lamps and a shade.')
})

test('a contact lists its mail and opens one of them in its thread', async ({ page, request }) => {
	const { contactId, subject } = await feedQuoteThread(request)
	await page.goto(`/contacts/${contactId}`)

	const items = page.getByRole('list', { name: 'Email' }).getByRole('listitem')
	await expect(items).toHaveCount(3)
	await expect(items.nth(1).getByText('Sent', { exact: true })).toBeVisible()
	await expect(items.nth(1).getByRole('link')).toHaveCSS('font-size', '13px')
	await items.nth(1).getByRole('link', { name: `Re: ${subject}` }).click()

	await expect(page.getByRole('heading', { level: 1, name: subject })).toBeVisible()
	await expect(cardButtons(page)).toHaveCount(3)
	await expect(cardButtons(page).nth(1)).toBeFocused()
	await expect(page.getByText('Here is the quote.', { exact: true })).toBeVisible()
})

test('an address no thread holds says so and leads back to the inbox', async ({ page, request }) => {
	await feedQuoteThread(request)
	await page.goto('/email/threads/0198c000-0000-7000-8000-00000000ffff')

	await expect(page.getByText('This thread could not be found')).toBeVisible()
	await page.getByRole('navigation', { name: 'Breadcrumbs' }).getByRole('link', { name: 'Email' }).click()

	await expect(page.getByRole('heading', { level: 1, name: 'Email', exact: true })).toBeVisible()
	await expect(page).toHaveURL(/\/email$/)
})
