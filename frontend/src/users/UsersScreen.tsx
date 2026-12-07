// SPDX-License-Identifier: AGPL-3.0-or-later

import '@alphone/frontend-sdk/dataviews'
import { useAdminSettings, useListView } from '@alphone/frontend-sdk'
import { startDatesInDisplayLocale } from '@alphone/frontend-sdk/dataviews'
import { offeredSize } from '@gopherium/godmin'
import { UsersPage, usersListDefaults } from '@gopherium/react-auth/wpds/users'
import { Link } from '@tanstack/react-router'
import { useMemo } from 'react'

import { accountErrorMessages } from './errorMessages'
import { roleLabels } from './roles'
import { UserTabs } from './UserTabs'

/**
 * Renders the account administration screen, the shared users list over the view the address holds.
 * @returns The users screen.
 */
export function UsersScreen() {
	startDatesInDisplayLocale()
	const { settings, failed: isSettingsReadFailed } = useAdminSettings()
	const pageSizes = settings?.listPageSizes
	const pageSize = settings?.listPageSize
	const roleLabelsByName = useMemo(() => roleLabels(), [])
	const errorMessages = useMemo(() => accountErrorMessages(), [])
	const list = useListView(usersListDefaults({ perPage: pageSize }))
	const view = { ...list.view, perPage: offeredSize(list.view.perPage, pageSizes, pageSize) }
	return (
		<UsersPage
			list={{ ...list, view }}
			pageSizes={pageSizes}
			sizesFailed={isSettingsReadFailed}
			roleLabels={roleLabelsByName}
			errorMessages={errorMessages}
			addLink={<Link to="/users/new" />}
			tabs={<UserTabs current="users" />}
			headingLevel={2}
		/>
	)
}
