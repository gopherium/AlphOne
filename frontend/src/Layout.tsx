// SPDX-License-Identifier: AGPL-3.0-or-later

import { can, useGraph, useGraphStream, useHiddenPlugins, useSession } from '@alphone/frontend-sdk'
import { Frame } from '@gopherium/godmin'
import { Navigation, useCanvas, useFrameLocation, useShownPath } from '@gopherium/godmin/router'
import { AccountMenuItems } from '@gopherium/react-auth/wpds/account'
import { Link, Outlet } from '@tanstack/react-router'

import { LANDING } from './landing'
import { coreNav } from './menu/coreNav'
import { plugins } from './plugins'

/**
 * Renders the admin layout framing the active route.
 * @returns The layout element.
 */
export function Layout() {
	const graph = useGraph()
	useGraphStream({
		graph,
		operations: ['DayTasks', 'OverdueTasks', 'Contacts', 'ContactDetail'],
	})
	const session = useSession()
	const hiddenPluginIds = useHiddenPlugins()
	return (
		<Frame.Root location={useFrameLocation()} shownPath={useShownPath()} appName="AlphOne">
			<Frame.Bar account={session ? { name: session.name, menu: <AccountMenuItems /> } : undefined} />
			<Frame.Sidebar>
				<Navigation
					items={[...coreNav, ...plugins.flatMap((plugin) => (hiddenPluginIds.includes(plugin.id) ? [] : plugin.nav))]}
					home={<Link to={LANDING} />}
					can={(capability) => can(session, capability)}
				/>
			</Frame.Sidebar>
			<Frame.Canvas canvas={useCanvas()}>
				<Outlet />
			</Frame.Canvas>
		</Frame.Root>
	)
}
