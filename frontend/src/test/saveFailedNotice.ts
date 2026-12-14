// SPDX-License-Identifier: AGPL-3.0-or-later

import { screen } from '@testing-library/react'

/** failureTitle is the title of the failed save notice. */
export const failureTitle = 'Your changes couldn’t be saved.'

/**
 * Returns the title of the failed save notice on the page, leaving out the copy its live regions speak.
 * @returns The title, or null while no notice shows.
 */
export function failureNoticeTitle() {
	return screen.queryByText(failureTitle, { ignore: '[role="status"] *, [role="alert"] *' })
}
