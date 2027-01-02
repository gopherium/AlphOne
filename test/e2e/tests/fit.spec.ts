// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, test } from '@playwright/test'

import { startMailSink } from '../mail'
import type { APIRequestContext, Page } from '@playwright/test'

import { createTask, graph, graphUpload } from '../graph'
import { deliverInboundText } from '../inbound'
import { ingest, knowSender, threadIdOf } from '../ingest'

test.use({ viewport: { width: 390, height: 844 } })

/** listedRows names each route whose sweep waits for the first row of its list, beside the name of that list. */
const listedRows: Record<string, string> = { '/email': 'Inbox' }

/** SeededRoutes are the routes the sweep visits beside the name of the list each mail route shows, by its path. */
type SeededRoutes = { routes: string[]; mailListNames: Record<string, string> }

/**
 * Feeds one mail whose sender, subject, body and file name run long with no place to break.
 * @param request - The Playwright request context.
 * @param stamp - The stamp that keeps the mail apart from other runs.
 * @param unbreakable - The text with no place to break.
 * @returns The name of the list that shows the mail's file or the mail, by the path of its thread and of its contact.
 */
async function seedMail(
	request: APIRequestContext,
	stamp: number,
	unbreakable: string,
): Promise<Record<string, string>> {
	const sender = {
		name: `Maria Perez de la Fuente y Rodriguez ${stamp}`,
		email: `maria.perez.de.la.fuente.y.rodriguez.${stamp}@example.com`,
	}
	const subject = `${unbreakable} ${stamp}`
	const contactId = await knowSender(request, sender)
	expect(
		ingest({
			from: sender,
			subject,
			id: `fit.${stamp}@example.com`,
			receivedAt: new Date(Math.floor(stamp / 1000) * 1000),
			body: [unbreakable],
			files: [{ name: `${unbreakable}.pdf`, mediaType: 'application/pdf', content: Buffer.from('%PDF-1.4') }],
		}),
	).toBe('stored')
	return { [`/email/threads/${await threadIdOf(request, subject)}`]: 'Attachments', [`/contacts/${contactId}`]: 'Email' }
}

/**
 * Waits for what the route lists: the first row when listedRows names its list, the list itself on a mail route.
 * @param page - The page showing the route.
 * @param route - The route on the page.
 * @param mailListNames - The name of the list each mail route shows, by its path.
 */
async function awaitList(page: Page, route: string, mailListNames: Record<string, string>): Promise<void> {
	const tableName = listedRows[route]
	if (tableName !== undefined) {
		await expect(page.getByRole('group', { name: tableName }).getByRole('row').nth(1)).toBeVisible()
	}
	const mailListName = mailListNames[route]
	if (mailListName !== undefined) {
		await expect(page.getByRole('list', { name: mailListName, exact: true })).toBeVisible()
	}
}

/**
 * Seeds one of every record a detail route needs, and returns their paths.
 * @param request - The Playwright request context.
 * @returns Every route the sweep visits, and what to wait for on the mail routes.
 */
async function seedRoutes(request: APIRequestContext): Promise<SeededRoutes> {
	const stamp = Date.now()
	const unbreakable = 'W'.repeat(60)
	const task = await createTask(request, {
		title: `Approve the revised pricing schedule before the renewal closes ${stamp}`,
		dueOn: new Date().toISOString().slice(0, 10),
	})
	const contact = await graph<{ createContact: { id: string } }>(
		request,
		'mutation($name: String!) { createContact(name: $name) { id } }',
		{ name: `Maria Perez de la Fuente y Rodriguez ${stamp}` },
	)
	const sink = await startMailSink()
	try {
		await graph(
			request,
			'mutation($email: String!, $name: String!) {' +
				' invite(email: $email, name: $name) { delivered } }',
			{
				email: `maria.perez.de.la.fuente.${stamp}@example.com`,
				name: `Maria Perez de la Fuente ${stamp}`,
			},
		)
	} finally {
		await sink.close()
	}

	await deliverInboundText(request, `1999${stamp}`, `Ada ${stamp}`, unbreakable)
	const conversations = await graph<{ whatsAppConversations: { id: string }[] }>(
		request,
		'{ whatsAppConversations { id } }',
	)

	const mailListNames = await seedMail(request, stamp, unbreakable)

	const staged = await graphUpload<{ importUpload: { id: string } }>(
		request,
		'mutation($file: Upload!) { importUpload(file: $file) { id } }',
		{
			name: `contacts-${stamp}.csv`,
			mimeType: 'text/csv',
			buffer: Buffer.from(
				`Name,Email address of the person being imported\n` +
					`Maria Perez de la Fuente ${stamp},${unbreakable}@example.com\n`,
			),
		},
	)
	const importID = staged.importUpload.id

	const taskID = task.id
	const contactID = contact.createContact.id
	const conversationID = conversations.whatsAppConversations[0].id

	const routes = [
		'/tasks',
		'/tasks/new',
		`/tasks/${taskID}`,
		'/contacts',
		'/contacts/new',
		`/contacts/${contactID}`,
		'/users',
		'/users/new',
		'/users/tokens',
		'/users/tokens/new',
		'/email',
		...Object.keys(mailListNames),
		'/whatsapp',
		`/whatsapp/conversations/${conversationID}`,
		'/import',
		`/import/${importID}`,
	]
	return { routes, mailListNames }
}

test('every screen fits a phone without spilling sideways', async ({ page, request }) => {
	const { routes, mailListNames } = await seedRoutes(request)
	const spills: string[] = []

	for (const route of routes) {
		await page.goto(route)
		await expect(page.locator('.godmin-layout__canvas h1')).toBeVisible()
		await expect(page.getByText(/^Loading/)).toHaveCount(0)
		await awaitList(page, route, mailListNames)

		const report = await page.evaluate(() => {
			const canvas = document.querySelector('.godmin-layout__canvas')
			if (canvas === null) {
				return { documentSpills: false, canvasSpills: false, widest: [] as string[] }
			}
			const limit = canvas.getBoundingClientRect().right

			const scrolls = (element: Element) => {
				let parent = element.parentElement
				while (parent !== null && parent !== canvas.parentElement) {
					const overflow = getComputedStyle(parent).overflowX
					if (overflow === 'auto' || overflow === 'scroll') {
						return true
					}
					parent = parent.parentElement
				}
				return false
			}
			const widest = [...canvas.querySelectorAll('*')]
				.filter((element) => element.getBoundingClientRect().right > limit + 1)
				.filter((element) => !scrolls(element))
				.map((element) => `${element.tagName.toLowerCase()}.${element.className}`)
			return {
				documentSpills:
					document.documentElement.scrollWidth > document.documentElement.clientWidth,
				canvasSpills: canvas.scrollWidth > canvas.clientWidth,
				widest: widest.slice(0, 3),
			}
		})

		if (report.documentSpills || report.canvasSpills || report.widest.length > 0) {
			spills.push(`${route}: ${JSON.stringify(report)}`)
		}
	}

	expect(spills).toEqual([])
})
