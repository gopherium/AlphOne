// SPDX-License-Identifier: AGPL-3.0-or-later

import { graphql } from '@alphone/frontend-sdk/testing'
import { HttpResponse } from 'msw'

/** defaultPageSize is how many rows a fixture page holds when the request names no limit. */
const defaultPageSize = 50

/** PageVariables are the limit and the offset a request for one page of a list names. */
export interface PageVariables {
	/** limit is how many rows the page holds, none for the size the server serves by default. */
	limit?: number | null
	/** offset is how many rows come before the page, none for the first page. */
	offset?: number | null
}

/**
 * Returns the rows of one page of a list the way the server cuts it.
 * @param rows - Every row of the list, in its order.
 * @param variables - The limit and the offset the request asks for.
 * @returns The rows of that page.
 */
function rowsOfPage<TRow>(rows: readonly TRow[], variables: PageVariables): TRow[] {
	const start = variables.offset ?? 0
	return rows.slice(start, start + (variables.limit ?? defaultPageSize))
}

/**
 * Builds the newest mail of a thread in graph shape.
 * @param id - The mail id.
 * @param fields - The fields overriding a whole inbound mail from Maria Perez.
 * @returns The mail the inbox document returns as a thread's latest.
 */
export function latestMail(id: string, fields: Record<string, unknown> = {}) {
	return {
		__typename: 'EmailMessage',
		id,
		from: { __typename: 'EmailAddress', name: 'Maria Perez', email: 'maria.perez@example.com' },
		snippet: '',
		direction: 'inbound',
		encrypted: false,
		signed: false,
		bodyState: 'whole',
		...fields,
	}
}

/**
 * Builds one thread in graph shape.
 * @param id - The thread id.
 * @param subject - The thread's subject.
 * @param fields - The fields overriding a thread of one mail with no file.
 * @returns The thread the inbox document returns.
 */
export function inboxThread(id: string, subject: string, fields: Record<string, unknown> = {}) {
	return {
		__typename: 'EmailThread',
		id,
		subject,
		lastMessageAt: '2026-11-20T10:00:00Z',
		messageCount: 1,
		hasAttachments: false,
		latest: latestMail(id),
		...fields,
	}
}

/**
 * Returns one page of the threads the way the server pages them, its own page for a request naming no limit.
 * @param inboxThreads - Every thread the inbox holds, the newest first.
 * @param variables - The limit and the offset the request asks for.
 * @returns The inbox document body for that page.
 */
export function inboxPage(inboxThreads: readonly Record<string, unknown>[], variables: PageVariables) {
	return {
		data: {
			emailThreads: {
				__typename: 'EmailThreadPage',
				items: rowsOfPage(inboxThreads, variables),
				total: inboxThreads.length,
				limit: variables.limit ?? defaultPageSize,
			},
		},
	}
}

/**
 * Builds one mail of a thread in graph shape.
 * @param fields - The mail's id and when it came, beside the fields overriding a whole inbound mail from Maria Perez.
 * @returns The mail the thread document lists.
 */
export function threadMail(fields: { id: string; receivedAt: string } & Record<string, unknown>) {
	return { ...latestMail(fields.id, fields), receivedAt: fields.receivedAt }
}

/** ThreadMail is one mail of a thread as a fixture lists it. */
type ThreadMail = ReturnType<typeof threadMail>

/**
 * Returns a thread beside one page of its mail the way the server answers them.
 * @param mails - Every mail of the thread, the newest first.
 * @param variables - The thread's id beside the limit and the offset the request asks for.
 * @param fields - The fields overriding the thread about the quote.
 * @returns The thread document body for that page.
 */
export function threadPage(
	mails: readonly ThreadMail[],
	variables: PageVariables & { id: string },
	fields: Record<string, unknown> = {},
) {
	return {
		data: {
			emailThread: {
				__typename: 'EmailThread',
				id: variables.id,
				subject: 'Quote for the new lamp',
				firstMessageAt: mails.at(-1)?.receivedAt,
				lastMessageAt: mails[0]?.receivedAt,
				messageCount: mails.length,
				messages: rowsOfPage(mails, variables),
				...fields,
			},
		},
	}
}

/**
 * Builds one person a mail names in graph shape.
 * @param person - Where the mail names the person, such as from or to, their name, empty for none, and their address.
 * @returns The person the mail document returns.
 */
export function mailPerson(person: { role: string; name: string; email: string }) {
	return { __typename: 'EmailParticipant', ...person }
}

/**
 * Builds one file of a mail in graph shape.
 * @param id - The file id.
 * @param filename - The name the mail gives the file, empty when it gives none.
 * @param fields - The fields overriding a kept PDF of 694 bytes.
 * @returns The file the mail document returns.
 */
export function mailFile(id: string, filename: string, fields: Record<string, unknown> = {}) {
	return {
		__typename: 'EmailAttachment',
		id,
		filename,
		contentType: 'application/pdf',
		size: 694,
		state: 'stored',
		downloadPath: `/api/plugins/email/attachments/${id}`,
		...fields,
	}
}

/**
 * Builds what a card reads of one mail in graph shape.
 * @param id - The mail id.
 * @param fields - The fields overriding a whole mail from Maria Perez with no file, its original kept.
 * @returns The mail the mail document returns.
 */
export function mailContents(id: string, fields: Record<string, unknown> = {}) {
	return {
		__typename: 'EmailMessage',
		id,
		subject: 'Quote for the new lamp',
		skippedParts: 0,
		rawState: 'stored',
		rawSize: 2048,
		originalPath: `/api/plugins/email/messages/${id}/original`,
		body: { __typename: 'EmailBody', text: 'Could you send me a quote for the new wicker lamp?' },
		participants: [
			mailPerson({ role: 'from', name: 'Maria Perez', email: 'maria.perez@example.com' }),
			mailPerson({ role: 'to', name: 'Info', email: 'info@example.com' }),
		],
		attachments: [],
		...fields,
	}
}

/**
 * Returns one mail inside its thread the way the server answers it.
 * @param threadId - The thread's id.
 * @param mail - The mail, null when the thread holds no such mail.
 * @returns The mail document body.
 */
export function mailInThread(threadId: string, mail: ReturnType<typeof mailContents> | null) {
	return { data: { emailThread: { __typename: 'EmailThread', id: threadId, message: mail } } }
}

/**
 * Builds one mail of a contact in graph shape.
 * @param fields - The ids of the mail and its thread and when it came, beside the fields overriding the quote's mail.
 * @returns The mail the contact's document lists.
 */
export function contactMail(fields: { id: string; threadId: string; receivedAt: string } & Record<string, unknown>) {
	return {
		__typename: 'EmailMessage',
		subject: 'Quote for the new lamp',
		from: { __typename: 'EmailAddress', name: 'Maria Perez', email: 'maria.perez@example.com' },
		direction: 'inbound',
		...fields,
	}
}

/**
 * Returns one page of the mail of a contact the way the server pages it.
 * @param mails - Every mail linked to the contact, the newest first.
 * @param variables - The limit and the offset the request asks for.
 * @returns The contact's mail document body for that page.
 */
export function contactMailPage(mails: readonly ReturnType<typeof contactMail>[], variables: PageVariables) {
	return {
		data: {
			emailContactMessages: {
				__typename: 'EmailMessagePage',
				items: rowsOfPage(mails, variables),
				total: mails.length,
			},
		},
	}
}

/** mailbox is the mailbox the workspace holds. */
export const mailbox = {
	__typename: 'EmailMailbox',
	id: '019f6a00-0000-7000-8000-000000000001',
	address: 'info@example.com',
	aliases: [],
}

/** threads are the threads the inbox holds, the newest first. */
export const threads = [
	inboxThread('019f6a00-0000-7000-8000-000000000101', 'Delivery date', {
		lastMessageAt: '2026-11-20T10:00:00Z',
		latest: latestMail('019f6a00-0000-7000-8000-000000000201', {
			from: { __typename: 'EmailAddress', name: 'Ada Lovelace', email: 'ada@example.com' },
			snippet: 'The lamps leave the workshop on Monday.',
		}),
	}),
	inboxThread('019f6a00-0000-7000-8000-000000000102', 'Order confirmed', {
		lastMessageAt: '2026-11-20T00:00:00Z',
		hasAttachments: true,
		latest: latestMail('019f6a00-0000-7000-8000-000000000202', {
			snippet: 'I confirm the order of two wicker lamps.',
			signed: true,
		}),
	}),
	inboxThread('019f6a00-0000-7000-8000-000000000103', 'Site visit on Friday', {
		lastMessageAt: '2026-11-19T12:00:00Z',
		latest: latestMail('019f6a00-0000-7000-8000-000000000203', {
			snippet: 'Could you come by on Friday morning?',
		}),
	}),
	inboxThread('019f6a00-0000-7000-8000-000000000104', 'Payment details', {
		lastMessageAt: '2026-11-19T00:00:00Z',
		latest: latestMail('019f6a00-0000-7000-8000-000000000204', { encrypted: true }),
	}),
	inboxThread('019f6a00-0000-7000-8000-000000000105', 'Quote for the new lamp', {
		lastMessageAt: '2026-11-18T12:00:00Z',
		messageCount: 3,
		hasAttachments: true,
		latest: latestMail('019f6a00-0000-7000-8000-000000000205', {
			snippet: 'Here is a photo of the corner where the lamp goes.',
		}),
	}),
]

/** quoteThreadId is the id of the thread about the quote. */
export const quoteThreadId = '019f6a00-0000-7000-8000-000000000105'

/** shopAddress is the sender of a mail the workspace wrote. */
const shopAddress = { __typename: 'EmailAddress', name: 'Info', email: 'info@example.com' }

/** quoteThreadMails are the three mails of the thread about the quote, the newest first. */
export const quoteThreadMails = [
	threadMail({
		id: '019f6a00-0000-7000-8000-000000000205',
		receivedAt: '2026-11-18T12:00:00Z',
		snippet: 'Here is a photo of the corner where the lamp goes.',
	}),
	threadMail({
		id: '019f6a00-0000-7000-8000-000000000206',
		receivedAt: '2026-11-17T14:00:00Z',
		from: shopAddress,
		direction: 'outbound',
		snippet: 'Hello Maria, the quote for the new lamp is attached.',
	}),
	threadMail({
		id: '019f6a00-0000-7000-8000-000000000207',
		receivedAt: '2026-11-17T12:00:00Z',
		snippet: 'Could you send me a quote for the new wicker lamp?',
	}),
]

/** quoteMailContents are what the cards of the thread about the quote read, the newest first. */
const quoteMailContents = [
	mailContents(quoteThreadMails[0].id, {
		subject: 'Re: Quote for the new lamp',
		body: { __typename: 'EmailBody', text: 'Here is a photo of the corner where the lamp goes.' },
		attachments: [
			mailFile('019f6a00-0000-7000-8000-000000000302', 'lamp.png', { contentType: 'image/png', size: 70 }),
		],
	}),
	mailContents(quoteThreadMails[1].id, {
		subject: 'Re: Quote for the new lamp',
		body: { __typename: 'EmailBody', text: 'Hello Maria, the quote for the new lamp is attached.' },
		participants: [
			mailPerson({ role: 'from', name: 'Info', email: 'info@example.com' }),
			mailPerson({ role: 'to', name: 'Maria Perez', email: 'maria.perez@example.com' }),
		],
		attachments: [mailFile('019f6a00-0000-7000-8000-000000000301', 'quote.pdf')],
	}),
	mailContents(quoteThreadMails[2].id),
]

/** mailsOfContact are the mails linked to Maria Perez, the newest first. */
const mailsOfContact = [
	contactMail({
		id: '019f6a00-0000-7000-8000-000000000202',
		threadId: '019f6a00-0000-7000-8000-000000000102',
		receivedAt: '2026-11-20T00:00:00Z',
		subject: 'Order confirmed',
	}),
	contactMail({
		id: quoteThreadMails[0].id,
		threadId: quoteThreadId,
		receivedAt: quoteThreadMails[0].receivedAt,
		subject: 'Re: Quote for the new lamp',
	}),
	contactMail({
		id: quoteThreadMails[1].id,
		threadId: quoteThreadId,
		receivedAt: quoteThreadMails[1].receivedAt,
		subject: 'Re: Quote for the new lamp',
		from: shopAddress,
		direction: 'outbound',
	}),
	contactMail({
		id: quoteThreadMails[2].id,
		threadId: quoteThreadId,
		receivedAt: quoteThreadMails[2].receivedAt,
	}),
]

export const handlers = [
	graphql.query('EmailMailbox', () => HttpResponse.json({ data: { emailMailbox: mailbox } })),
	graphql.query('EmailInbox', ({ variables }) =>
		HttpResponse.json(inboxPage(threads, variables as PageVariables)),
	),
	graphql.query('EmailThread', ({ variables }) =>
		HttpResponse.json(threadPage(quoteThreadMails, variables as PageVariables & { id: string })),
	),
	graphql.query('EmailMail', ({ variables }) =>
		HttpResponse.json(
			mailInThread(
				variables.threadId as string,
				quoteMailContents.find((mail) => mail.id === variables.mailId) ?? null,
			),
		),
	),
	graphql.query('EmailContactMail', ({ variables }) =>
		HttpResponse.json(contactMailPage(mailsOfContact, variables as PageVariables)),
	),
]
