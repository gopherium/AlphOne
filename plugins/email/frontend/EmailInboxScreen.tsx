// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	ListEmpty,
	LoadingScreen,
	PageScreen,
	SMALL_VIEWPORT,
	Stack,
	__,
	_x,
	caution,
	inbox,
	paginationOf,
	sprintf,
	useAdminSettings,
	useGraphQuery,
	useListView,
	useMediaQuery,
	useResizeObserver,
	useServerPaging,
} from '@alphone/frontend-sdk'
import type { AdminSettings, ListView, PagedView } from '@alphone/frontend-sdk'
import { DataViews } from '@alphone/frontend-sdk/dataviews'
import type { View } from '@alphone/frontend-sdk/dataviews'
import { Link } from '@tanstack/react-router'
import { useCallback, useMemo, useState } from 'react'

import './email.css'
import type { EmailInboxQuery, EmailMailboxQuery } from './gql/graphql'
import {
	inboxFields,
	newestFirst,
	oneColumnFields,
	viewToDraw,
	withColumnsOf,
	withoutColumnStyles,
} from './inboxFields'
import type { InboxThread } from './inboxFields'
import { MailLoadFailure } from './MailLoadFailure'
import { inboxQuery, mailboxQuery } from './operations'

/** ONE_COLUMN_LIST_WIDTH is the widest list, in pixels, that keeps the sender column alone. */
const ONE_COLUMN_LIST_WIDTH = 712

/** noThreads stands in for the list until the threads arrive. */
const noThreads: InboxThread[] = []

/** tableOnBothSides lays the inbox out as a table on either side of the phone breakpoint. */
const tableOnBothSides = { wide: 'table', phone: 'table' }

/**
 * Reports whether a list has room for the sender column alone.
 * @param list - The list element, 0px wide until it is laid out.
 * @returns Whether it is laid out and at most ONE_COLUMN_LIST_WIDTH wide.
 */
function isOneColumnList(list: HTMLElement): boolean {
	return list.offsetWidth > 0 && list.offsetWidth <= ONE_COLUMN_LIST_WIDTH
}

/**
 * Tells whether the inbox keeps the sender column alone.
 * @returns Whether it does, beside the ref of the list it measures.
 */
function useOneColumn(): { isOneColumn: boolean; listRef: (list: HTMLDivElement | null) => void } {
	const isSmallViewport = useMediaQuery(SMALL_VIEWPORT)
	const [isNarrowList, setIsNarrowList] = useState(false)
	const observeList = useResizeObserver<HTMLDivElement>(([entry]) =>
		setIsNarrowList(isOneColumnList(entry.target as HTMLElement)),
	)
	const listRef = useCallback(
		(list: HTMLDivElement | null) => {
			observeList(list)
			if (list !== null) {
				setIsNarrowList(isOneColumnList(list))
			}
		},
		[observeList],
	)
	return { isOneColumn: isSmallViewport || isNarrowList, listRef }
}

/**
 * Returns the part of a view the server pages by, its page size only once the admin settings name the sizes.
 * @param view - The view the list shows.
 * @param settings - The admin settings, absent until they arrive or when they could not be read.
 * @returns The page alone while the settings are missing, the page and its size once they arrive.
 */
function pagedView(view: View, settings: AdminSettings | undefined): PagedView {
	return settings === undefined ? { page: view.page } : view
}

/**
 * Reads the page of threads a view stands for, stepping by the size the graph served.
 * @param view - The view the list shows.
 * @param settings - The admin settings, absent until they arrive or when they could not be read.
 * @param waiting - Whether the list still waits for the admin settings.
 * @returns The query result.
 */
function useInboxPage(view: View, settings: AdminSettings | undefined, waiting: boolean) {
	const paging = useServerPaging(pagedView(view, settings))
	const [result] = useGraphQuery({
		query: inboxQuery,
		variables: paging.window,
		pause: waiting,
		requestPolicy: 'cache-and-network',
	})
	paging.record(result.data?.emailThreads, result.operation?.variables.limit ?? null)
	return result
}

/**
 * Renders what the inbox shows while its mailbox holds no mail.
 * @returns The empty state.
 */
function NoMail() {
	return (
		<ListEmpty
			icon={inbox}
			title={__("You're set up. No mail yet.", 'alphone-email')}
			description={__('New mail will appear here.', 'alphone-email')}
		/>
	)
}

/**
 * Renders what the inbox shows while the workspace holds no mailbox, centred in a callout box in place of the list.
 * @returns The empty state in its box.
 */
function NoMailbox() {
	return (
		<Stack className="alphone-plugin-email-inbox__callout" align="center" justify="center">
			<ListEmpty
				icon={caution}
				title={__('No mailbox is connected', 'alphone-email')}
				description={__('Mail shows here once a mailbox is connected to this workspace.', 'alphone-email')}
			/>
		</Stack>
	)
}

/** InboxTableProps holds what the table of threads draws. */
interface InboxTableProps {
	/** list is the view the address and the reader hold, beside its controls. */
	list: ListView
	/** settings are the admin settings, absent until they arrive or when they could not be read. */
	settings: AdminSettings | undefined
	/** page is the page of threads the server served, absent until it arrives. */
	page: EmailInboxQuery['emailThreads'] | undefined
	/** isLoading tells whether the page is still on its way. */
	isLoading: boolean
	/** isOneColumn tells whether the inbox keeps the sender column alone. */
	isOneColumn: boolean
}

/**
 * Renders a page of threads as a table under a header row holding the view options, each row linked to its thread.
 * @param props - The view, the admin settings, the page, whether it loads and whether the inbox keeps one column.
 * @returns The table, with the sender column alone where the inbox keeps one column.
 */
function InboxTable({ list, settings, page, isLoading, isOneColumn }: InboxTableProps) {
	const fields = useMemo(() => (isOneColumn ? oneColumnFields() : inboxFields()), [isOneColumn])
	return (
		<DataViews<InboxThread>
			data={page?.items ?? noThreads}
			paginationInfo={paginationOf(page)}
			fields={fields}
			view={viewToDraw(list.view, isOneColumn)}
			onChangeView={(changedView) =>
				list.onChangeView(isOneColumn ? withColumnsOf(changedView, list.view) : withoutColumnStyles(changedView))
			}
			defaultLayouts={list.defaultLayouts}
			renderItemLink={({ item, ...props }) => (
				<Link to="/email/threads/$threadId" params={{ threadId: item.id }} {...props} />
			)}
			isLoading={isLoading || page === undefined}
			config={settings === undefined ? undefined : { perPageSizes: settings.listPageSizes }}
			empty={<NoMail />}
		>
			<Stack className="alphone-plugin-email-inbox__header" justify="flex-end" align="center">
				<DataViews.ViewConfig />
			</Stack>
			<DataViews.Layout />
			<DataViews.Footer />
		</DataViews>
	)
}

/**
 * Reads the threads the view stands for once the admin settings name the page size, and draws them.
 * @param props - Whether the inbox keeps one column.
 * @returns The table, or the failure when the threads could not be read.
 */
function InboxList({ isOneColumn }: { isOneColumn: boolean }) {
	const { settings, failed } = useAdminSettings()
	const list = useListView({
		fields: ['subject', 'messages', 'date'],
		titleField: 'from',
		descriptionField: 'address',
		mediaField: 'avatar',
		sort: newestFirst,
		perPage: settings?.listPageSize,
		layouts: tableOnBothSides,
	})
	const isWaitingForSettings = settings === undefined && !failed
	const inboxPage = useInboxPage(list.view, settings, isWaitingForSettings)
	if (inboxPage.error) {
		return <MailLoadFailure />
	}
	return (
		<InboxTable
			list={list}
			settings={settings}
			page={inboxPage.data?.emailThreads}
			isLoading={isWaitingForSettings || inboxPage.fetching}
			isOneColumn={isOneColumn}
		/>
	)
}

/** InboxContentProps holds what the inbox picks its content from. */
interface InboxContentProps {
	/** hasMailboxFailed tells whether the mailbox read failed. */
	hasMailboxFailed: boolean
	/** mailbox is the mailbox read, absent until it arrives. */
	mailbox: EmailMailboxQuery | undefined
	/** isOneColumn tells whether the inbox keeps the sender column alone. */
	isOneColumn: boolean
}

/**
 * Renders the inbox's content: the failure, a spinner, the state with no mailbox, or the list of threads.
 * @param props - Whether the mailbox read failed, the mailbox read and whether the inbox keeps one column.
 * @returns The content, or the spinner until the mailbox read answers.
 */
function InboxContent({ hasMailboxFailed, mailbox, isOneColumn }: InboxContentProps) {
	if (hasMailboxFailed) {
		return <MailLoadFailure />
	}
	if (mailbox === undefined) {
		return <LoadingScreen label={__('Loading mail…', 'alphone-email')} />
	}
	if (mailbox.emailMailbox === null) {
		return <NoMailbox />
	}
	return <InboxList isOneColumn={isOneColumn} />
}

/**
 * Returns the sentence under the title naming the mailbox the inbox reads.
 * @param mailbox - The mailbox read, absent until it arrives.
 * @returns The sentence, or nothing while no mailbox is known.
 */
function subtitleOf(mailbox: EmailMailboxQuery | undefined): string | undefined {
	const address = mailbox?.emailMailbox?.address
	if (address === undefined) {
		return undefined
	}
	return sprintf(__('Read the mail of %(address)s in one place.', 'alphone-email'), { address })
}

/**
 * Renders the workspace's mail as a list of threads, the newest first.
 * @returns The inbox screen.
 */
export function EmailInboxScreen() {
	const [mailbox] = useGraphQuery({ query: mailboxQuery, requestPolicy: 'cache-and-network' })
	const { isOneColumn, listRef } = useOneColumn()

	return (
		<PageScreen
			className={`alphone-plugin-email-inbox${isOneColumn ? ' alphone-plugin-email-inbox--one-column' : ''}`}
			title={_x('Email', 'admin section', 'alphone-email')}
			subtitle={subtitleOf(mailbox.data)}
			isList
			listLabel={__('Inbox', 'alphone-email')}
			listRef={listRef}
		>
			<InboxContent
				hasMailboxFailed={mailbox.error !== undefined}
				mailbox={mailbox.data}
				isOneColumn={isOneColumn}
			/>
		</PageScreen>
	)
}
