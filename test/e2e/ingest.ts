// SPDX-License-Identifier: AGPL-3.0-or-later

import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

import { expect } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'

import { credentials, databaseURL, repoRoot } from './env'
import { graph } from './graph'

/** defaultWorkspace is the id of the one workspace an install starts with. */
const defaultWorkspace = '00000000-0000-7000-8000-000000000001'

/** mailboxAddress is the address of the mailbox the first fed mail stores for the default workspace. */
export const mailboxAddress = 'info@example.com'

/** partBoundary stands between the parts of a mail that carries files. */
const partBoundary = 'alphone-e2e-part'

/** Person is the name and address of someone a mail comes from or goes to. */
type Person = { name: string; email: string }

/** MailFile is one file a mail carries, by its name, its media type and its bytes. */
type MailFile = { name: string; mediaType: string; content: Buffer }

/** Mail holds the parts a raw mail is built from: its people, subject, Message-ID, received time, reply and content. */
type Mail = {
	from: Person
	/** to is who the mail goes to, the mailbox when absent. */
	to?: Person
	subject: string
	id: string
	receivedAt: Date
	inReplyTo?: string
	body: string[]
	files?: MailFile[]
}

/** IngestOptions say how the server takes one mail in. */
type IngestOptions = {
	/** isSentCopy marks the mail as read from the Sent folder of the mailbox. */
	isSentCopy?: boolean
	/** bodyMaxBytes is how much of the text the server keeps, all of it when absent. */
	bodyMaxBytes?: number
}

/**
 * Returns a moment some minutes ago, at the start of its minute.
 * @param minuteCount - How many minutes ago.
 * @returns The moment.
 */
export function minutesAgo(minuteCount: number): Date {
	return new Date((Math.floor(Date.now() / 60_000) - minuteCount) * 60_000)
}

/**
 * Creates the contact a sender's mail is stored on, holding the sender's address as its email.
 * @param request - The Playwright request context carrying the credential.
 * @param sender - The sender the contact is named after.
 * @returns The contact id.
 */
export async function knowSender(request: APIRequestContext, sender: Person): Promise<string> {
	const created = await graph<{ createContact: { id: string } }>(
		request,
		'mutation($name: String!, $identities: [ContactIdentityInput!]) {' +
			' createContact(name: $name, identities: $identities) { id } }',
		{ name: sender.name, identities: [{ channel: 'email', identifier: sender.email }] },
	)
	return created.createContact.id
}

/**
 * Returns a moment as the time the ingest command reads, in whole seconds.
 * @param at - The moment.
 * @returns The moment, such as 2026-11-02T09:00:00Z.
 */
function receivedText(at: Date): string {
	return at.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

/**
 * Returns the id of the thread with the given subject among the newest ones.
 * @param request - The Playwright request context carrying the credential.
 * @param subject - The subject, as the first mail of the thread gives it.
 * @returns The thread id.
 */
export async function threadIdOf(request: APIRequestContext, subject: string): Promise<string> {
	const { emailThreads } = await graph<{ emailThreads: { items: { id: string; subject: string }[] } }>(
		request,
		'{ emailThreads { items { id subject } } }',
	)
	const threadIds = emailThreads.items.filter((thread) => thread.subject === subject).map((thread) => thread.id)
	expect(threadIds, `the threads named ${subject}`).toHaveLength(1)
	return threadIds[0]
}

/**
 * Returns a file as one part of a raw mail.
 * @param file - The file.
 * @returns The lines of the part, its bytes in lines of base64.
 */
function filePart(file: MailFile): string[] {
	return [
		`Content-Type: ${file.mediaType}; name="${file.name}"`,
		`Content-Disposition: attachment; filename="${file.name}"`,
		'Content-Transfer-Encoding: base64',
		'',
		...(file.content.toString('base64').match(/.{1,76}/g) ?? []),
	]
}

/**
 * Returns the content of a raw mail, from its media type on.
 * @param mail - The parts of the mail.
 * @returns The lines, a plain text alone or followed by the files.
 */
function contentLines(mail: Mail): string[] {
	const textPart = ['Content-Type: text/plain; charset=utf-8', '', ...mail.body]
	if (mail.files === undefined) {
		return textPart
	}
	const parts = [textPart, ...mail.files.map(filePart)]
	return [
		`Content-Type: multipart/mixed; boundary="${partBoundary}"`,
		'',
		...parts.flatMap((part) => [`--${partBoundary}`, ...part]),
		`--${partBoundary}--`,
	]
}

/**
 * Builds a raw mail from its parts, every line ended the way mail ends it.
 * @param mail - The parts of the mail.
 * @returns The raw mail.
 */
function rawMail(mail: Mail): string {
	const to = mail.to ?? { name: 'Info', email: mailboxAddress }
	const reply = mail.inReplyTo ? [`In-Reply-To: <${mail.inReplyTo}>`, `References: <${mail.inReplyTo}>`] : []
	const lines = [
		`From: ${mail.from.name} <${mail.from.email}>`,
		`To: ${to.name} <${to.email}>`,
		`Subject: ${mail.subject}`,
		`Date: ${mail.receivedAt.toUTCString().replace('GMT', '+0000')}`,
		`Message-ID: <${mail.id}>`,
		...reply,
		'MIME-Version: 1.0',
		...contentLines(mail),
	]
	return `${lines.join('\r\n')}\r\n`
}

/**
 * Feeds a mail into the default workspace as the e2e administrator, storing its mailbox when it holds none.
 * @param mail - The parts of the mail.
 * @param options - How the server takes it in.
 * @returns The one word the command answers, such as stored.
 */
export function ingest(mail: Mail, { isSentCopy = false, bodyMaxBytes }: IngestOptions = {}): string {
	const bodyLimit = bodyMaxBytes === undefined ? {} : { ALPHONE_EMAIL_BODY_MAX_BYTES: String(bodyMaxBytes) }
	const answer = execFileSync(
		join(repoRoot, 'alphone'),
		[
			'email:ingest',
			defaultWorkspace,
			'-as',
			credentials.email,
			'-mailbox',
			mailboxAddress,
			'-received',
			receivedText(mail.receivedAt),
			...(isSentCopy ? ['-sent-copy'] : []),
			'-yes',
		],
		{
			input: rawMail(mail),
			encoding: 'utf8',
			env: { ...process.env, ...bodyLimit, ALPHONE_DATABASE_URL: databaseURL },
		},
	)
	return answer.trim()
}
