// SPDX-License-Identifier: AGPL-3.0-or-later

import { createServer } from 'node:net'
import type { Server } from 'node:net'

import { expect, test } from '@playwright/test'

import { smtpPort, startMailSink } from '../mail'

let blockingServer: Server

test.beforeAll(async () => {
	blockingServer = createServer((socket) => socket.destroy())
	await new Promise<void>((resolve, reject) => {
		blockingServer.once('error', reject)
		blockingServer.listen(smtpPort, '127.0.0.1', resolve)
	})
})

test.afterAll(async () => {
	await new Promise((resolve) => blockingServer.close(resolve))
})

test('the mail sink rejects its start when another server has its port', async () => {
	await expect(startMailSink()).rejects.toMatchObject({ code: 'EADDRINUSE' })
})
