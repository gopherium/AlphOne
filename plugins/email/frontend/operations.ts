// SPDX-License-Identifier: AGPL-3.0-or-later

import { graphql } from './gql'

export const mailboxQuery = graphql(`
	query EmailMailbox {
		emailMailbox {
			id
			address
			aliases
		}
	}
`)

export const inboxQuery = graphql(`
	query EmailInbox($limit: Int, $offset: Int) {
		emailThreads(limit: $limit, offset: $offset) {
			total
			limit
			items {
				id
				subject
				lastMessageAt
				messageCount
				hasAttachments
				latest {
					id
					from {
						name
						email
					}
					snippet
					direction
					encrypted
					signed
					bodyState
				}
			}
		}
	}
`)

/** @public The fields every document that lists the mails of a thread selects. */
export const mailSummaryFragment = graphql(`
	fragment MailSummary on EmailMessage {
		id
		from {
			name
			email
		}
		receivedAt
		snippet
		direction
		encrypted
		signed
		bodyState
	}
`)

export const threadQuery = graphql(`
	query EmailThread($id: UUID!, $limit: Int, $offset: Int) {
		emailThread(id: $id) {
			id
			subject
			firstMessageAt
			lastMessageAt
			messageCount
			messages(limit: $limit, offset: $offset) {
				...MailSummary
			}
		}
	}
`)

export const mailQuery = graphql(`
	query EmailMail($threadId: UUID!, $mailId: UUID!) {
		emailThread(id: $threadId) {
			id
			message(id: $mailId) {
				id
				subject
				skippedParts
				rawState
				rawSize
				originalPath
				body {
					text
				}
				participants {
					role
					name
					email
				}
				attachments {
					id
					filename
					contentType
					size
					state
					downloadPath
				}
			}
		}
	}
`)

export const contactMailQuery = graphql(`
	query EmailContactMail($contactId: UUID!, $limit: Int, $offset: Int) {
		emailContactMessages(contactId: $contactId, limit: $limit, offset: $offset) {
			total
			items {
				id
				threadId
				subject
				from {
					name
					email
				}
				receivedAt
				direction
			}
		}
	}
`)
