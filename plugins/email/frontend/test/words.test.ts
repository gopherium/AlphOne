// SPDX-License-Identifier: AGPL-3.0-or-later

import { formatDate, formatTime } from '@alphone/frontend-sdk'
import { expect, test } from 'vitest'

import {
	avatarNameOf,
	badgeWordsOf,
	dateAndTimeOf,
	emptyTextWords,
	fileSizeLine,
	fileSizeOf,
	marksOf,
	missingFileReason,
	missingPartsSentences,
	nameAndAddressOf,
	previewOf,
	safeFileName,
	senderOf,
	subjectOf,
} from '../words'

/** blankTexts are texts that show nothing, by what they hold. */
const blankTexts = [
	{ content: 'nothing', text: '' },
	{ content: 'a space', text: ' ' },
	{ content: 'a zero width space', text: '\u200b' },
	{ content: 'a blank Braille letter', text: '\u2800' },
	{ content: 'a filler letter', text: '\u3164' },
	{ content: 'a direction mark', text: '\u202e' },
	{ content: 'a soft hyphen', text: '\u00ad' },
]

/**
 * Builds the newest mail of a thread as the inbox reads it.
 * @param fields - The fields overriding a whole mail from Maria Perez with a preview.
 * @returns The mail.
 */
function mail(fields: Partial<Parameters<typeof previewOf>[0] & Parameters<typeof senderOf>[0]> = {}) {
	return {
		from: { name: 'Maria Perez', email: 'maria.perez@example.com' },
		snippet: 'Could you come by on Friday morning?',
		encrypted: false,
		signed: false,
		bodyState: 'whole',
		...fields,
	}
}

/**
 * Returns what a card says about a mail AlphOne could not show or keep whole.
 * @param fields - The fields overriding a whole mail whose original is kept.
 * @returns The sentences.
 */
function sentencesFor(fields: Partial<Parameters<typeof missingPartsSentences>[0]> = {}) {
	return missingPartsSentences({
		bodyState: 'whole',
		encrypted: false,
		signed: false,
		body: { text: 'Could you come by on Friday morning?' },
		skippedParts: 0,
		rawState: 'stored',
		rawSize: 2048,
		originalPath: '/api/plugins/email/messages/019f6a00-0000-7000-8000-000000000301/original',
		...fields,
	})
}

test('previews a mail by the text it starts with', () => {
	expect(previewOf(mail())).toBe('Could you come by on Friday morning?')
})

test('previews a mail cut at the body cap by the text it kept', () => {
	expect(previewOf(mail({ bodyState: 'cut' }))).toBe('Could you come by on Friday morning?')
})

test('previews a mail in a state it does not know by the text the server kept', () => {
	expect(previewOf(mail({ bodyState: 'partly_read' }))).toBe('Could you come by on Friday morning?')
})

test('previews an encrypted mail with fixed words, since it holds no text to show', () => {
	expect(previewOf(mail({ encrypted: true, snippet: '' }))).toBe('Encrypted message')
})

test('previews a mail read by its headers alone with fixed words', () => {
	expect(previewOf(mail({ bodyState: 'headers_only', snippet: '' }))).toBe('No text could be read')
})

test('says a mail is encrypted before it says the mail is signed', () => {
	expect(marksOf(mail({ encrypted: true, signed: true }))).toEqual(['Encrypted', 'Signed'])
})

test('marks a signed mail as signed alone', () => {
	expect(marksOf(mail({ signed: true }))).toEqual(['Signed'])
})

test('marks a plain mail with nothing', () => {
	expect(marksOf(mail())).toEqual([])
})

test('puts Sent before the marks of a mail the workspace wrote', () => {
	expect(badgeWordsOf({ ...mail({ encrypted: true, signed: true }), direction: 'outbound' })).toEqual([
		'Sent',
		'Encrypted',
		'Signed',
	])
	expect(badgeWordsOf({ ...mail({ signed: true }), direction: 'inbound' })).toEqual(['Signed'])
})

test('takes the letters of an avatar from the name of the sender, else the address, else from nothing', () => {
	expect(avatarNameOf(mail())).toBe('Maria Perez')
	expect(avatarNameOf(mail({ from: { name: '', email: 'maria.perez@example.com' } }))).toBe('maria.perez@example.com')
	expect(avatarNameOf(mail({ from: null }))).toBe('')
})

test('names a sender by the name the mail gives', () => {
	expect(senderOf(mail())).toBe('Maria Perez')
})

test.each(blankTexts)('names a sender whose name holds $content by the address', ({ text }) => {
	const sender = { name: text, email: 'maria.perez@example.com' }

	expect(senderOf(mail({ from: sender }))).toBe('maria.perez@example.com')
	expect(nameAndAddressOf(sender)).toBe('maria.perez@example.com')
})

test('shows a person and a subject without the marks that turn text around', () => {
	const person = { name: 'Maria Perez \u202e', email: '\u2066moc.elpmaxe@ada.example.com\u2069' }

	expect(senderOf(mail({ from: person }))).toBe('Maria Perez')
	expect(nameAndAddressOf(person)).toBe('Maria Perez <moc.elpmaxe@ada.example.com>')
	expect(subjectOf({ subject: '\u202eQuote for the new lamp' })).toBe('Quote for the new lamp')
})

test('keeps the joiner that draws two signs of a name as one', () => {
	const name = 'Ada \u{1f469}\u200d\u{1f4bb}'

	expect(senderOf(mail({ from: { name, email: 'ada@example.com' } }))).toBe(name)
})

test('names no sender with fixed words when the mail names none', () => {
	expect(senderOf(mail({ from: null }))).toBe('(no sender)')
})

test('shows a thread by its subject', () => {
	expect(subjectOf({ subject: 'Delivery date' })).toBe('Delivery date')
})

test.each(blankTexts)('shows a thread whose subject holds $content with fixed words', ({ text }) => {
	expect(subjectOf({ subject: text })).toBe('(no subject)')
})

test('writes the size of a file in the largest unit that fits', () => {
	expect(fileSizeOf(0)).toBe('0 B')
	expect(fileSizeOf(694)).toBe('694 B')
	expect(fileSizeOf(2048)).toBe('2 KB')
	expect(fileSizeOf(5 * 1024 ** 2)).toBe('5 MB')
	expect(fileSizeOf(3 * 1024 ** 3)).toBe('3 GB')
	expect(fileSizeOf(2 * 1024 ** 4)).toBe('2 TB')
})

test('names a file by its own name, and by a word when the mail gives none', () => {
	expect(safeFileName('quote.pdf')).toBe('quote.pdf')
	expect(safeFileName('')).toBe('attachment')
	expect(safeFileName(' .. ')).toBe('attachment')
})

test('names a file without the characters that can disguise it, as the server saves it', () => {
	expect(safeFileName('quote\u202efdp.exe')).toBe('quotefdp.exe')
	expect(safeFileName('quo\u0000te\u200b.pdf\u0085')).toBe('quote.pdf')
	expect(safeFileName('/tmp/quotes/quote.pdf')).toBe('quote.pdf')
	expect(safeFileName('C:\\quotes\\quote.pdf. ')).toBe('quote.pdf')
	expect(safeFileName('the quote. final.pdf')).toBe('the quote. final.pdf')
})

test('shows the media type of a file after its size only when its name tells none', () => {
	expect(fileSizeLine('quote.pdf', { size: 694, contentType: 'application/pdf' })).toBe('694 B')
	expect(fileSizeLine('attachment', { size: 312, contentType: 'text/calendar' })).toBe('312 B, text/calendar')
	expect(fileSizeLine('Quote No. 123', { size: 694, contentType: 'application/pdf' })).toBe('694 B, application/pdf')
	expect(fileSizeLine('quote.pdf, checked', { size: 694, contentType: 'application/x-msdownload' })).toBe(
		'694 B, application/x-msdownload',
	)
})

test.each([
	['too_large', 'Too large to keep'],
	['over_limit', 'Not kept, the workspace was full'],
	['deleted', 'Deleted to free space'],
	['moved_away', 'Not kept'],
])('says why a file in the state %s cannot be downloaded', (state, reason) => {
	expect(missingFileReason(state)).toBe(reason)
})

test('says nothing about a mail shown and kept whole', () => {
	expect(sentencesFor()).toEqual([])
})

test('says a long mail is cut and that the original holds all of it', () => {
	expect(sentencesFor({ bodyState: 'cut' })).toEqual([
		'This email is too long to show in full.',
		'Download the original to read all of it.',
	])
})

test('says only the headers of a mail could be read and that the original holds the rest', () => {
	expect(sentencesFor({ bodyState: 'headers_only' })).toEqual([
		'AlphOne could read only the headers of this email.',
		'Download the original to read it.',
	])
})

test('says how many parts of a mail are left out and that the original keeps them', () => {
	expect(sentencesFor({ skippedParts: 1 })).toEqual([
		'1 part of this email could not be read and is left out.',
		'The original keeps what is missing.',
	])
	expect(sentencesFor({ skippedParts: 1200 })).toEqual([
		'1.200 parts of this email could not be read and are left out.',
		'The original keeps what is missing.',
	])
})

test('says a mail is both cut and missing parts before it points at the original once', () => {
	expect(sentencesFor({ bodyState: 'cut', skippedParts: 2 })).toEqual([
		'This email is too long to show in full.',
		'2 parts of this email could not be read and are left out.',
		'Download the original to read all of it.',
	])
})

test('says of an encrypted mail only that its text cannot be shown, whatever else it lacks', () => {
	const sentences = [
		'This email is encrypted, so AlphOne cannot show its text.',
		'Download the original to read it with your key.',
	]

	expect(sentencesFor({ encrypted: true })).toEqual(sentences)
	expect(sentencesFor({ encrypted: true, bodyState: 'cut', skippedParts: 2 })).toEqual(sentences)
})

test('says that AlphOne found no text in a signed mail that brings none, and points at the original', () => {
	expect(sentencesFor({ signed: true, body: { text: ' \n' } })).toEqual([
		'AlphOne found no text in this signed email.',
		'Download the original to read it.',
	])
	expect(sentencesFor({ signed: true, body: { text: '' }, rawState: 'over_limit', originalPath: null })).toEqual([
		'AlphOne found no text in this signed email.',
		'The original was not kept, because the workspace was full.',
	])
})

test('says nothing about the text of a signed mail that shows it, or of a mail with no signature and no text', () => {
	expect(sentencesFor({ signed: true })).toEqual([])
	expect(sentencesFor({ body: { text: '' } })).toEqual([])
})

test('says of a signed mail with no text that it is cut or misses parts, when that is why', () => {
	expect(sentencesFor({ signed: true, body: { text: '' }, bodyState: 'cut' })).toEqual([
		'This email is too long to show in full.',
		'Download the original to read all of it.',
	])
	expect(sentencesFor({ signed: true, body: { text: '' }, skippedParts: 1 })).toEqual([
		'1 part of this email could not be read and is left out.',
		'The original keeps what is missing.',
	])
})

test.each([
	['too_large', 'The original is 2 KB, too large to keep.'],
	['over_limit', 'The original was not kept, because the workspace was full.'],
	['deleted', 'The original was deleted to free space.'],
	['none', 'The original was not kept.'],
	['moved_away', 'The original was not kept.'],
])('says why the original in the state %s is missing, in place of pointing at it', (rawState, sentence) => {
	expect(sentencesFor({ rawState, originalPath: null })).toEqual([sentence])
	expect(sentencesFor({ rawState, originalPath: null, bodyState: 'headers_only' })).toEqual([
		'AlphOne could read only the headers of this email.',
		sentence,
	])
})

test('says a mail with no text has none, unless the text may sit in a part nobody read', () => {
	expect(emptyTextWords({ signed: false, skippedParts: 0 })).toBe('This email has no text.')
	expect(emptyTextWords({ signed: true, skippedParts: 0 })).toBe('No text could be read')
	expect(emptyTextWords({ signed: false, skippedParts: 1 })).toBe('No text could be read')
})

test('writes a person as the name and the address, and as the address alone when the mail gives no name', () => {
	expect(nameAndAddressOf({ name: 'Maria Perez', email: 'maria.perez@example.com' })).toBe(
		'Maria Perez <maria.perez@example.com>',
	)
	expect(nameAndAddressOf({ name: '', email: 'maria.perez@example.com' })).toBe('maria.perez@example.com')
})

test('writes a moment as its date and time in the format of the operator', () => {
	const moment = '2026-11-18T12:00:00Z'

	expect(dateAndTimeOf(moment)).toBe(`${formatDate(moment)}, ${formatTime(moment)}`)
})
