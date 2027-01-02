// SPDX-License-Identifier: AGPL-3.0-or-later

import { Notice, __ } from '@alphone/frontend-sdk'

import { missingPartsSentences } from './words'

/**
 * Renders what a card says about a mail it does not show or keep whole, beside a link to the original.
 * @param props - The mail.
 * @returns One notice, with no link when the original is not kept, or nothing for a mail shown and kept whole.
 */
export function MissingPartsNotice({ mail }: { mail: Parameters<typeof missingPartsSentences>[0] }) {
	const sentences = missingPartsSentences(mail)
	if (sentences.length === 0) {
		return null
	}
	return (
		<Notice.Root intent="info">
			<Notice.Description>{sentences.join(' ')}</Notice.Description>
			{mail.originalPath === null ? null : (
				<Notice.Actions>
					<Notice.ActionLink href={mail.originalPath} download>
						{__('Download the original', 'alphone-email')}
					</Notice.ActionLink>
				</Notice.Actions>
			)}
		</Notice.Root>
	)
}
