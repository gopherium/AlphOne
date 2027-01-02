// SPDX-License-Identifier: AGPL-3.0-or-later

import { listSearch } from '@alphone/frontend-sdk'
import { createRoute, lazyRouteComponent } from '@tanstack/react-router'
import type { AnyRoute } from '@tanstack/react-router'

/** ThreadSearch is what the address of a thread holds beside the thread's id. */
interface ThreadSearch {
	/** mail is the id of the mail the page opens on, absent for the newest one. */
	mail?: string
}

/**
 * Returns the part of an address search a thread page reads.
 * @param search - The search as the address holds it.
 * @returns The mail to open, or nothing when the address names none.
 */
function threadSearch(search: Record<string, unknown>): ThreadSearch {
	return typeof search.mail === 'string' ? { mail: search.mail } : {}
}

/**
 * Builds the email plugin's routes under the given parent route.
 * @param parent - The parent route the email routes are mounted beneath.
 * @returns The email routes.
 */
export function routes(parent: AnyRoute): AnyRoute[] {
	const inboxRoute = createRoute({
		getParentRoute: () => parent,
		path: '/email',
		validateSearch: listSearch,
		component: lazyRouteComponent(() => import('./EmailInboxScreen'), 'EmailInboxScreen'),
	})
	const threadRoute = createRoute({
		getParentRoute: () => parent,
		path: '/email/threads/$threadId',
		validateSearch: threadSearch,
		component: lazyRouteComponent(() => import('./EmailThreadScreen'), 'EmailThreadRouteScreen'),
	})
	return [inboxRoute, threadRoute]
}
