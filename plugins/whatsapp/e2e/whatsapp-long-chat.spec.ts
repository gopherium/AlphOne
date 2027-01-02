// SPDX-License-Identifier: AGPL-3.0-or-later

import { type APIRequestContext, expect, test } from '@playwright/test'

import { sign } from '../../../test/e2e/inbound'

/** chatLength is how many messages the chat holds, past the default page of 50. */
const chatLength = 60

/**
 * Builds one webhook body carrying a whole chat from one sender, a second apart, oldest first.
 * @param waId - The sender's WhatsApp id.
 * @param name - The sender's profile name.
 * @param count - How many messages the chat holds.
 * @returns The serialized webhook body.
 */
function longChatPayload(waId: string, name: string, count: number): string {
	const start = Math.floor(Date.now() / 1000) - count - 60
	const messages = Array.from({ length: count }, (_, index) => ({
		from: waId,
		id: `wamid.e2e.long.${waId}.${index + 1}`,
		timestamp: String(start + index),
		type: 'text',
		text: { body: `Message ${index + 1}` },
	}))
	return JSON.stringify({
		entry: [{ changes: [{ value: { contacts: [{ wa_id: waId, profile: { name } }], messages } }] }],
	})
}

/**
 * Delivers a long chat from a new contact.
 * @param request - The client that posts to the webhook.
 * @returns The name of the contact.
 */
async function deliverLongChat(request: APIRequestContext): Promise<string> {
	const stamp = Date.now()
	const waId = `1444${stamp}`
	const contactName = `Edsger ${stamp}`
	const body = longChatPayload(waId, contactName, chatLength)
	const response = await request.post('/api/plugins/whatsapp/webhook', {
		headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sign(body) },
		data: body,
	})
	expect(response.status()).toBe(200)
	return contactName
}

test("a long chat opens on its newest message and reaches its oldest, keeping the reader's place", async ({
	page,
	request,
}) => {
	const contactName = await deliverLongChat(request)

	await page.goto('/whatsapp')
	await page.getByText(contactName).click()
	const log = page.getByRole('log', { name: 'Messages' })
	await expect(log.getByText(`Message ${chatLength}`, { exact: true })).toBeInViewport()
	await page.waitForFunction(() => !document.documentElement.matches(':active-view-transition'))
	await expect(log.getByText('Message 1', { exact: true })).toHaveCount(0)

	const olderMessagesButton = page.getByRole('button', { name: 'Show older messages' })
	const topRow = log.locator('.alphone-message__content').first()
	await log.evaluate((element) => {
		element.scrollTop = 0
	})
	const previousTopRowText = (await topRow.textContent()) ?? ''
	const previousTopRow = log.getByText(previousTopRowText, { exact: true })
	await expect(previousTopRow).toBeInViewport()
	const boxBeforeClick = await previousTopRow.boundingBox()
	await olderMessagesButton.click()
	await expect(topRow).not.toHaveText(previousTopRowText)
	const boxAfterClick = await previousTopRow.boundingBox()

	expect(boxBeforeClick).not.toBeNull()
	expect(boxAfterClick).not.toBeNull()
	expect(Math.abs((boxAfterClick?.y ?? 0) - (boxBeforeClick?.y ?? 0))).toBeLessThan(2)
	for (let clicks = 1; clicks < chatLength && (await olderMessagesButton.isVisible()); clicks += 1) {
		const topRowText = (await topRow.textContent()) ?? ''
		await olderMessagesButton.click()
		await expect(topRow).not.toHaveText(topRowText)
	}
	await expect(topRow).toHaveText('Message 1')
	await expect(olderMessagesButton).toBeHidden()
})

test('a long chat stays on its newest message while the window is dragged smaller', async ({ page, request }) => {
	const contactName = await deliverLongChat(request)
	await page.setViewportSize({ width: 1280, height: 900 })
	await page.goto('/whatsapp')
	await page.getByText(contactName).click()
	const log = page.getByRole('log', { name: 'Messages' })
	const newestMessage = log.getByText(`Message ${chatLength}`, { exact: true })
	await expect(newestMessage).toBeInViewport()

	const resizes: Promise<void>[] = []
	for (const height of [775, 650, 525, 400]) {
		resizes.push(page.setViewportSize({ width: 1280, height }))
		await page.evaluate(() => new Promise(requestAnimationFrame))
	}
	await Promise.all(resizes)

	await expect(newestMessage).toBeInViewport()
})

test('a long chat stays on its newest message while a phone turns sideways and back', async ({ page, request }) => {
	const contactName = await deliverLongChat(request)
	await page.setViewportSize({ width: 390, height: 844 })
	await page.goto('/whatsapp')
	await page.getByText(contactName).click()
	const log = page.getByRole('log', { name: 'Messages' })
	const newestMessage = log.getByText(`Message ${chatLength}`, { exact: true })
	await expect(newestMessage).toBeInViewport()

	await page.setViewportSize({ width: 844, height: 390 })
	await expect(newestMessage).toBeInViewport()

	await page.setViewportSize({ width: 390, height: 844 })
	await expect(newestMessage).toBeInViewport()
})
