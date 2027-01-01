// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, test } from '@playwright/test'
import type { APIRequestContext, Page } from '@playwright/test'

import { createTask, graph } from '../graph'
import { taskRowPlacement } from '../taskrow'

/** Box is the part of a bounding box the layout checks read. */
type Box = { x: number; y: number; width: number; height: number }

/**
 * Creates a contact holding one open task, with a text field defined, and returns the contact id.
 * @param request - The request context carrying the credential.
 * @param stamp - The number that keeps this run's names apart.
 * @param taskFields - The fields the task gets on top of its title, its day and its contact.
 * @returns The id of the created contact.
 */
async function seedContact(
	request: APIRequestContext,
	stamp: number,
	taskFields: Record<string, unknown>,
): Promise<string> {
	await graph(
		request,
		'mutation($name: String!, $label: String!) { defineField(name: $name, label: $label, kind: TEXT) { id } }',
		{ name: `region${stamp}`, label: `Region ${stamp}` },
	)
	const created = await graph<{ createContact: { id: string } }>(
		request,
		'mutation($name: String!) { createContact(name: $name) { id } }',
		{ name: `Customer ${stamp}` },
	)
	await createTask(request, {
		title: `Approve the pricing before the renewal ${stamp}`,
		dueOn: new Date().toISOString().slice(0, 10),
		contactId: created.createContact.id,
		...taskFields,
	})
	return created.createContact.id
}

/**
 * Returns the bounding box of a locator, failing when it renders none.
 * @param page - The page showing the contact.
 * @param locator - What to measure.
 * @returns The box.
 */
async function boxOf(page: Page, locator: ReturnType<Page['locator']>): Promise<Box> {
	await expect(locator).toBeVisible()
	const box = await locator.boundingBox()
	expect(box, 'the element renders no box').not.toBeNull()
	return box as Box
}

/**
 * Opens a seeded contact at a viewport size and returns its task list and Fields heading boxes.
 * @param page - The page to drive.
 * @param request - The request context carrying the credential.
 * @param size - The viewport to open the contact at.
 * @param taskFields - The fields the contact's task gets on top of its title, its day and its contact.
 * @returns The boxes of the task list and the Fields heading.
 */
async function openContact(
	page: Page,
	request: APIRequestContext,
	size: { width: number; height: number },
	taskFields: Record<string, unknown> = {},
) {
	const stamp = Date.now()
	const id = await seedContact(request, stamp, taskFields)
	await page.setViewportSize(size)
	await page.goto(`/contacts/${id}`)
	const taskListBox = await boxOf(page, page.getByRole('list', { name: 'Contact tasks' }))
	const fieldsHeadingBox = await boxOf(page, page.getByRole('heading', { name: 'Fields', exact: true }))
	return { stamp, taskListBox, fieldsHeadingBox }
}

test('sets the fields under the tasks and the name beside them on a desktop', async ({ page, request }) => {
	const { taskListBox, fieldsHeadingBox } = await openContact(page, request, { width: 1280, height: 720 })
	const detailsRegion = page.getByRole('region', { name: 'Contact details' })
	const nameBox = await boxOf(page, detailsRegion.getByLabel('Name (Required)', { exact: true }))

	expect(fieldsHeadingBox.y).toBeGreaterThanOrEqual(taskListBox.y + taskListBox.height)
	expect(nameBox.x).toBeGreaterThanOrEqual(taskListBox.x + taskListBox.width)
	expect(nameBox.y).toBeLessThan(taskListBox.y + taskListBox.height)
})

test('stacks the details under the main work on a tablet and keeps the task form inside', async ({ page, request }) => {
	const { stamp } = await openContact(page, request, { width: 800, height: 1000 })
	const mainColumnBox = await boxOf(page, page.locator('.godmin-page__main'))
	const detailsBox = await boxOf(page, page.getByRole('region', { name: 'Contact details' }))
	const taskFormBox = await boxOf(page, page.locator('.alphone-tasks__add--contact'))

	expect(detailsBox.y, 'the tablet stacks the details under the main work').toBeGreaterThanOrEqual(
		mainColumnBox.y + mainColumnBox.height,
	)
	expect(taskFormBox.x + taskFormBox.width).toBeLessThanOrEqual(mainColumnBox.x + mainColumnBox.width + 0.5)
	const leadWidthShare = await page.evaluate((taskTitle) => {
		const row = [...document.querySelectorAll('.alphone-tasks__row')].find(
			(candidate) => candidate.getAttribute('aria-label') === taskTitle,
		)
		const lead = row?.querySelector('.alphone-tasks__lead')
		if (!row || !lead) {
			throw new Error('the contact rendered no task row')
		}
		return lead.getBoundingClientRect().width / row.getBoundingClientRect().width
	}, `Approve the pricing before the renewal ${stamp}`)
	expect(leadWidthShare).toBeGreaterThan(0.5)
})

test('keeps the title, the due date and Postpone of a normal contact task on one line on a desktop', async ({
	page,
	request,
}) => {
	const { stamp } = await openContact(page, request, { width: 1280, height: 720 })
	const row = page.getByRole('listitem', { name: `Approve the pricing before the renewal ${stamp}`, exact: true })

	expect(await taskRowPlacement(row)).toMatchObject({ isDueOnTitleLine: true, isPostponeOnTitleLine: true })
})

for (const width of [1280, 1920]) {
	test(`keeps the controls and the due date of a High timed contact task on its title line at ${width} pixels`, async ({
		page,
		request,
	}) => {
		const { stamp } = await openContact(page, request, { width, height: 900 }, { priority: 1, dueTime: '09:30' })
		const row = page.getByRole('listitem', { name: `Approve the pricing before the renewal ${stamp}`, exact: true })
		await expect(row.getByText('High', { exact: true })).toBeVisible()

		expect(await taskRowPlacement(row)).toMatchObject({
			isCheckboxOnTitleLine: true,
			isDueOnTitleLine: true,
			isPostponeOnTitleLine: true,
		})
	})
}

for (const width of [320, 390, 440, 782]) {
	test(`sets the due date and Postpone of a High contact task side by side under its title at ${width} pixels`, async ({
		page,
		request,
	}) => {
		const { stamp } = await openContact(page, request, { width, height: 844 }, { priority: 1, dueTime: '09:30' })
		const row = page.getByRole('listitem', { name: `Approve the pricing before the renewal ${stamp}`, exact: true })
		await expect(row.getByText('High', { exact: true })).toBeVisible()

		const placement = await taskRowPlacement(row)

		expect(placement).toMatchObject({
			isCheckboxOnTitleLine: true,
			isDueOnTitleLine: false,
			isPostponeOnTitleLine: false,
			isDueLevelWithPostpone: true,
		})
		expect(placement.titleShare, 'the title is squeezed').toBeGreaterThan(0.4)
	})
}

test('keeps the due date and Postpone of a contact task inside its row at 320 pixels with double size text', async ({
	page,
	request,
}) => {
	const { stamp } = await openContact(page, request, { width: 320, height: 844 })
	const row = page.getByRole('listitem', { name: `Approve the pricing before the renewal ${stamp}`, exact: true })
	await page.addStyleTag({
		content: ':root { --wpds-typography-font-size-sm: 24px; --wpds-typography-font-size-md: 26px }',
	})

	const rowBox = await boxOf(page, row)
	const dueDateBox = await boxOf(page, row.getByText(/^Due /))
	const postponeBox = await boxOf(page, row.getByRole('button', { name: 'Postpone', exact: true }))

	expect(dueDateBox.x + dueDateBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width)
	expect(postponeBox.x + postponeBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width)
})

test('moves the fields under the tasks on a phone', async ({ page, request }) => {
	const { taskListBox, fieldsHeadingBox } = await openContact(page, request, { width: 390, height: 844 })

	expect(fieldsHeadingBox.y).toBeGreaterThanOrEqual(taskListBox.y + taskListBox.height)
})

test('gives the tasks and the fields all the room the details leave on a wide screen', async ({ page, request }) => {
	const { taskListBox, fieldsHeadingBox } = await openContact(page, request, { width: 1920, height: 1080 })
	const mainColumnBox = await boxOf(page, page.locator('.godmin-page__main'))
	const detailsBox = await boxOf(page, page.getByRole('region', { name: 'Contact details' }))

	expect(Math.abs(detailsBox.width - 408)).toBeLessThanOrEqual(1)
	expect(Math.abs(mainColumnBox.width - 1140)).toBeLessThanOrEqual(1)
	expect(fieldsHeadingBox.y).toBeGreaterThanOrEqual(taskListBox.y + taskListBox.height)
})

test('sets Channel and Value on a line, Label on the next and Add identity under the row', async ({
	page,
	request,
}) => {
	await openContact(page, request, { width: 1920, height: 1080 })
	const [channelBox, valueBox, labelBox] = await Promise.all(
		[
			page.getByRole('combobox', { name: 'Channel' }),
			page.getByLabel('Value', { exact: true }),
			page.getByLabel('Label', { exact: true }),
		].map((control) => boxOf(page, control)),
	)
	const addButtonBox = await boxOf(page, page.getByRole('button', { name: 'Add identity', exact: true }))

	for (const box of [channelBox, valueBox, labelBox]) {
		expect(box.width).toBeGreaterThanOrEqual(160)
	}
	expect(Math.abs(valueBox.y - channelBox.y)).toBeLessThanOrEqual(2)
	expect(labelBox.y).toBeGreaterThanOrEqual(channelBox.y + channelBox.height)
	expect(addButtonBox.y).toBeGreaterThanOrEqual(labelBox.y + labelBox.height)
	expect(Math.abs(addButtonBox.x - channelBox.x)).toBeLessThanOrEqual(2)
})
