// SPDX-License-Identifier: AGPL-3.0-or-later

import { handlers, quoteThreadId } from './handlers'

/** The email leaf routes the outline sweep renders, bound to served fixtures. */
export const paths: Record<string, string> = {
	'/email': '/email',
	'/email/threads/$threadId': `/email/threads/${quoteThreadId}`,
}

export { handlers }
