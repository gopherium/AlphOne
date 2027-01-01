// SPDX-License-Identifier: AGPL-3.0-or-later

import { server } from '@alphone/frontend-sdk/testing'
import { screen } from '@testing-library/react'
import { beforeEach, expect, test } from 'vitest'

import { handlers } from '@alphone/plugin-whatsapp/handlers'
import { renderAt } from './render'

beforeEach(() => server.use(...handlers))

function canvas() {
	return document.querySelector('.godmin-layout__canvas')
}

test('pads the canvas for an ordinary screen', async () => {
	renderAt('/tasks')

	await screen.findByRole('heading', { name: 'Tasks' })

	expect(canvas()).not.toHaveClass('godmin-layout__canvas--bleed')
})

/**
 * Returns the value one design token takes on the canvas.
 * @param tokenName - The custom property name.
 * @returns The value the nearest theme sets.
 */
function canvasTokenValue(tokenName: string): string {
	const themeElement = canvas()?.closest(`[style*="${tokenName}:"]`) as HTMLElement
	return themeElement.style.getPropertyValue(tokenName)
}

test('paints the canvas from the default WordPress palette, so its lines and greys match wp-admin', async () => {
	renderAt('/tasks')

	await screen.findByRole('heading', { name: 'Tasks' })

	expect(canvasTokenValue('--wpds-color-background-surface-neutral')).toBe('#fcfcfc')
	expect(canvasTokenValue('--wpds-color-background-surface-neutral-strong')).toBe('#fff')
	expect(canvasTokenValue('--wpds-color-stroke-surface-neutral-weak')).toBe('#f0f0f0')
	expect(canvasTokenValue('--wpds-color-stroke-interactive-neutral-strong')).toBe('#6c6c6c')
	expect(canvasTokenValue('--wpds-color-stroke-interactive-neutral')).toBe('#8b8b8b')
	expect(canvasTokenValue('--wpds-color-foreground-content-neutral-weak')).toBe('#6e6e6e')
})

test('paints the top bar and the sidebar in the WordPress admin bar grey, #1d2327 to within two steps', async () => {
	renderAt('/tasks')

	await screen.findByRole('heading', { name: 'Tasks' })

	const tokenName = '--wpds-color-background-surface-neutral-weak'
	const themeElement = document.querySelector('.godmin-layout')?.closest(`[style*="${tokenName}:"]`) as HTMLElement
	expect(themeElement.style.getPropertyValue(tokenName)).toBe('#1f2325')
})

test('lets a screen declare a full bleed canvas through its route', async () => {
	renderAt('/whatsapp/conversations/019f4a00-0000-7000-8000-000000000001')

	await screen.findByRole('log', { name: 'Messages' })

	expect(canvas()).toHaveClass('godmin-layout__canvas--bleed')
})
