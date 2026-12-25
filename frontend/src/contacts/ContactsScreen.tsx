// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	ButtonLink,
	ErrorNotice,
	ListEmpty,
	ListNoResults,
	PageScreen,
	__,
	openOnTap,
	paginationOf,
	people,
	useAdminSettings,
	useDialogRun,
	useGraph,
	useGraphQuery,
	useListRun,
	useListView,
	useServerPaging,
} from '@alphone/frontend-sdk'
import type { AdminSettings, PagedView, PageWindow } from '@alphone/frontend-sdk'
import { DataViews } from '@alphone/frontend-sdk/dataviews'
import type { View } from '@alphone/frontend-sdk/dataviews'
import { Link, useNavigate } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { ContactPageQueryVariables } from '../gql/graphql'
import { RenameContactDialog } from './ContactModals'
import { useContactActions } from './contactActions'
import { contactFields } from './contactFields'
import type { ContactRow } from './contactFields'
import { contactPageQuery } from './operations'

/** noContacts stands in for the list until the contacts arrive. */
const noContacts: ContactRow[] = []

/**
 * Renders what the list shows when no contact is on it.
 * @param props - Whether a search or a filter narrowed the list.
 * @returns The empty state.
 */
function ContactsEmpty({ narrowed }: { narrowed: boolean }) {
	if (narrowed) {
		return <ListNoResults />
	}
	return (
		<ListEmpty
			icon={people}
			title={__('No contacts yet', 'alphone')}
			actions={
				<ButtonLink variant="solid" render={<Link to="/contacts/new" />}>
					{__('Add Contact', 'alphone')}
				</ButtonLink>
			}
		/>
	)
}

/**
 * Returns the channels the view narrows the contacts to.
 * @param filters - The filters the view holds.
 * @returns The channels picked, or null when none is.
 */
function channelsOf(filters: View['filters']): string[] | null {
	const picked = filters
		?.filter((filter) => filter.field === 'channels')
		.flatMap((filter) => (filter.value as string[] | undefined) ?? [])
	return picked?.length ? picked : null
}

/**
 * Returns the part of a view the server pages by, its page size only once the admin settings name the sizes.
 * @param view - The view the list shows.
 * @param settings - The admin settings, absent until they arrive or when they could not be read.
 * @returns The page alone while the settings are missing, so the graph serves its default size.
 */
function pagedView(view: View, settings: AdminSettings | undefined): PagedView {
	return settings === undefined ? { page: view.page } : view
}

/**
 * Builds the contact page request a view stands for.
 * @param view - The view the list shows.
 * @param rows - The limit and offset of the page.
 * @returns The variables of the contact page query.
 */
function pageVariables(view: View, rows: PageWindow): ContactPageQueryVariables {
	return {
		q: view.search || null,
		channels: channelsOf(view.filters),
		orderBy: view.sort?.field === 'name' ? 'NAME' : 'CREATED_AT',
		order: view.sort?.direction === 'asc' ? 'ASC' : 'DESC',
		...rows,
	}
}

/**
 * Reads the contact page a view stands for, stepping by the size the graph served.
 * @param view - The view the list shows.
 * @param settings - The admin settings, absent until they arrive or when they could not be read.
 * @param isWaitingForSettings - Whether the list still waits for the admin settings.
 * @returns The query result, the variables it was asked with, whether it loads, and the reload of the page on show.
 */
function useContactPage(view: View, settings: AdminSettings | undefined, isWaitingForSettings: boolean) {
	const graph = useGraph()
	const paging = useServerPaging(pagedView(view, settings), settings?.contactPageCap)
	const variables = pageVariables(view, paging.window)
	const [result] = useGraphQuery({
		query: contactPageQuery,
		variables,
		pause: isWaitingForSettings,
		requestPolicy: 'cache-and-network',
	})
	paging.record(result.data?.contactPage, result.operation?.variables.limit ?? null)
	const latestPageVariables = useRef(variables)
	useEffect(() => {
		latestPageVariables.current = variables
	}, [variables])
	const reload = useCallback(
		() =>
			graph.client
				.query(contactPageQuery, latestPageVariables.current, { requestPolicy: 'network-only' })
				.toPromise(),
		[graph],
	)
	const isLoading = result.fetching || (result.data === undefined && result.error === undefined)
	return { result, variables, isLoading, reload }
}

/**
 * Reports whether a search or a filter narrows the contacts a request asks for.
 * @param variables - The variables of the contact page query.
 * @returns Whether the request is narrowed.
 */
function narrowedBy(variables: ContactPageQueryVariables): boolean {
	return variables.q !== null || variables.channels !== null
}

/**
 * Renders the contacts as a list the server searches, filters, sorts and pages, with the actions each row offers.
 * @returns The contacts screen.
 */
export function ContactsScreen() {
	const { settings, failed: hasSettingsError } = useAdminSettings()
	const listView = useListView({
		fields: ['channels', 'created'],
		titleField: 'name',
		descriptionField: 'identity',
		mediaField: 'avatar',
		sort: { field: 'created', direction: 'desc' },
		perPage: settings?.listPageSize,
	})
	const isWaitingForSettings = settings === undefined && !hasSettingsError
	const { result, variables, isLoading, reload } = useContactPage(listView.view, settings, isWaitingForSettings)
	const { run, refreshing: isRefreshing, region } = useListRun('contacts', listView.onChangeSelection)
	const write = useDialogRun<ContactRow>(run, reload)
	const [contactToRename, setContactToRename] = useState<ContactRow>()
	const actions = useContactActions(setContactToRename)
	const navigate = useNavigate()
	const onChangeSelection = openOnTap(listView, (contactId) => {
		void navigate({ to: '/contacts/$contactId', params: { contactId } })
	})
	const fields = useMemo(() => contactFields(), [])
	const page = result.data?.contactPage

	return (
		<PageScreen
			title={__('Contacts', 'alphone')}
			headingLevel={2}
			subtitle={__('Manage the people you work with and how to reach them.', 'alphone')}
			actions={
				<ButtonLink variant="solid" size="compact" render={<Link to="/contacts/new" />}>
					{__('Add Contact', 'alphone')}
				</ButtonLink>
			}
			list
			listLabel={__('Contacts', 'alphone')}
			listRef={region}
		>
			{result.error ? (
				<ErrorNotice>{__('Contacts could not be loaded.', 'alphone')}</ErrorNotice>
			) : (
				<DataViews<ContactRow>
					data={page?.items ?? noContacts}
					paginationInfo={paginationOf(page)}
					fields={fields}
					view={listView.view}
					onChangeView={listView.onChangeView}
					defaultLayouts={listView.defaultLayouts}
					selection={listView.selection}
					onChangeSelection={onChangeSelection}
					renderItemLink={({ item, ...props }) => (
						<Link to="/contacts/$contactId" params={{ contactId: item.id }} {...props} />
					)}
					actions={actions}
					isLoading={isLoading || isRefreshing}
					searchLabel={__('Search contacts…', 'alphone')}
					config={settings === undefined ? undefined : { perPageSizes: settings.listPageSizes }}
					empty={<ContactsEmpty narrowed={narrowedBy(variables)} />}
				/>
			)}
			{contactToRename ? (
				<RenameContactDialog contact={contactToRename} write={write} onClose={() => setContactToRename(undefined)} />
			) : null}
		</PageScreen>
	)
}
