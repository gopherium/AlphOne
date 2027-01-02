// SPDX-License-Identifier: AGPL-3.0-or-later

import { __, _n, _x, formatBytes, formatDate, formatNumber, formatTime, sprintf } from '@alphone/frontend-sdk'

/** MailText is the part of a mail its preview and its marks come from. */
interface MailText {
	snippet: string
	encrypted: boolean
	signed: boolean
	bodyState: string
}

/** MailSender is the part of a mail its sender comes from. */
interface MailSender {
	from: { name: string; email: string } | null
}

/** MailOriginal is the part of a mail that says whether the server keeps the mail as it arrived. */
interface MailOriginal {
	/** rawState says whether the original is kept, and why not when it is not. */
	rawState: string
	/** rawSize is the size of the original in bytes, kept or not. */
	rawSize: number
	/** originalPath is where the original downloads from, null when it is not kept. */
	originalPath: string | null
}

/** MailContentState is the part of a mail that says what of it the reader does not see. */
interface MailContentState extends MailOriginal {
	body: { text: string }
	bodyState: string
	encrypted: boolean
	signed: boolean
	skippedParts: number
}

/**
 * Returns the preview of a mail, fixed words for a mail that holds no text to show.
 * @param mail - The mail.
 * @returns The fixed words for an encrypted mail or one read by its headers alone, the stored preview otherwise.
 */
export function previewOf(mail: MailText): string {
	if (mail.encrypted) {
		return __('Encrypted message', 'alphone-email')
	}
	if (mail.bodyState === 'headers_only') {
		return __('No text could be read', 'alphone-email')
	}
	return mail.snippet
}

/**
 * Returns the words of each mark a mail carries, Encrypted before Signed.
 * @param mail - The mail.
 * @returns The words, none for a plain mail.
 */
export function marksOf(mail: MailText): string[] {
	return [
		...(mail.encrypted ? [__('Encrypted', 'alphone-email')] : []),
		...(mail.signed ? [__('Signed', 'alphone-email')] : []),
	]
}

/**
 * Returns the words of each badge a card shows, Sent first for a mail the workspace wrote.
 * @param mail - The mail.
 * @returns The words, none for a plain mail somebody else wrote.
 */
export function badgeWordsOf(mail: MailText & { direction: string }): string[] {
	return [...(mail.direction === 'outbound' ? [__('Sent', 'alphone-email')] : []), ...marksOf(mail)]
}

/**
 * Returns a name, an address or a subject as a page shows it, free of the marks that turn text around.
 * @param text - The text as the mail gives it.
 * @returns The text with no blank at its ends, an empty text when nothing of it would show.
 */
export function visibleTextOf(text: string): string {
	const hasVisibleCharacter = /[^\p{Default_Ignorable_Code_Point}\s\u2800]/u.test(text)
	return hasVisibleCharacter ? text.replace(/\p{Bidi_Control}/gu, '').trim() : ''
}

/**
 * Returns the name the avatar of a mail takes its letters from.
 * @param mail - The mail.
 * @returns The sender's name, the address when it shows nothing, an empty text when the mail names no sender.
 */
export function avatarNameOf(mail: MailSender): string {
	return mail.from === null ? '' : visibleTextOf(mail.from.name) || visibleTextOf(mail.from.email)
}

/**
 * Returns the name a mail's sender shows under.
 * @param mail - The mail.
 * @returns The sender's name, the address when it shows nothing, fixed words when the mail names no sender.
 */
export function senderOf(mail: MailSender): string {
	return avatarNameOf(mail) || __('(no sender)', 'alphone-email')
}

/**
 * Returns the subject a thread or a mail shows.
 * @param threadOrMail - The thread or the mail.
 * @returns The subject, fixed words when it shows nothing.
 */
export function subjectOf(threadOrMail: { subject: string }): string {
	return visibleTextOf(threadOrMail.subject) || __('(no subject)', 'alphone-email')
}

/**
 * Returns a number of bytes as a person reads a file size.
 * @param byteCount - The bytes.
 * @returns The size in the largest unit that fits, such as 694 B.
 */
export function fileSizeOf(byteCount: number): string {
	return formatBytes(byteCount, [
		_x('B', 'unit symbol', 'alphone-email'),
		_x('KB', 'unit symbol', 'alphone-email'),
		_x('MB', 'unit symbol', 'alphone-email'),
		_x('GB', 'unit symbol', 'alphone-email'),
		_x('TB', 'unit symbol', 'alphone-email'),
	])
}

/**
 * Returns the size line of a file, with its media type when its shown name has no extension to tell the type by.
 * @param shownName - The name the file shows.
 * @param file - The file's size in bytes and its media type.
 * @returns The line, such as 694 B, or 312 B, text/calendar for a name that does not end in an extension.
 */
export function fileSizeLine(shownName: string, file: { size: number; contentType: string }): string {
	const size = fileSizeOf(file.size)
	if (/\.[\p{L}\p{N}]+$/u.test(shownName)) {
		return size
	}
	return sprintf(__('%(size)s, %(mediaType)s', 'alphone-email'), { size, mediaType: file.contentType })
}

/**
 * Returns the name a file of a mail shows, cut to its last path part and free of control and format characters.
 * @param filename - The name the mail gives the file, empty when it gives none.
 * @returns The name with no dot or blank at its ends, fixed words when nothing of it is left.
 */
export function safeFileName(filename: string): string {
	const lastPathPart = filename.slice(Math.max(filename.lastIndexOf('/'), filename.lastIndexOf('\\')) + 1)
	const visibleName = lastPathPart.replace(/[\p{Cc}\p{Cf}]/gu, '')
	return visibleName.replace(/^[.\s]+|[.\s]+$/g, '') || __('attachment', 'alphone-email')
}

/**
 * Returns why a file of a mail cannot be downloaded.
 * @param state - The state of a file the server does not keep.
 * @returns The reason, general words for a state the plugin does not know.
 */
export function missingFileReason(state: string): string {
	const reasons: Record<string, string> = {
		too_large: __('Too large to keep', 'alphone-email'),
		over_limit: __('Not kept, the workspace was full', 'alphone-email'),
		deleted: __('Deleted to free space', 'alphone-email'),
	}
	return reasons[state] ?? __('Not kept', 'alphone-email')
}

/**
 * Returns why the original of a mail cannot be downloaded.
 * @param mail - A mail whose original the server does not keep.
 * @returns The sentence, general words for a state the plugin does not know.
 */
function missingOriginalReason(mail: MailOriginal): string {
	const reasons: Record<string, string> = {
		too_large: sprintf(__('The original is %(size)s, too large to keep.', 'alphone-email'), {
			size: fileSizeOf(mail.rawSize),
		}),
		over_limit: __('The original was not kept, because the workspace was full.', 'alphone-email'),
		deleted: __('The original was deleted to free space.', 'alphone-email'),
	}
	return reasons[mail.rawState] ?? __('The original was not kept.', 'alphone-email')
}

/** MissingTextSentences are what a card says of the text it does not show and of an original kept whole. */
interface MissingTextSentences {
	sentences: string[]
	originalSentence: string
}

/**
 * Returns what a card says of the text of a mail it does not show.
 * @param mail - The mail.
 * @returns No sentence for a mail shown whole, one alone when it is encrypted, headers only or signed with no text.
 */
function missingTextSentences(mail: MailContentState): MissingTextSentences {
	if (mail.encrypted) {
		return {
			sentences: [__('This email is encrypted, so AlphOne cannot show its text.', 'alphone-email')],
			originalSentence: __('Download the original to read it with your key.', 'alphone-email'),
		}
	}
	if (mail.bodyState === 'headers_only') {
		return {
			sentences: [__('AlphOne could read only the headers of this email.', 'alphone-email')],
			originalSentence: __('Download the original to read it.', 'alphone-email'),
		}
	}
	if (isSignedWithNoText(mail)) {
		return {
			sentences: [__('AlphOne found no text in this signed email.', 'alphone-email')],
			originalSentence: __('Download the original to read it.', 'alphone-email'),
		}
	}
	const isCut = mail.bodyState === 'cut'
	return {
		sentences: [
			...(isCut ? [__('This email is too long to show in full.', 'alphone-email')] : []),
			...(mail.skippedParts > 0 ? [skippedPartsSentence(mail.skippedParts)] : []),
		],
		originalSentence: isCut
			? __('Download the original to read all of it.', 'alphone-email')
			: __('The original keeps what is missing.', 'alphone-email'),
	}
}

/**
 * Reports whether a mail is signed and brings no text, with nothing cut or left out that would explain it.
 * @param mail - The mail.
 * @returns Whether it is.
 */
function isSignedWithNoText(mail: MailContentState): boolean {
	const isKeptWhole = mail.bodyState === 'whole' && mail.skippedParts === 0
	return mail.signed && isKeptWhole && mail.body.text.trim() === ''
}

/**
 * Returns the sentence that counts the parts of a mail left out.
 * @param partCount - The parts, at least one.
 * @returns The sentence.
 */
function skippedPartsSentence(partCount: number): string {
	return sprintf(
		_n(
			'%s part of this email could not be read and is left out.',
			'%s parts of this email could not be read and are left out.',
			partCount,
			'alphone-email',
		),
		formatNumber(partCount),
	)
}

/**
 * Returns what a card says about a mail it does not show whole or whose original the server does not keep.
 * @param mail - The mail.
 * @returns The sentences in order, none for a mail shown and kept whole.
 */
export function missingPartsSentences(mail: MailContentState): string[] {
	const { sentences, originalSentence } = missingTextSentences(mail)
	if (mail.originalPath === null) {
		return [...sentences, missingOriginalReason(mail)]
	}
	return sentences.length === 0 ? [] : [...sentences, originalSentence]
}

/**
 * Returns the words a card shows in place of the text of a mail that holds none.
 * @param mail - Whether the mail is signed and how many of its parts are left out.
 * @returns The words, which say the text could not be read when it may sit in a part nobody read.
 */
export function emptyTextWords(mail: { signed: boolean; skippedParts: number }): string {
	return mail.signed || mail.skippedParts > 0
		? __('No text could be read', 'alphone-email')
		: __('This email has no text.', 'alphone-email')
}

/**
 * Returns a person a mail names as the name and the address, the form mail itself writes.
 * @param person - The person's name, empty when the mail gives none, and address.
 * @returns The name with the address in angle brackets, or the address alone under a name that shows nothing.
 */
export function nameAndAddressOf(person: { name: string; email: string }): string {
	const name = visibleTextOf(person.name)
	const address = visibleTextOf(person.email)
	return name === '' ? address : `${name} <${address}>`
}

/**
 * Returns a moment as its date and time in the format of the operator.
 * @param moment - The moment, as the text a server stored.
 * @returns The date and time, such as 18/11/2026, 12:00.
 */
export function dateAndTimeOf(moment: string): string {
	return sprintf(__('%(date)s, %(time)s', 'alphone-email'), { date: formatDate(moment), time: formatTime(moment) })
}
