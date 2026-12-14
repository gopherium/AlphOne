// SPDX-License-Identifier: AGPL-3.0-or-later

import { Notice, __ } from '@alphone/frontend-sdk'
import type { MouseEvent, RefObject } from 'react'

/** SaveFailedNoticeProps are the server's words, undefined while no save failed, and the ref of the Save button. */
interface SaveFailedNoticeProps {
	failureMessage: string | undefined
	saveButtonRef: RefObject<HTMLButtonElement | null>
}

/**
 * Renders the notice of a failed save with the server's words and Try again, in a list that stays mounted.
 * @param props - The server's words about the failed save, and the ref of the page's Save changes button.
 * @returns The notice list, empty while no save failed.
 */
export function SaveFailedNotice({ failureMessage, saveButtonRef }: SaveFailedNoticeProps) {
	const retrySave = (event: MouseEvent<HTMLButtonElement>) => {
		const retryButton = event.currentTarget
		saveButtonRef.current?.form?.requestSubmit()
		const { activeElement, body } = retryButton.ownerDocument
		if (activeElement === retryButton || activeElement === body) {
			saveButtonRef.current?.focus()
		}
	}
	return (
		<Notice.List style={failureMessage === undefined ? { display: 'contents' } : undefined}>
			{failureMessage !== undefined && (
				<Notice.Root intent="error">
					<Notice.Title>{__('Your changes couldn’t be saved.', 'alphone')}</Notice.Title>
					{failureMessage !== '' && <Notice.Description>{failureMessage}</Notice.Description>}
					<Notice.Actions>
						<Notice.ActionButton onClick={retrySave}>{__('Try again', 'alphone')}</Notice.ActionButton>
					</Notice.Actions>
				</Notice.Root>
			)}
		</Notice.List>
	)
}
