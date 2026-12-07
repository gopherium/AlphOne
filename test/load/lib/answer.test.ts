// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isFailedAnswer } from './answer.ts'

test('a 200 answer with data and no errors passed', () => {
	assert.equal(isFailedAnswer(200, '{"data":{"version":"0.34.0"}}'), false)
})

test('a 200 answer with an empty errors list passed', () => {
	assert.equal(isFailedAnswer(200, '{"data":{"version":"0.34.0"},"errors":[]}'), false)
})

test('a 200 answer carrying a GraphQL error failed', () => {
	assert.equal(isFailedAnswer(200, '{"data":null,"errors":[{"message":"contact not found"}]}'), true)
})

test('an answer with a status other than 200 failed', () => {
	for (const status of [0, 400, 401, 429, 500, 503]) {
		assert.equal(isFailedAnswer(status, '{"data":{"version":"0.34.0"}}'), true)
	}
})

test('a 200 answer whose body is not a JSON object failed', () => {
	for (const body of [null, '', 'service unavailable', '[1,2]', 'null', '"text"']) {
		assert.equal(isFailedAnswer(200, body), true)
	}
})
