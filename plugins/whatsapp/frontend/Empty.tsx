// SPDX-License-Identifier: AGPL-3.0-or-later

import { ListEmpty, PageScreen, SMALL_VIEWPORT, __, comment, useMediaQuery } from '@alphone/frontend-sdk'

import { ConversationList } from './ConversationList'

/**
 * Renders the WhatsApp canvas placeholder shown until a conversation is chosen.
 * On a narrow viewport the sidebar folds into a drawer, so the conversation list
 * is shown on the page instead of the empty state.
 * @returns The conversation list on a narrow viewport, the empty-state message otherwise.
 */
export function Empty() {
	const narrow = useMediaQuery(SMALL_VIEWPORT)
	return (
		<PageScreen title={__('Conversations', 'alphone-whatsapp')} headingLevel={2}>
			{narrow ? (
				<ConversationList />
			) : (
				<ListEmpty
					icon={comment}
					title={__('No conversation selected', 'alphone-whatsapp')}
					description={__('Pick one from the list to read its messages.', 'alphone-whatsapp')}
				/>
			)}
		</PageScreen>
	)
}
