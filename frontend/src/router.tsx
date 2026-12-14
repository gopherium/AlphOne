// SPDX-License-Identifier: AGPL-3.0-or-later

import { MANAGE_USERS, listSearch } from '@alphone/frontend-sdk'
import { routerDefaults } from '@gopherium/godmin/router'
import {
	createRootRoute,
	createRoute,
	createRouter,
	lazyRouteComponent,
	redirect,
} from '@tanstack/react-router'
import type { RouterHistory } from '@tanstack/react-router'

import { CapabilityGate } from './CapabilityGate'
import { NewContactRoute } from './contactRoutes'
import { contactPanels, preloadContactPanels } from './contacts/panels'
import { LANDING } from './landing'
import { Layout } from './Layout'
import { plugins } from './plugins'
import { NewTaskRoute, TaskRoute, TasksRoute } from './taskRoutes'
import { newTaskSearch } from './tasks/newTaskSearch'

const rootRoute = createRootRoute({
	component: Layout,
})

const homeRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/',
	beforeLoad: () => {
		throw redirect({ to: LANDING })
	},
})

const tasksRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/tasks',
	validateSearch: (search: Record<string, unknown>): { date?: string } =>
		typeof search.date === 'string' ? { date: search.date } : {},
	component: TasksRoute,
})

const newTaskRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/tasks/new',
	validateSearch: newTaskSearch,
	component: NewTaskRoute,
})

const taskRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/tasks/$taskId',
	component: TaskRoute,
})

const contactsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/contacts',
	validateSearch: listSearch,
	component: lazyRouteComponent(() => import('./contacts/ContactsScreen'), 'ContactsScreen'),
})

const newContactRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/contacts/new',
	component: NewContactRoute,
})

const contactRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/contacts/$contactId',
	loader: () => preloadContactPanels(contactPanels),
	component: lazyRouteComponent(() => import('./contacts/ContactScreen'), 'ContactRoute'),
})

const adminRoute = createRoute({
	getParentRoute: () => rootRoute,
	id: 'admin',
	component: CapabilityGate,
})

const usersRoute = createRoute({
	getParentRoute: () => adminRoute,
	path: '/users',
	staticData: { capability: MANAGE_USERS },
	validateSearch: listSearch,
	component: lazyRouteComponent(() => import('./users/UsersScreen'), 'UsersScreen'),
})

const newUserRoute = createRoute({
	getParentRoute: () => adminRoute,
	path: '/users/new',
	staticData: { capability: MANAGE_USERS },
	component: lazyRouteComponent(() => import('./users/NewUserScreen'), 'NewUserRoute'),
})

const tokensRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/users/tokens',
	validateSearch: listSearch,
	component: lazyRouteComponent(() => import('./users/TokensScreen'), 'TokensScreen'),
})

const newTokenRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/users/tokens/new',
	component: lazyRouteComponent(() => import('./users/NewTokenScreen'), 'NewTokenScreen'),
})

const languageRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/language',
	component: lazyRouteComponent(() => import('./i18n/LanguageScreen'), 'LanguageScreen'),
})

const routeTree = rootRoute.addChildren([
	homeRoute,
	languageRoute,
	tasksRoute,
	newTaskRoute,
	taskRoute,
	contactsRoute,
	newContactRoute,
	contactRoute,
	adminRoute.addChildren([usersRoute, newUserRoute]),
	tokensRoute,
	newTokenRoute,
	...plugins.flatMap((plugin) => plugin.routes(rootRoute)),
])

/**
 * Creates the application router with the assembled route tree.
 * @param history - Optional router history instance for controlling navigation state.
 * @returns The configured TanStack router bound to the route tree.
 */
export function createAppRouter(history?: RouterHistory) {
	return createRouter({ ...routerDefaults(), routeTree, history })
}

declare module '@tanstack/react-router' {
	interface Register {
		router: ReturnType<typeof createAppRouter>
	}
}
