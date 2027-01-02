// SPDX-License-Identifier: AGPL-3.0-or-later

import { FileRow, FileRowList, SectionTitle, Stack, __ } from '@alphone/frontend-sdk'
import { useId } from 'react'

import { fileSizeLine, missingFileReason, safeFileName } from './words'

/** MailFile is one file of a mail as a card reads it. */
interface MailFile {
	id: string
	/** filename is the name the mail gives the file, empty when it gives none. */
	filename: string
	contentType: string
	/** size is the size of the file in bytes, kept or not. */
	size: number
	/** state says whether the file is kept, and why not when it is not. */
	state: string
	/** downloadPath is where the file downloads from, null when it is not kept. */
	downloadPath: string | null
}

/** browserShownTypes are the media types the server lets a browser show, beside every audio type. */
const browserShownTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/3gpp'])

/**
 * Renders one file of a mail as a row.
 * @param props - The file.
 * @returns The row, its name a link when a browser can show the file, or the reason the file is not kept.
 */
function MailFileRow({ file }: { file: MailFile }) {
	const name = safeFileName(file.filename)
	const row = { name, fileSize: fileSizeLine(name, file), mimeType: file.contentType }
	if (file.downloadPath === null) {
		return <FileRow {...row} unavailableReason={missingFileReason(file.state)} />
	}
	const isShownInBrowser = file.contentType.startsWith('audio/') || browserShownTypes.has(file.contentType)
	return (
		<FileRow {...row} downloadUrl={file.downloadPath} previewUrl={isShownInBrowser ? file.downloadPath : undefined} />
	)
}

/**
 * Renders the files of a mail under a heading.
 * @param props - The files.
 * @returns The heading and the list, or nothing for a mail with no file.
 */
export function MailFiles({ files }: { files: MailFile[] }) {
	const headingId = useId()
	if (files.length === 0) {
		return null
	}
	return (
		<Stack direction="column" gap="md">
			<SectionTitle id={headingId} level={3}>
				{__('Attachments', 'alphone-email')}
			</SectionTitle>
			<FileRowList aria-labelledby={headingId}>
				{files.map((file) => (
					<MailFileRow key={file.id} file={file} />
				))}
			</FileRowList>
		</Stack>
	)
}
