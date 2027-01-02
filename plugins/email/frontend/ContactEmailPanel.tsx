// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	Badge,
	Link,
	LoadMore,
	LoadingScreen,
	LogItem,
	LogList,
	LogTime,
	SectionTitle,
	Stack,
	Text,
	__,
	_x,
	useAdminSettings,
	useOffsetPages,
} from '@alphone/frontend-sdk'
import { Link as RouterLink } from '@tanstack/react-router'
import { useId } from 'react'

import type { EmailContactMailQuery } from './gql/graphql'
import { MailLoadFailure } from './MailLoadFailure'
import { contactMailQuery } from './operations'
import { dateAndTimeOf, senderOf, subjectOf } from './words'

/** ContactMail is one mail as the list of a contact shows it. */
type ContactMail = EmailContactMailQuery['emailContactMessages']['items'][number]

/**
 * Renders one mail as a row: its subject linked to its thread, a Sent badge on a sent one, its sender and when it came.
 * @param props - The mail.
 * @returns The row.
 */
function ContactMailItem({ mail }: { mail: ContactMail }) {
	return (
		<LogItem
			label={
				<Stack direction="row" gap="sm" align="center" wrap="wrap">
					<Text>
						<Link
							render={
								<RouterLink
									to="/email/threads/$threadId"
									params={{ threadId: mail.threadId }}
									search={{ mail: mail.id }}
								/>
							}
						>
							{subjectOf(mail)}
						</Link>
					</Text>
					{mail.direction === 'outbound' ? <Badge intent="none">{__('Sent', 'alphone-email')}</Badge> : null}
				</Stack>
			}
		>
			<Stack direction="row" gap="sm" align="center" wrap="wrap">
				<Text variant="body-sm">{senderOf(mail)}</Text>
				<LogTime dateTime={mail.receivedAt}>{dateAndTimeOf(mail.receivedAt)}</LogTime>
			</Stack>
		</LogItem>
	)
}

/**
 * Reads the mail of a contact a page at a time and renders it as a list, the newest first.
 * @param props - The contact and the id of the heading that names the list.
 * @returns The list, or what stands in for it while it loads, after it failed to load or when there is no mail.
 */
function ContactMailList({ contactId, headingId }: { contactId: string; headingId: string }) {
	const { settings, failed } = useAdminSettings()
	const isWaitingForSettings = settings === undefined && !failed
	const pages = useOffsetPages({
		query: contactMailQuery,
		variables: { contactId, limit: settings?.listPageSize },
		select: ({ emailContactMessages }) => emailContactMessages,
		pause: isWaitingForSettings,
	})
	if (isWaitingForSettings || pages.isPending) {
		return <LoadingScreen label={__('Loading mail…', 'alphone-email')} />
	}
	const failure = pages.isError ? <MailLoadFailure /> : null
	if (pages.rows.length === 0) {
		return failure ?? <Text role="status">{__('No email with this contact yet.', 'alphone-email')}</Text>
	}
	return (
		<>
			<LogList aria-labelledby={headingId}>
				{pages.rows.map((mail) => (
					<ContactMailItem key={mail.id} mail={mail} />
				))}
			</LogList>
			<LoadMore query={pages}>{__('Load more mail', 'alphone-email')}</LoadMore>
			{failure}
		</>
	)
}

/**
 * Renders the mail linked to one contact under its own heading.
 * @param props - The contact whose mail the panel lists.
 * @returns The panel.
 */
export function ContactEmailPanel({ contactId }: { contactId: string }) {
	const headingId = useId()
	return (
		<Stack direction="column" gap="sm">
			<SectionTitle id={headingId}>{_x('Email', 'admin section', 'alphone-email')}</SectionTitle>
			<ContactMailList contactId={contactId} headingId={headingId} />
		</Stack>
	)
}
