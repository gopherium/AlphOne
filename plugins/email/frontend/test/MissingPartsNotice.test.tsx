// SPDX-License-Identifier: AGPL-3.0-or-later

import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'

import { mailContents } from '../handlers'
import { MissingPartsNotice } from '../MissingPartsNotice'

/** ORIGINAL_PATH is where the original of the mail the tests render downloads from. */
const ORIGINAL_PATH = '/api/plugins/email/messages/019f6a00-0000-7000-8000-000000000205/original'

/**
 * Renders what a card says about a mail it does not show whole.
 * @param fields - The fields overriding a whole mail whose original is kept.
 * @returns The element holding what was drawn.
 */
function renderNotice(fields: Record<string, unknown> = {}) {
	const mail = {
		...mailContents('019f6a00-0000-7000-8000-000000000205'),
		bodyState: 'whole',
		encrypted: false,
		signed: false,
		...fields,
	}
	return render(<MissingPartsNotice mail={mail} />).container
}

test('draws nothing for a mail shown and kept whole', () => {
	expect(renderNotice()).toBeEmptyDOMElement()
})

test('says everything a mail lacks in one notice with one link to its original', () => {
	renderNotice({ bodyState: 'cut', skippedParts: 2 })

	expect(
		screen.getByText(
			'This email is too long to show in full. 2 parts of this email could not be read and are left out. ' +
				'Download the original to read all of it.',
		),
	).toBeInTheDocument()
	const originalLink = screen.getByRole('link', { name: 'Download the original' })
	expect(originalLink).toHaveAttribute('href', ORIGINAL_PATH)
	expect(originalLink).toHaveAttribute('download')
})

test('offers no link when the original is not kept, and says why', () => {
	renderNotice({ encrypted: true, rawState: 'over_limit', originalPath: null })

	expect(
		screen.getByText(
			'This email is encrypted, so AlphOne cannot show its text. ' +
				'The original was not kept, because the workspace was full.',
		),
	).toBeInTheDocument()
	expect(screen.queryByRole('link')).not.toBeInTheDocument()
})
