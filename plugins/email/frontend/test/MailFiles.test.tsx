// SPDX-License-Identifier: AGPL-3.0-or-later

import { render, screen, within } from '@testing-library/react'
import { expect, test } from 'vitest'

import { mailFile } from '../handlers'
import { MailFiles } from '../MailFiles'

/** FILE_PATH is where the first file the tests render downloads from. */
const FILE_PATH = '/api/plugins/email/attachments/019f6a00-0000-7000-8000-000000000301'

/**
 * Renders the files of a mail and returns the row of each.
 * @param files - The files.
 * @returns The rows, in order.
 */
function renderFiles(files: ReturnType<typeof mailFile>[]) {
	render(<MailFiles files={files} />)
	return within(screen.getByRole('list', { name: 'Attachments' })).getAllByRole('listitem')
}

test('draws nothing for a mail with no file', () => {
	expect(render(<MailFiles files={[]} />).container).toBeEmptyDOMElement()
})

test('lists the files under a heading one level below the sender of the card', () => {
	renderFiles([mailFile('019f6a00-0000-7000-8000-000000000301', 'quote.pdf')])

	expect(screen.getByRole('heading', { level: 3, name: 'Attachments' })).toBeInTheDocument()
})

test('offers a kept file for download under its own name, its size and type under it', () => {
	const [row] = renderFiles([mailFile('019f6a00-0000-7000-8000-000000000301', 'quote.pdf')])

	expect(within(row).getByText('694 B, PDF')).toBeInTheDocument()
	const [downloadLink, ...otherLinks] = within(row).getAllByRole('link')
	expect(downloadLink).toHaveAccessibleName('Download “quote.pdf”')
	expect(downloadLink).toHaveAttribute('href', FILE_PATH)
	expect(downloadLink).toHaveAttribute('download', 'quote.pdf')
	expect(otherLinks).toEqual([])
})

test.each(['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/3gpp', 'audio/ogg'])(
	'opens a kept file of the type %s in a new tab from its name, since the browser can show it',
	(contentType) => {
		const [row] = renderFiles([mailFile('019f6a00-0000-7000-8000-000000000301', 'lamp.bin', { contentType })])

		const nameLink = within(row).getByRole('link', { name: /^lamp\.bin/ })
		expect(nameLink).toHaveAttribute('href', FILE_PATH)
		expect(nameLink).toHaveAttribute('target', '_blank')
	},
)

test('shows the media type of a file with no name', () => {
	const [row] = renderFiles([
		mailFile('019f6a00-0000-7000-8000-000000000301', '', { contentType: 'text/calendar', size: 312 }),
	])

	expect(within(row).getByText('attachment')).toBeInTheDocument()
	expect(within(row).getByText('312 B, text/calendar')).toBeInTheDocument()
	expect(within(row).getByRole('link', { name: 'Download “attachment”' })).toBeInTheDocument()
})

test('says why a file is not kept, with nothing to download or open', () => {
	const [row] = renderFiles([
		mailFile('019f6a00-0000-7000-8000-000000000301', 'lamp.png', {
			contentType: 'image/png',
			state: 'deleted',
			downloadPath: null,
		}),
	])

	expect(within(row).getByText('Deleted to free space')).toBeInTheDocument()
	expect(within(row).queryByRole('link')).not.toBeInTheDocument()
})
