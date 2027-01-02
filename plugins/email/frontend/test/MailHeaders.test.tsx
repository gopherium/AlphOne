// SPDX-License-Identifier: AGPL-3.0-or-later

import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'

import { mailContents, mailPerson } from '../handlers'
import { MailHeaders } from '../MailHeaders'
import type { MailPerson } from '../MailHeaders'
import { dateAndTimeOf } from '../words'

/** RECEIVED_AT is when the mailbox received the mail the tests render. */
const RECEIVED_AT = '2026-11-18T12:00:00Z'

/** sender is who wrote the mail the tests render. */
const sender = mailPerson({ role: 'from', name: 'Maria Perez', email: 'maria.perez@example.com' })

/**
 * Renders the headers of a mail.
 * @param participants - The people the mail names.
 * @param subject - The subject of the mail.
 */
function renderHeaders(participants: MailPerson[], subject = 'Quote for the new lamp') {
	const mail = mailContents('019f6a00-0000-7000-8000-000000000205', { participants, subject })
	render(<MailHeaders mail={mail} receivedAt={RECEIVED_AT} />)
}

/**
 * Returns the labels of the header rows on screen, in order.
 * @returns The labels.
 */
function shownLabels() {
	return screen.getAllByRole('rowheader').map((label) => label.textContent)
}

/**
 * Returns the cell beside a label.
 * @param label - The label of the row, such as To:.
 * @returns The cell.
 */
function cellBeside(label: string) {
	return within(screen.getByRole('row', { name: new RegExp(`^${label}`) })).getByRole('cell')
}

test('lists the people of a mail by their part in it, then its subject and its date', () => {
	renderHeaders([
		sender,
		mailPerson({ role: 'reply_to', name: 'Orders', email: 'orders@example.com' }),
		mailPerson({ role: 'to', name: 'Info', email: 'info@example.com' }),
		mailPerson({ role: 'to', name: '', email: 'sales@example.com' }),
		mailPerson({ role: 'cc', name: 'Ada Lovelace', email: 'ada@example.com' }),
		mailPerson({ role: 'bcc', name: '', email: 'archive@example.com' }),
	])

	expect(shownLabels()).toEqual(['From:', 'Reply-To:', 'To:', 'Cc:', 'Bcc:', 'Subject:', 'Date:'])
	expect(cellBeside('From:')).toHaveTextContent('Maria Perezmaria.perez@example.com')
	expect(cellBeside('Reply-To:')).toHaveTextContent('Orders <orders@example.com>')
	expect(cellBeside('To:')).toHaveTextContent('Info <info@example.com>, sales@example.com')
	expect(cellBeside('Cc:')).toHaveTextContent('Ada Lovelace <ada@example.com>')
	expect(cellBeside('Bcc:')).toHaveTextContent('archive@example.com')
	expect(cellBeside('Subject:')).toHaveTextContent('Quote for the new lamp')
	expect(cellBeside('Date:')).toHaveTextContent(dateAndTimeOf(RECEIVED_AT))
})

test('leaves out a row with nobody in it and a reply address that is the sender', () => {
	renderHeaders([
		sender,
		mailPerson({ role: 'reply_to', name: '', email: 'Maria.Perez@example.com' }),
		mailPerson({ role: 'to', name: '', email: 'info@example.com' }),
	])

	expect(shownLabels()).toEqual(['From:', 'To:', 'Subject:', 'Date:'])
})

test('writes to the sender from the address, with no character of it read as a header of the new mail', () => {
	renderHeaders([mailPerson({ role: 'from', name: 'Maria Perez', email: 'maria?bcc=ada@example.com' })])

	expect(screen.getByRole('link', { name: 'maria?bcc=ada@example.com' })).toHaveAttribute(
		'href',
		'mailto:maria%3Fbcc%3Dada@example.com',
	)
})

test('copies the address of the sender', async () => {
	const user = userEvent.setup()
	renderHeaders([sender])

	await user.click(screen.getByRole('button', { name: 'Copy' }))

	expect(await navigator.clipboard.readText()).toBe('maria.perez@example.com')
})

test('shows, links and copies the address of a sender without the marks that turn text around', async () => {
	const user = userEvent.setup()
	renderHeaders([mailPerson({ role: 'from', name: 'Maria Perez \u202e', email: '\u202emoc.elpmaxe@ada.example.com' })])

	expect(cellBeside('From:').textContent).toBe('Maria Perezmoc.elpmaxe@ada.example.com')
	expect(screen.getByRole('link')).toHaveAttribute('href', 'mailto:moc.elpmaxe@ada.example.com')

	await user.click(screen.getByRole('button', { name: 'Copy' }))

	expect(await navigator.clipboard.readText()).toBe('moc.elpmaxe@ada.example.com')
})

test.each([
	{ content: 'nothing', name: '' },
	{ content: 'a zero width space', name: '\u200b' },
])('shows a sender whose name holds $content by the address alone', ({ name }) => {
	renderHeaders([mailPerson({ role: 'from', name, email: 'maria.perez@example.com' })])

	expect(cellBeside('From:').textContent).toBe('maria.perez@example.com')
})

test('says when a mail names no sender and has no subject, with nothing to write to or copy', () => {
	renderHeaders([mailPerson({ role: 'to', name: '', email: 'info@example.com' })], '')

	expect(cellBeside('From:')).toHaveTextContent('(no sender)')
	expect(cellBeside('Subject:')).toHaveTextContent('(no subject)')
	expect(screen.queryByRole('link')).not.toBeInTheDocument()
	expect(screen.queryByRole('button')).not.toBeInTheDocument()
})
