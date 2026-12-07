// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
	choiceSetting, countSetting, durationSeconds, durationSetting, fractionSetting, requiredSetting,
} from './settings.ts'

test('a count setting left unset or empty gives its default', () => {
	assert.equal(countSetting({}, 'LOAD_USERS', 20), 20)
	assert.equal(countSetting({ LOAD_USERS: '' }, 'LOAD_USERS', 20), 20)
})

test('a count setting reads a whole number from 1', () => {
	assert.equal(countSetting({ LOAD_USERS: '40' }, 'LOAD_USERS', 20), 40)
})

test('a count setting that is not a whole number from 1 is rejected', () => {
	for (const value of ['0', '-1', '2.5', 'abc', '1e3', ' 4']) {
		assert.throws(() => countSetting({ LOAD_USERS: value }, 'LOAD_USERS', 20),
			/LOAD_USERS must be a whole number from 1/)
	}
})

test('a duration setting reads a k6 duration', () => {
	assert.equal(durationSetting({}, 'LOAD_DURATION', '2m'), '2m')
	assert.equal(durationSetting({ LOAD_DURATION: '90s' }, 'LOAD_DURATION', '2m'), '90s')
	assert.equal(durationSetting({ LOAD_DURATION: '1h30m' }, 'LOAD_DURATION', '2m'), '1h30m')
})

test('a duration setting k6 cannot read is rejected', () => {
	for (const value of ['2', '2 minutes', 'm', '1.5m']) {
		assert.throws(() => durationSetting({ LOAD_DURATION: value }, 'LOAD_DURATION', '2m'),
			/LOAD_DURATION must be a duration such as 90s or 2m/)
	}
})

test('a duration is as many seconds as its parts add up to', () => {
	assert.equal(durationSeconds('90s'), 90)
	assert.equal(durationSeconds('2m'), 120)
	assert.equal(durationSeconds('1h30m'), 5400)
	assert.equal(durationSeconds('1m30s500ms'), 90.5)
})

test('a fraction setting reads a number above 0 up to 1', () => {
	assert.equal(fractionSetting({}, 'LOAD_MAX_ERROR_RATE', 0.01), 0.01)
	assert.equal(fractionSetting({ LOAD_MAX_ERROR_RATE: '0.05' }, 'LOAD_MAX_ERROR_RATE', 0.01), 0.05)
	assert.equal(fractionSetting({ LOAD_MAX_ERROR_RATE: '1' }, 'LOAD_MAX_ERROR_RATE', 0.01), 1)
})

test('a fraction setting outside above 0 up to 1 is rejected', () => {
	for (const value of ['0', '-0.1', '1.5', 'abc']) {
		assert.throws(() => fractionSetting({ LOAD_MAX_ERROR_RATE: value }, 'LOAD_MAX_ERROR_RATE', 0.01),
			/LOAD_MAX_ERROR_RATE must be a number above 0 up to 1/)
	}
})

test('a required setting gives its value', () => {
	assert.equal(requiredSetting({ ALPHONE_URL: 'http://localhost:8090' }, 'ALPHONE_URL'), 'http://localhost:8090')
})

test('a required setting left unset or empty is rejected', () => {
	for (const env of [{}, { ALPHONE_URL: '' }]) {
		assert.throws(() => requiredSetting(env, 'ALPHONE_URL'), /set ALPHONE_URL/)
	}
})

test('a choice setting gives its default or one of its choices', () => {
	const profiles = ['waiting-users', 'fixed-pace']
	assert.equal(choiceSetting({}, 'LOAD_PROFILE', profiles), 'waiting-users')
	assert.equal(choiceSetting({ LOAD_PROFILE: 'fixed-pace' }, 'LOAD_PROFILE', profiles), 'fixed-pace')
})

test('a choice setting outside its choices is rejected', () => {
	assert.throws(() => choiceSetting({ LOAD_PROFILE: 'spike' }, 'LOAD_PROFILE', ['waiting-users', 'fixed-pace']),
		/LOAD_PROFILE must be one of waiting-users, fixed-pace/)
})
