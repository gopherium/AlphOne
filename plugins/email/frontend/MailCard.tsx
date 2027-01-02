// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	Badge,
	Card,
	CollapsibleCard,
	InitialsAvatar,
	LoadingScreen,
	LogTime,
	Stack,
	Text,
	__,
	useGraphQuery,
	useLastAnswer,
} from '@alphone/frontend-sdk'
import { bylineDate } from '@alphone/frontend-sdk/dates'
import { useEffect, useRef, useState } from 'react'

import type { MailSummaryFragment } from './gql/graphql'
import { MailBody } from './MailBody'
import { MailFiles } from './MailFiles'
import { MailHeaders } from './MailHeaders'
import { MailLoadFailure } from './MailLoadFailure'
import { MissingPartsNotice } from './MissingPartsNotice'
import { mailQuery } from './operations'
import { avatarNameOf, badgeWordsOf, previewOf, senderOf } from './words'

/** MailInThread names one mail and the thread that holds it. */
interface MailInThread {
	threadId: string
	mail: MailSummaryFragment
}

/** MailContentsProps holds the mail a card reads and whether the card is open. */
interface MailContentsProps extends MailInThread {
	isCardOpen: boolean
}

/**
 * Reads one mail each time its card opens and renders its headers, its text and its files.
 * @param props - The mail, its thread and whether its card is open.
 * @returns The mail, a spinner while it is read, or words for a mail that failed to load or left the thread.
 */
function MailContents({ threadId, mail, isCardOpen }: MailContentsProps) {
	const [mailResult] = useGraphQuery({
		query: mailQuery,
		variables: { threadId, mailId: mail.id },
		pause: !isCardOpen,
		requestPolicy: 'cache-and-network',
	})
	const answer = useLastAnswer(mailResult.error ? undefined : mailResult.data)
	const contents = answer?.emailThread?.message
	if (contents) {
		return (
			<Stack direction="column" gap="lg">
				<MailHeaders mail={contents} receivedAt={mail.receivedAt} />
				{mail.signed ? (
					<Text render={<p />} className="alphone-plugin-email-thread__weak">
						{__('This email carries a signature. AlphOne does not check it.', 'alphone-email')}
					</Text>
				) : null}
				<MissingPartsNotice mail={{ ...mail, ...contents }} />
				<MailBody mail={{ ...mail, ...contents }} />
				<MailFiles files={contents.attachments} />
			</Stack>
		)
	}
	if (mailResult.error) {
		return <MailLoadFailure />
	}
	if (answer === undefined) {
		return <LoadingScreen label={__('Loading mail…', 'alphone-email')} />
	}
	return <Text render={<p />}>{__('This email is no longer in this thread.', 'alphone-email')}</Text>
}

/**
 * Renders what the button of a card shows: who wrote the mail, how long ago, its badges and the start of its text.
 * @param props - The mail and whether its card is open.
 * @returns The content of the button, with no start of the text while the card is open.
 */
function MailCardHeader({ mail, isOpen }: { mail: MailSummaryFragment; isOpen: boolean }) {
	const preview = isOpen ? '' : previewOf(mail)
	return (
		<Stack direction="column" gap="sm">
			<Stack direction="row" gap="md" align="center">
				<InitialsAvatar name={avatarNameOf(mail)} />
				<Stack direction="column" className="alphone-plugin-email-thread__byline">
					<Stack direction="row" gap="sm" align="center" wrap="wrap">
						<Card.Title>{senderOf(mail)}</Card.Title>
						{badgeWordsOf(mail).map((word) => (
							<CollapsibleCard.HeaderDescription key={word}>
								<Badge intent="none">{word}</Badge>
							</CollapsibleCard.HeaderDescription>
						))}
					</Stack>
					<LogTime dateTime={mail.receivedAt}>{bylineDate(mail.receivedAt)}</LogTime>
				</Stack>
			</Stack>
			{preview === '' ? null : (
				<CollapsibleCard.HeaderDescription className="alphone-plugin-email-thread__preview">
					{preview}
				</CollapsibleCard.HeaderDescription>
			)}
		</Stack>
	)
}

/** MailCardProps holds the mail a card shows and how the card starts. */
interface MailCardProps extends MailInThread {
	/** isOpenAtFirst tells whether the card starts open. */
	isOpenAtFirst: boolean
	/** isFocusedAtFirst tells whether the button of the card takes the focus as the card appears. */
	isFocusedAtFirst?: boolean
}

/**
 * Renders one mail of a thread as a card that opens and closes, reading the mail each time the card opens.
 * @param props - The mail, its thread and how the card starts.
 * @returns The card.
 */
export function MailCard({ threadId, mail, isOpenAtFirst, isFocusedAtFirst = false }: MailCardProps) {
	const [isOpen, setIsOpen] = useState(isOpenAtFirst)
	const [hasBeenOpen, setHasBeenOpen] = useState(isOpenAtFirst)
	const cardRef = useRef<HTMLDivElement>(null)
	useEffect(() => {
		if (isFocusedAtFirst) {
			cardRef.current?.querySelector<HTMLElement>('[role="button"]')?.focus()
		}
	}, [isFocusedAtFirst])
	return (
		<CollapsibleCard.Root
			ref={cardRef}
			className="alphone-plugin-email-thread__card"
			open={isOpen}
			onOpenChange={(isOpenNow) => {
				setIsOpen(isOpenNow)
				setHasBeenOpen(true)
			}}
		>
			<CollapsibleCard.Header role="heading" aria-level={2}>
				<MailCardHeader mail={mail} isOpen={isOpen} />
			</CollapsibleCard.Header>
			<CollapsibleCard.Content>
				{hasBeenOpen ? <MailContents threadId={threadId} mail={mail} isCardOpen={isOpen} /> : null}
			</CollapsibleCard.Content>
		</CollapsibleCard.Root>
	)
}
