// SPDX-License-Identifier: AGPL-3.0-or-later

import { ListEmpty, PageScreen, SMALL_VIEWPORT, __, comment, useMediaQuery } from '@alphone/frontend-sdk'

import { ConversationList } from './ConversationList'
import './whatsapp.css'

/**
 * Renders the prompt to pick a conversation, or the conversations themselves while the sidebar is a drawer.
 * @returns The conversations page.
 */
export function ConversationsScreen() {
	const isSmallViewport = useMediaQuery(SMALL_VIEWPORT)
	return (
		<PageScreen
			title={__('Conversations', 'alphone-whatsapp')}
			headingLevel={2}
			className="alphone-plugin-whatsapp-conversations"
		>
			{isSmallViewport ? (
				<ConversationList isOnPage />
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
