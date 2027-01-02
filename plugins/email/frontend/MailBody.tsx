// SPDX-License-Identifier: AGPL-3.0-or-later

import { Text } from '@alphone/frontend-sdk'

import { emptyTextWords } from './words'

/** MailBodyProps holds the text of a mail beside what says whether that is the text its reader expects. */
interface MailBodyProps {
	mail: {
		body: { text: string }
		bodyState: string
		encrypted: boolean
		signed: boolean
		skippedParts: number
	}
}

/**
 * Renders the text of a mail with its line breaks.
 * @param props - The mail.
 * @returns The text, fixed words for a mail that holds none, or nothing for a mail whose text cannot be shown.
 */
export function MailBody({ mail }: MailBodyProps) {
	if (mail.encrypted || mail.bodyState === 'headers_only') {
		return null
	}
	const text = mail.body.text.trim()
	if (text === '') {
		return (
			<Text render={<p />} className="alphone-plugin-email-thread__weak">
				{emptyTextWords(mail)}
			</Text>
		)
	}
	return (
		<Text render={<div />} className="alphone-plugin-email-thread__text">
			{text}
		</Text>
	)
}
