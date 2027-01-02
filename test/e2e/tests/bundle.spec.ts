// SPDX-License-Identifier: AGPL-3.0-or-later

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { expect, test } from '@playwright/test'

// dist is the built output the e2e server serves.
const dist = join(process.cwd(), '..', '..', 'frontend', 'dist')

// assets is the hashed chunk directory inside the build.
const assets = join(dist, 'assets')

// entryCeiling bounds the JavaScript every visitor downloads before first paint, in bytes.
const entryCeiling = 1130 * 1024

// listCeiling bounds the lazy chunk every DataViews screen shares.
const listCeiling = 785 * 1024

/** dateCeiling bounds the lazy chunk that carries moment, which every list and every email thread shares, in bytes. */
const dateCeiling = 845 * 1024

// graphqlPrinter is a text only the graphql-js printer holds.
const graphqlPrinter = 'extend interface'

const momentLibrary = 'moment construction falls back'

/** conversationPreviewClass is the class every row of the WhatsApp conversation list draws its last message in. */
const conversationPreviewClass = 'alphone-conversation__preview'

/** componentsRules is the class prefix every WordPress components stylesheet rule carries. */
const componentsRules = '.components-'

/** emailRules is the class prefix every rule of the email plugin's stylesheet carries. */
const emailRules = '.alphone-plugin-email'

/** whatsAppClassPrefix is the class prefix every rule of the WhatsApp plugin's stylesheet carries. */
const whatsAppClassPrefix = '.alphone-plugin-whatsapp'

/**
 * Returns the built asset whose name starts with the given prefix.
 * @param prefix - The chunk name before its hash.
 * @param extension - The file extension to match.
 * @returns The file name.
 */
function chunk(prefix: string, extension: string): string {
	const found = readdirSync(assets).filter(
		(name) => name.startsWith(prefix) && name.endsWith(extension),
	)
	expect(found, `one ${prefix}*${extension} chunk`).toHaveLength(1)
	return found[0]
}

/**
 * Returns every script the entry document loads before first paint.
 * @returns The asset file names, the entry module beside each preloaded chunk.
 */
function eagerScripts(): string[] {
	const html = readFileSync(join(dist, 'index.html'), 'utf8')
	const referenced = [...html.matchAll(/(?:src|href)="\/assets\/([^"]+\.js)"/g)].map(
		(match) => match[1],
	)
	expect(referenced.length, 'the entry document references scripts').toBeGreaterThan(0)
	return referenced
}

/**
 * Returns every stylesheet the entry document loads before first paint.
 * @returns The asset file names.
 */
function eagerStylesheets(): string[] {
	const html = readFileSync(join(dist, 'index.html'), 'utf8')
	const referenced = [...html.matchAll(/href="\/assets\/([^"]+\.css)"/g)].map((match) => match[1])
	expect(referenced.length, 'the entry document references stylesheets').toBeGreaterThan(0)
	return referenced
}

/**
 * Returns every built asset of one file type that carries a text.
 * @param extension - The file extension to match.
 * @param text - The text to look for.
 * @returns The asset file names.
 */
function assetsWithText(extension: string, text: string): string[] {
	return readdirSync(assets)
		.filter((name) => name.endsWith(extension))
		.filter((name) => readFileSync(join(assets, name), 'utf8').includes(text))
}

/**
 * Returns every built script that carries DataViews.
 * @returns The asset file names.
 */
function dataViewsChunks(): string[] {
	return assetsWithText('.js', 'DataViews')
}

/**
 * Returns a built script and every script it loads at once, each followed through its own static imports.
 * @param name - The asset file name.
 * @returns The asset file names.
 */
function scriptsLoadedWith(name: string): string[] {
	const scriptNames = new Set([name])
	for (const scriptName of scriptNames) {
		const source = readFileSync(join(assets, scriptName), 'utf8')
		for (const [, importedName] of source.matchAll(/(?:from|import)"\.\/([^"]+\.js)"/g)) {
			scriptNames.add(importedName)
		}
	}
	return [...scriptNames]
}

test('nothing loaded before first paint carries DataViews', () => {
	for (const name of eagerScripts()) {
		expect(readFileSync(join(assets, name), 'utf8'), name).not.toContain('DataViews')
	}
})

test('nothing loaded before first paint carries the graphql-js printer', () => {
	const carrying = eagerScripts().filter((name) =>
		readFileSync(join(assets, name), 'utf8').includes(graphqlPrinter),
	)

	expect(carrying, 'eager scripts carrying the graphql-js printer').toEqual([])
})

test('nothing loaded before first paint carries moment', () => {
	const carrying = eagerScripts().filter((name) =>
		readFileSync(join(assets, name), 'utf8').includes(momentLibrary),
	)

	expect(carrying, 'eager scripts carrying moment').toEqual([])
})

test('nothing loaded before first paint carries the WhatsApp conversation list', () => {
	const conversationListScripts = assetsWithText('.js', conversationPreviewClass)

	expect(conversationListScripts, 'one script carries the conversation list').toHaveLength(1)
	expect(eagerScripts()).not.toContain(conversationListScripts[0])
})

test('nothing loaded before first paint carries the WordPress components stylesheet', () => {
	const carrying = eagerStylesheets().filter((name) =>
		readFileSync(join(assets, name), 'utf8').includes(componentsRules),
	)

	expect(carrying, 'eager stylesheets carrying WordPress components rules').toEqual([])
})

test('nothing loaded before first paint carries the email stylesheet', () => {
	const carrying = eagerStylesheets().filter((name) =>
		readFileSync(join(assets, name), 'utf8').includes(emailRules),
	)

	expect(carrying, 'eager stylesheets carrying email rules').toEqual([])
})

test('everything loaded before first paint stays under the entry ceiling', () => {
	const scripts = eagerScripts()

	const total = scripts.reduce((sum, name) => sum + statSync(join(assets, name)).size, 0)

	expect(total, `eager payload ${total} bytes across ${scripts.join(', ')}`).toBeLessThan(
		entryCeiling,
	)
})

test('the entry bundle stays free of the test mocks', () => {
	const source = readFileSync(join(assets, chunk('index-', '.js')), 'utf8')

	expect(source).not.toContain('[MSW]')
})

test('DataViews lives in one lazy chunk under its ceiling', () => {
	const found = dataViewsChunks()

	expect(found, 'one chunk carries DataViews').toHaveLength(1)
	expect(eagerScripts()).not.toContain(found[0])
	expect(statSync(join(assets, found[0])).size).toBeLessThan(listCeiling)
})

test('moment lives in one lazy chunk of dates under its ceiling', () => {
	const dateChunk = chunk('listDate-', '.js')

	expect(assetsWithText('.js', momentLibrary), 'the scripts carrying moment').toEqual([dateChunk])
	expect(eagerScripts()).not.toContain(dateChunk)
	expect(statSync(join(assets, dateChunk)).size).toBeLessThan(dateCeiling)
})

test('the users list, the tokens list, the imports list and the import preview each load DataViews on demand', () => {
	const [shared] = dataViewsChunks()

	for (const screen of ['UsersScreen-', 'TokensScreen-', 'ImportsScreen-', 'RowsTable-']) {
		const lazy = chunk(screen, '.js')
		expect(eagerScripts()).not.toContain(lazy)
		expect(readFileSync(join(assets, lazy), 'utf8'), lazy).toContain(shared)
	}
})

test('the fields, WhatsApp and import screens each load on demand', () => {
	for (const screen of ['FieldsScreen-', 'ConversationsScreen-', 'ThreadScreen-', 'ImportScreen-']) {
		expect(eagerScripts()).not.toContain(chunk(screen, '.js'))
	}
})

test('the WhatsApp conversations page loads its stylesheet on demand', () => {
	const sheets = assetsWithText('.css', whatsAppClassPrefix)

	expect(sheets, 'one stylesheet carries the WhatsApp rules').toHaveLength(1)
	expect(eagerStylesheets()).not.toContain(sheets[0])
})

test('the WhatsApp sidebar and the contact fields panel each load on demand', () => {
	for (const part of ['WhatsAppSidebar-', 'ContactFieldsPanel-']) {
		expect(eagerScripts()).not.toContain(chunk(part, '.js'))
	}
})

test("an email thread and a contact's email panel each load on demand and leave DataViews out", () => {
	const [dataViewsChunk] = dataViewsChunks()

	for (const prefix of ['EmailThreadScreen-', 'ContactEmailPanel-']) {
		const mailChunk = chunk(prefix, '.js')
		const loadedScripts = scriptsLoadedWith(mailChunk)
		expect(eagerScripts()).not.toContain(mailChunk)
		expect(loadedScripts.length, `the scripts loaded with ${mailChunk}`).toBeGreaterThan(1)
		expect(loadedScripts, `the scripts loaded with ${mailChunk}`).not.toContain(dataViewsChunk)
	}
})

test('the contacts list loads DataViews on demand', () => {
	const [shared] = dataViewsChunks()
	const lazy = chunk('ContactsScreen-', '.js')

	expect(eagerScripts()).not.toContain(lazy)
	expect(readFileSync(join(assets, lazy), 'utf8'), lazy).toContain(shared)
})

test('the email inbox loads DataViews and its stylesheet on demand', () => {
	const [shared] = dataViewsChunks()
	const lazy = chunk('EmailInboxScreen-', '.js')
	const sheets = readdirSync(assets)
		.filter((name) => name.endsWith('.css'))
		.filter((name) => readFileSync(join(assets, name), 'utf8').includes(emailRules))

	expect(eagerScripts()).not.toContain(lazy)
	expect(readFileSync(join(assets, lazy), 'utf8'), lazy).toContain(shared)
	expect(sheets, 'one stylesheet carries the email rules').toHaveLength(1)
	expect(eagerStylesheets()).not.toContain(sheets[0])
})
