// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	Badge,
	ErrorNotice,
	ListEmpty,
	ListNoResults,
	LoadingScreen,
	NavigationItem,
	NavigationList,
	SelectControl,
	Text,
	VisuallyHidden,
	__,
	_x,
	comment,
	useGraphQuery,
} from '@alphone/frontend-sdk'
import { useSyncExternalStore } from 'react'

import { formatListTime } from './format'
import type { WhatsAppConversationsQuery } from './gql/graphql'
import { useLiveUpdates } from './live'
import { useConnectedNumbers } from './numbers'
import type { ConnectedNumber } from './numbers'
import { conversationsQuery } from './operations'

/** Conversation is one row of the list as the graph selects it. */
type Conversation = WhatsAppConversationsQuery['whatsAppConversations'][number]

/** chosenNumberKey names where the browser tab keeps the number the list is narrowed to. */
const chosenNumberKey = 'alphone-whatsapp-chosen-number'

/** chosenNumberListeners are the functions called each time the chosen number changes. */
const chosenNumberListeners = new Set<() => void>()

/** everyNumber is the value of the filter's entry for every number. */
const everyNumber = 'every-number'

/**
 * Adds a function to call each time the chosen number changes.
 * @param listener - The function to call.
 * @returns The function that removes it.
 */
function subscribeToChosenNumber(listener: () => void): () => void {
	chosenNumberListeners.add(listener)
	return () => {
		chosenNumberListeners.delete(listener)
	}
}

/**
 * Returns the chosen number the browser tab stores.
 * @returns The identifier of the number, null for every number.
 */
function storedChosenNumber(): string | null {
	return sessionStorage.getItem(chosenNumberKey)
}

/**
 * Saves the chosen number in the browser tab and tells every list.
 * @param identifier - The identifier of the number, null for every number.
 */
function saveChosenNumber(identifier: string | null) {
	if (identifier === null) {
		sessionStorage.removeItem(chosenNumberKey)
	} else {
		sessionStorage.setItem(chosenNumberKey, identifier)
	}
	chosenNumberListeners.forEach((listener) => listener())
}

/**
 * Returns the number every list in the tab is narrowed to.
 * @param selectableNumbers - The numbers the filter lists, none when it is not shown.
 * @returns The identifier of the chosen number, absent for every number.
 */
function useChosenNumber(selectableNumbers: readonly ConnectedNumber[]): string | undefined {
	const storedIdentifier = useSyncExternalStore(subscribeToChosenNumber, storedChosenNumber)
	return selectableNumbers.find((number) => number.identifier === storedIdentifier)?.identifier
}

/**
 * Returns the label each conversation status reads as.
 * @returns The labels, keyed by the status the server stores.
 */
function statusLabels(): Record<string, string> {
	return {
		open: _x('Open', 'conversation status', 'alphone-whatsapp'),
	}
}

/**
 * Renders the filter choosing which number's conversations the list shows.
 * @returns The number select.
 */
function NumberFilter({
	numbers,
	chosenNumberIdentifier,
	onChoose,
}: {
	numbers: readonly ConnectedNumber[]
	chosenNumberIdentifier: string | undefined
	onChoose: (identifier: string | null) => void
}) {
	const items = [
		{ value: everyNumber, label: __('All numbers', 'alphone-whatsapp') },
		...numbers.map((number) => ({ value: number.identifier, label: number.label || number.identifier })),
	]
	return (
		<SelectControl
			className="alphone-conversation-filter"
			label={__('Filter by number', 'alphone-whatsapp')}
			items={items}
			value={items.find((item) => item.value === (chosenNumberIdentifier ?? everyNumber))}
			onValueChange={(item) => onChoose(
				numbers.find((number) => number.identifier === item?.value)?.identifier ?? null,
			)}
		/>
	)
}

/**
 * Returns the label one conversation status reads as, the status itself when it has none.
 * @param status - The status the server stores.
 * @returns The label.
 */
function statusLabel(status: string): string {
	const labels = statusLabels()
	return Object.hasOwn(labels, status) ? labels[status] : status
}

/**
 * Renders what a row shows of one conversation.
 * @returns The conversation summary.
 */
function ConversationSummary({
	conversation,
	showsNumber,
}: {
	conversation: Conversation
	showsNumber: boolean
}) {
	return (
		<span className="alphone-conversation">
			<span className="alphone-conversation__top">
				<span className="alphone-conversation__name">
					{conversation.contact.name}
				</span>
				<time
					className="alphone-conversation__time"
					dateTime={conversation.lastActivityAt}
				>
					{formatListTime(new Date(conversation.lastActivityAt), new Date())}
				</time>
			</span>
			{showsNumber && conversation.number ? (
				<span className="alphone-conversation__number">
					<VisuallyHidden render={<span />}>
						{__('WhatsApp number', 'alphone-whatsapp')}
					</VisuallyHidden>
					{conversation.number}
				</span>
			) : null}
			<span className="alphone-conversation__bottom">
				<span className="alphone-conversation__preview">
					{conversation.lastMessagePreview ?? ''}
				</span>
				<VisuallyHidden render={<span />}>
					{__('status', 'alphone-whatsapp')}
				</VisuallyHidden>
				<Badge>{statusLabel(conversation.status)}</Badge>
			</span>
		</span>
	)
}

/**
 * Renders the failure to load the conversations, as a notice on the page or one line in the sidebar.
 * @returns The message.
 */
function ConversationsLoadFailure({ isOnPage }: { isOnPage: boolean }) {
	const message = __('Conversations could not be loaded.', 'alphone-whatsapp')
	return isOnPage ? <ErrorNotice>{message}</ErrorNotice> : <Text role="alert">{message}</Text>
}

/**
 * Renders the message of an empty list, as an empty state on the page or one line in the sidebar.
 * @returns The message.
 */
function NoConversations({
	chosenNumberIdentifier,
	isOnPage,
}: {
	chosenNumberIdentifier: string | undefined
	isOnPage: boolean
}) {
	if (isOnPage) {
		return chosenNumberIdentifier === undefined ? (
			<ListEmpty icon={comment} title={__('No conversations yet', 'alphone-whatsapp')} />
		) : (
			<ListNoResults />
		)
	}
	return (
		<Text role="status">
			{chosenNumberIdentifier === undefined
				? __('No conversations yet.', 'alphone-whatsapp')
				: __('No conversations on this number.', 'alphone-whatsapp')}
		</Text>
	)
}

/**
 * Renders the conversation rows, or a message while loading, on error, or when empty.
 * @returns The rows or the message.
 */
function ConversationRows({
	hasError,
	rows,
	chosenNumberIdentifier,
	showsNumber,
	isOnPage,
}: {
	hasError: boolean
	rows: readonly Conversation[] | undefined
	chosenNumberIdentifier: string | undefined
	showsNumber: boolean
	isOnPage: boolean
}) {
	if (hasError) {
		return <ConversationsLoadFailure isOnPage={isOnPage} />
	}
	if (!rows) {
		return <LoadingScreen label={__('Loading conversations…', 'alphone-whatsapp')} />
	}
	if (rows.length === 0) {
		return <NoConversations chosenNumberIdentifier={chosenNumberIdentifier} isOnPage={isOnPage} />
	}
	return (
		<NavigationList>
			{rows.map((conversation) => (
				<NavigationItem
					key={conversation.id}
					to="/whatsapp/conversations/$conversationId"
					params={{ conversationId: conversation.id }}
					icon={comment}
				>
					<ConversationSummary conversation={conversation} showsNumber={showsNumber} />
				</NavigationItem>
			))}
		</NavigationList>
	)
}

/**
 * Renders the conversation list, with live updates and a filter when the workspace holds more than one number.
 * @returns The filter beside the conversation rows or their message.
 */
export function ConversationList({ isOnPage = false }: { isOnPage?: boolean }) {
	useLiveUpdates()
	const numbers = useConnectedNumbers()
	const hasManyNumbers = numbers.length > 1
	const chosenNumberIdentifier = useChosenNumber(hasManyNumbers ? numbers : [])
	const [conversations] = useGraphQuery({
		query: conversationsQuery,
		variables: { number: chosenNumberIdentifier },
		requestPolicy: 'cache-and-network',
	})
	return (
		<>
			{hasManyNumbers ? (
				<NumberFilter numbers={numbers} chosenNumberIdentifier={chosenNumberIdentifier} onChoose={saveChosenNumber} />
			) : null}
			<ConversationRows
				hasError={conversations.error !== undefined}
				rows={conversations.data?.whatsAppConversations}
				chosenNumberIdentifier={chosenNumberIdentifier}
				showsNumber={hasManyNumbers}
				isOnPage={isOnPage}
			/>
		</>
	)
}
