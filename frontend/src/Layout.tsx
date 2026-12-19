// SPDX-License-Identifier: AGPL-3.0-or-later

import { can, Text, useGraph, useGraphStream, useHiddenPlugins, useSession } from '@alphone/frontend-sdk'
import { Frame } from '@gopherium/godmin'
import { Navigation, useCanvas, useFrameLocation } from '@gopherium/godmin/router'
import { AccountPanel } from '@gopherium/react-auth/wpds'
import { Link, Outlet } from '@tanstack/react-router'

import { AccountLinks } from './AccountLinks'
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
		<Frame.Root location={useFrameLocation()}>
			<Frame.Sidebar
				brand={<Text variant="heading-lg">{'AlphOne'}</Text>}
				footer={
					<>
						<AccountPanel />
						<AccountLinks links={plugins.flatMap((plugin) => plugin.accountLinks ?? [])} />
					</>
				}
			>
				<Navigation
					title={'AlphOne'}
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
