// SPDX-License-Identifier: AGPL-3.0-or-later

import { ErrorNotice, __ } from '@alphone/frontend-sdk'

/**
 * Renders the failure a screen reports when its mail could not be read.
 * @returns The error notice.
 */
export function MailLoadFailure() {
	return <ErrorNotice>{__('Mail could not be loaded.', 'alphone-email')}</ErrorNotice>
}
