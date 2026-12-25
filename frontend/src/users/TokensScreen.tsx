// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	ButtonLink,
	ErrorNotice,
	ListEmpty,
	ListNoResults,
	PageScreen,
	__,
	can,
	key,
	useAdminSettings,
	useBulkRun,
	useGraph,
	useGraphQuery,
	useListRun,
	useListView,
	useSession,
} from '@alphone/frontend-sdk'
import { DataViews, filterSortAndPaginate } from '@alphone/frontend-sdk/dataviews'
import { useCanAccess } from '@gopherium/godmin/router'
import { usersMenuItem } from '@gopherium/react-auth/wpds'
import { Link } from '@tanstack/react-router'
import { useCallback, useMemo, useState } from 'react'
import type { ReactNode } from 'react'

import { RevokeDialog } from './TokenModals'
import { UserTabs } from './UserTabs'
import { useTokenActions } from './tokenActions'
import { tokenFields } from './tokenFields'
import type { ApiToken } from './tokenFields'
import { apiTokensQuery } from './tokenOperations'

/** noTokens stands in for the list until the tokens arrive. */
const noTokens: ApiToken[] = []

/**
 * Renders what the list shows when no token is on it.
 * @param props - Whether tokens exist that the view narrowed away.
 * @returns The empty state.
 */
function TokensEmpty({ narrowed }: { narrowed: boolean }) {
	if (narrowed) {
		return <ListNoResults />
	}
	return (
		<ListEmpty
			icon={key}
			title={__('No API tokens yet', 'alphone')}
			actions={
				<ButtonLink variant="solid" render={<Link to="/users/tokens/new" />}>
					{__('Add Token', 'alphone')}
				</ButtonLink>
			}
		/>
	)
}

/**
 * Returns the title and tabs of the tokens page, the ones of the users page for a reader who opens Users.
 * @param opensUsers - Whether the reader may open the Users screen.
 * @returns The page title, and the tabs when the page has them.
 */
function tokensHeading(opensUsers: boolean): { title: string; tabs?: ReactNode } {
	if (opensUsers) {
		return { title: __('Users', 'alphone'), tabs: <UserTabs current="tokens" /> }
	}
	return { title: __('API tokens', 'alphone') }
}

/**
 * Renders the caller's own API tokens as a list to search, filter, sort and page, each one revocable.
 * @returns The tokens screen.
 */
export function TokensScreen() {
	const session = useSession()
	const heading = tokensHeading(useCanAccess((capability) => can(session, capability))(usersMenuItem))
	const graph = useGraph()
	const [result] = useGraphQuery({
		query: apiTokensQuery,
		requestPolicy: 'cache-and-network',
	})
	const { settings, failed: hasSettingsError } = useAdminSettings()
	const listView = useListView({
		fields: ['created', 'lastUsed', 'expires'],
		titleField: 'name',
		descriptionField: 'scopes',
		sort: { field: 'created', direction: 'desc' },
		perPage: settings?.listPageSize,
	})
	const { run, refreshing: isRefreshing, region } = useListRun('tokens', listView.onChangeSelection)
	const reload = useCallback(
		() => graph.client.query(apiTokensQuery, {}, { requestPolicy: 'network-only' }).toPromise(),
		[graph],
	)
	const writeEachToken = useBulkRun<ApiToken>(run, reload)
	const [tokensToRevoke, setTokensToRevoke] = useState<ApiToken[]>()
	const actions = useTokenActions(setTokensToRevoke)
	const tokens = result.data?.apiTokens ?? noTokens
	const fields = useMemo(() => tokenFields(tokens), [tokens])
	const page = filterSortAndPaginate(tokens, listView.view, fields)
	const isWaitingForPageSize = listView.view.perPage === undefined && !hasSettingsError

	return (
		<PageScreen
			title={heading.title}
			headingLevel={2}
			subtitle={__('Manage the tokens your programs sign in with.', 'alphone')}
			actions={
				<ButtonLink variant="solid" size="compact" render={<Link to="/users/tokens/new" />}>
					{__('Add Token', 'alphone')}
				</ButtonLink>
			}
			tabs={heading.tabs}
			list
			listLabel={__('API tokens', 'alphone')}
			listRef={region}
		>
			{result.error ? (
				<ErrorNotice>{__('Tokens could not be loaded.', 'alphone')}</ErrorNotice>
			) : (
				<DataViews<ApiToken>
					data={page.data}
					paginationInfo={page.paginationInfo}
					fields={fields}
					view={listView.view}
					onChangeView={listView.onChangeView}
					defaultLayouts={listView.defaultLayouts}
					selection={listView.selection}
					onChangeSelection={listView.onChangeSelection}
					actions={actions}
					isLoading={result.data === undefined || isWaitingForPageSize || isRefreshing}
					searchLabel={__('Search tokens…', 'alphone')}
					config={settings === undefined ? undefined : { perPageSizes: settings.listPageSizes }}
					empty={<TokensEmpty narrowed={tokens.length > 0} />}
				/>
			)}
			{tokensToRevoke ? (
				<RevokeDialog tokens={tokensToRevoke} bulk={writeEachToken} onClose={() => setTokensToRevoke(undefined)} />
			) : null}
		</PageScreen>
	)
}
