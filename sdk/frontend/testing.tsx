// SPDX-License-Identifier: AGPL-3.0-or-later

import '@testing-library/jest-dom/vitest'
import { Frame, Toaster } from '@gopherium/godmin'
import { Navigation, useCanvas, useFrameLocation, useShownPath } from '@gopherium/godmin/router'
import { installTestEnvironment as installAdminTestEnvironment } from '@gopherium/godmin/testing'
import { can, sessionQueryKey } from '@gopherium/react-auth'
import {
	HttpResponse,
	installTestEnvironment as installAuthTestEnvironment,
	seedSession,
	server,
	userWithCapabilities,
} from '@gopherium/react-auth/testing'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
	Link,
	Outlet,
	RouterProvider,
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
} from '@tanstack/react-router'
import type { AnyRouter } from '@tanstack/react-router'
import { act, render } from '@testing-library/react'
import { Badge, Button, ButtonLink, Text } from '@wordpress/ui'
import { graphql as mswGraphql } from 'msw/graphql'
import type { ComponentProps, ComponentType, ReactElement } from 'react'
import { Client, fetchExchange, subscriptionExchange } from 'urql'
import { vi } from 'vitest'

import { doorbellExchange, graphCacheExchange, graphKeysOf, graphRetryExchange } from './graph'
import type { GraphClient } from './graph'
import { GraphProvider } from './GraphProvider'
import type { FrontendPlugin, MenuItem } from './index'
import { MANAGE_USERS, useSession } from './session'
import type { Capability, Role, Session } from './session'

export { HttpResponse, http, seedSession, server } from '@gopherium/react-auth/testing'
export { getAnnouncement, setViewport } from '@gopherium/godmin/testing'
export { resetLocaleData, setLocaleData } from '@wordpress/i18n'
export { delay } from 'msw'

/** graphql answers the operations sent to the graph endpoint. */
export const graphql = mswGraphql.link('/api/graphql')

/**
 * Returns the canned session holding the role, its capabilities and the roles it may give.
 * @param role - The role the account holds.
 * @param capabilities - The capabilities the role carries.
 * @param grantable - The roles the account may give another account.
 * @returns The session.
 */
function sessionFor(role: Role, capabilities: Capability[], grantable: Role[]): Session {
	return { ...userWithCapabilities(role, capabilities, grantable), capabilities, grantable }
}

/** adminSession is the canned signed-in account holding the admin role. */
export const adminSession: Session = sessionFor('admin', [MANAGE_USERS, 'manage_webhooks'], ['admin', 'member'])

/** memberSession is the canned signed-in account holding the member role. */
export const memberSession: Session = sessionFor('member', [], ['member'])

/** FakeGraph drives a graph client's subscriptions from a test. */
export interface FakeGraph {
	/** graph stands in for the client the screens and plugins consume. */
	graph: GraphClient
	/** documents lists every subscription document the client forwarded. */
	documents: string[]
	/** unsubscribes counts the subscriptions torn down so far. */
	unsubscribes: () => number
	/** emit delivers one frame to the newest subscription. */
	emit: (data: Record<string, unknown>) => void
	/** openStream announces an event stream connection to its listeners. */
	openStream: () => void
}

/**
 * Returns a graph client whose subscription frames and connections a test drives.
 * @param plugins - The plugins whose types the client's cache keys beside the core ones.
 * @returns The fake client beside the controls driving it.
 */
export function fakeGraphClient(plugins: readonly Pick<FrontendPlugin, 'id' | 'graphKeys'>[] = []): FakeGraph {
	const sinks: { next: (value: { data: Record<string, unknown> }) => void }[] = []
	const documents: string[] = []
	const listeners = new Set<() => void>()
	let torn = 0
	const doorbell = doorbellExchange()
	const client = new Client({
		url: '/api/graphql',
		fetchOptions: { credentials: 'same-origin' },
		preferGetMethod: false,
		exchanges: [
			doorbell.exchange,
			graphCacheExchange(graphKeysOf(plugins)),
			subscriptionExchange({
				forwardSubscription: (request) => {
					documents.push(String(request.query))
					return {
						subscribe: (sink) => {
							sinks.push(sink)
							return {
								unsubscribe: () => {
									torn += 1
								},
							}
						},
					}
				},
			}),
			graphRetryExchange(),
			fetchExchange,
		],
	})
	return {
		graph: {
			client,
			refetch: vi.fn(doorbell.refetch),
			onRefetch: doorbell.onRefetch,
			onStreamOpen: (listener) => {
				listeners.add(listener)
				return () => {
					listeners.delete(listener)
				}
			},
		},
		documents,
		unsubscribes: () => torn,
		emit: (data) =>
			act(() => {
				sinks.at(-1)?.next({ data })
			}),
		openStream: () =>
			act(() => {
				for (const listener of listeners) {
					listener()
				}
			}),
	}
}

/**
 * Returns the classes the outer element of a rendered tree carries.
 * @param tree - The tree to sample.
 * @returns The class names, in order.
 */
function classesOf(tree: ReactElement): string[] {
	const { container, unmount } = render(tree)
	const classes = [...(container.firstElementChild as Element).classList]
	unmount()
	return classes
}

/**
 * Returns the classes a Text renders at the given variant.
 * @param variant - The text variant to sample.
 * @returns The class names, in order.
 */
export function textClasses(variant: ComponentProps<typeof Text>['variant']): string[] {
	return classesOf(<Text variant={variant} />)
}

/**
 * Returns the classes a Badge renders at the given intent.
 * @param intent - The badge intent to sample.
 * @returns The class names, in order.
 */
export function badgeClasses(intent: ComponentProps<typeof Badge>['intent']): string[] {
	return classesOf(<Badge intent={intent}>probe</Badge>)
}

/**
 * Returns the badge that encloses the given label.
 * @param label - The element holding the badge's words.
 * @returns The badge element.
 */
export function enclosingBadge(label: HTMLElement): HTMLElement {
	return label.parentElement as HTMLElement
}

/**
 * Returns the classes a Button renders at the given variant, size and tone.
 * @param variant - The button variant to sample.
 * @param size - The button size, the default one when absent.
 * @param tone - The button tone, the brand one when absent.
 * @returns The class names, in order.
 */
export function buttonClasses(
	variant: ComponentProps<typeof Button>['variant'],
	size?: ComponentProps<typeof Button>['size'],
	tone?: ComponentProps<typeof Button>['tone'],
): string[] {
	return classesOf(
		<Button variant={variant} size={size} tone={tone}>
			probe
		</Button>,
	)
}

/**
 * Returns the classes a ButtonLink renders at the given variant, size and tone.
 * @param variant - The button variant to sample.
 * @param size - The button size, the default one when absent.
 * @param tone - The button tone, the brand one when absent.
 * @returns The class names, in order.
 */
export function buttonLinkClasses(
	variant: ComponentProps<typeof ButtonLink>['variant'],
	size?: ComponentProps<typeof ButtonLink>['size'],
	tone?: ComponentProps<typeof ButtonLink>['tone'],
): string[] {
	return classesOf(
		<ButtonLink href="#" variant={variant} size={size} tone={tone}>
			probe
		</ButtonLink>,
	)
}

/**
 * Returns the classes the given part of a card renders with.
 * @param CardPart - The card part to sample.
 * @returns The class names, in order.
 */
export function cardClasses(CardPart: ComponentType): string[] {
	return classesOf(<CardPart />)
}

/**
 * Escapes a string for use inside a regular expression.
 * @param text - The literal text.
 * @returns The escaped text.
 */
function literal(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Returns the declarations of the rule for exactly one selector in a stylesheet, at the top level or in a media block.
 * @param sheet - The text of the stylesheet.
 * @param selector - The selector of the rule.
 * @param media - The condition of the media block holding the rule, such as (max-width: 639px).
 * @returns The declarations, keyed by property.
 */
export function declarationsIn(sheet: string, selector: string, media?: string): Record<string, string> {
	const block =
		media === undefined ? sheet : (new RegExp(`\\n@media ${literal(media)} \\{([\\s\\S]*?)\\n\\}`).exec(sheet)?.[1] ?? '')
	const indent = media === undefined ? '' : '\\t'
	const body = new RegExp(`(?:^|\\n)${indent}${literal(selector)} \\{([^}]*)\\}`).exec(block)?.[1] ?? ''
	return Object.fromEntries(
		body
			.split(';')
			.map((declaration) => declaration.trim())
			.filter((declaration) => declaration !== '')
			.map((declaration) => {
				const at = declaration.indexOf(':')
				return [declaration.slice(0, at).trim(), declaration.slice(at + 1).trim()]
			}),
	)
}

/**
 * Serves admin settings whose page sizes are small enough to page a short list.
 * @param sizes - The page sizes a list offers.
 * @param size - The page size a list opens on.
 */
export function paging(sizes: number[], size: number) {
	server.use(
		graphql.query('AdminSettings', () =>
			HttpResponse.json({
				data: {
					adminSettings: {
						__typename: 'AdminSettings',
						toastMilliseconds: 6000,
						toastActionMilliseconds: 10000,
						dialogWriteTimeoutMilliseconds: 60000,
						listPageSizes: sizes,
						listPageSize: size,
						contactPageCap: 200,
						formatLocale: 'es-ES',
					},
				},
			}),
		),
	)
}

/**
 * Installs global stubs and vitest lifecycle hooks for the test environment.
 */
export function installTestEnvironment() {
	vi.stubGlobal('scrollTo', () => {})
	installAdminTestEnvironment()
	installAuthTestEnvironment()
}

/** PluginHostOptions tunes the host a plugin screen renders in. */
export interface PluginHostOptions {
	/** session is the signed-in account the host holds, read without a session request. */
	session?: Session
}

/** HostedPlugin is the fake graph a hosted plugin consumes beside the router it is mounted in. */
export interface HostedPlugin extends FakeGraph {
	/** router is the router the plugin routes are mounted in. */
	router: AnyRouter
}

/**
 * Returns the query client a plugin host holds, the session seeded and never stale when one is given.
 * @param session - The signed-in account, absent for a host holding none.
 * @returns The query client.
 */
function hostQueryClient(session?: Session): QueryClient {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
	if (session !== undefined) {
		client.setQueryDefaults(sessionQueryKey, { staleTime: Infinity })
		seedSession(client, session)
	}
	return client
}

/**
 * Renders the frame the admin draws around a plugin's screens: the bar, the menu of the plugin's rows, and the canvas.
 * @param props - The rows the plugin adds to the menu.
 * @returns The frame element.
 */
function TestHost({ nav }: { nav: readonly MenuItem[] }) {
	const session = useSession()
	return (
		<Frame.Root location={useFrameLocation()} shownPath={useShownPath()} appName="Test host">
			<Frame.Bar />
			<Frame.Sidebar>
				<Navigation
					items={nav}
					home={<Link to="/" />}
					can={(capability) => can(session, capability)}
				/>
			</Frame.Sidebar>
			<Frame.Canvas canvas={useCanvas()}>
				<Outlet />
			</Frame.Canvas>
		</Frame.Root>
	)
}

/**
 * Renders the given frontend plugin mounted at a specific route path in the admin's frame, below a toaster.
 * @param plugin - The frontend plugin whose nav and routes are mounted.
 * @param path - The initial router path to render at.
 * @param options - The session the host holds, none by default.
 * @returns The fake graph client the mounted plugin consumes, beside its router.
 */
export function renderPluginAt(plugin: FrontendPlugin, path: string, options: PluginHostOptions = {}): HostedPlugin {
	const rootRoute = createRootRoute({
		component: function TestHostFrame() {
			return <TestHost nav={plugin.nav} />
		},
	})
	const homeRoute = createRoute({
		getParentRoute: () => rootRoute,
		path: '/',
		component: function TestHostHome() {
			return <p>Test host home</p>
		},
	})
	const routeTree = rootRoute.addChildren([
		homeRoute,
		...plugin.routes(rootRoute),
	])
	const router = createRouter({
		routeTree,
		history: createMemoryHistory({ initialEntries: [path] }),
	})
	const client = hostQueryClient(options.session)
	const fake = fakeGraphClient([plugin])
	render(
		<QueryClientProvider client={client}>
			<GraphProvider graph={fake.graph}>
				<Toaster>
					<RouterProvider router={router} />
				</Toaster>
			</GraphProvider>
		</QueryClientProvider>,
	)
	return { ...fake, router }
}
