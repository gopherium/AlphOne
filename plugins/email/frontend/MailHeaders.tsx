// SPDX-License-Identifier: AGPL-3.0-or-later

import { CopyButton, Link, Stack, __ } from '@alphone/frontend-sdk'
import type { ReactNode } from 'react'

import { dateAndTimeOf, nameAndAddressOf, subjectOf, visibleTextOf } from './words'

/** MailPerson is one person a mail names, beside where the mail names them. */
export interface MailPerson {
	/** role is from, reply_to, to, cc or bcc. */
	role: string
	name: string
	email: string
}

/**
 * Returns the address that starts a new mail to a person.
 * @param email - The person's address.
 * @returns The mailto address, the characters a link cannot hold encoded.
 */
function mailtoAddress(email: string): string {
	return `mailto:${encodeURIComponent(email).replaceAll('%40', '@')}`
}

/**
 * Renders one header of a mail as a table row.
 * @param props - The label and the value.
 * @returns The row.
 */
function HeaderRow({ label, children }: { label: string; children: ReactNode }) {
	return (
		<tr>
			<th scope="row">{label}</th>
			<td>{children}</td>
		</tr>
	)
}

/**
 * Renders the people a mail names in one role as a table row.
 * @param props - The label and the people.
 * @returns The row, or nothing for a role the mail gives nobody.
 */
function PeopleRow({ label, people }: { label: string; people: MailPerson[] }) {
	if (people.length === 0) {
		return null
	}
	return <HeaderRow label={label}>{people.map(nameAndAddressOf).join(', ')}</HeaderRow>
}

/**
 * Renders the sender of a mail as a name, a link that writes to the address and a button that copies it.
 * @param props - The sender, absent when the mail names none.
 * @returns The sender, or fixed words for a mail that names none.
 */
function Sender({ sender }: { sender: MailPerson | undefined }) {
	if (sender === undefined) {
		return __('(no sender)', 'alphone-email')
	}
	const name = visibleTextOf(sender.name)
	const address = visibleTextOf(sender.email)
	return (
		<Stack direction="row" align="center" gap="sm" wrap="wrap">
			{name === '' ? null : <span>{name}</span>}
			<Link href={mailtoAddress(address)} tone="neutral">
				{address}
			</Link>
			<CopyButton text={address} />
		</Stack>
	)
}

/** MailHeadersProps holds what the headers of a mail are drawn from. */
interface MailHeadersProps {
	mail: { subject: string; participants: MailPerson[] }
	/** receivedAt is when the mailbox received the mail. */
	receivedAt: string
}

/**
 * Renders who wrote a mail, who got it, its subject and its date as a table of two columns.
 * @param props - The mail and when the mailbox received it.
 * @returns The table, with no row for a role the mail gives nobody and no reply address that is the sender's own.
 */
export function MailHeaders({ mail, receivedAt }: MailHeadersProps) {
	const peopleIn = (role: string) => mail.participants.filter((person) => person.role === role)
	const sender = peopleIn('from').at(0)
	const senderAddress = sender?.email.toLowerCase()
	const otherPeopleToReplyTo = peopleIn('reply_to').filter((person) => person.email.toLowerCase() !== senderAddress)
	return (
		<table className="alphone-plugin-email-thread__headers">
			<tbody>
				<HeaderRow label={__('From:', 'alphone-email')}>
					<Sender sender={sender} />
				</HeaderRow>
				<PeopleRow label={__('Reply-To:', 'alphone-email')} people={otherPeopleToReplyTo} />
				<PeopleRow label={__('To:', 'alphone-email')} people={peopleIn('to')} />
				<PeopleRow label={__('Cc:', 'alphone-email')} people={peopleIn('cc')} />
				<PeopleRow label={__('Bcc:', 'alphone-email')} people={peopleIn('bcc')} />
				<HeaderRow label={__('Subject:', 'alphone-email')}>{subjectOf(mail)}</HeaderRow>
				<HeaderRow label={__('Date:', 'alphone-email')}>{dateAndTimeOf(receivedAt)}</HeaderRow>
			</tbody>
		</table>
	)
}
