// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { loadOptions } from './profiles.ts'

test('by default 20 users each wait for an answer for 2 minutes, failing above 1% of failed operations', () => {
	assert.deepEqual(loadOptions({}), {
		scenarios: { 'waiting-users': { executor: 'constant-vus', vus: 20, duration: '2m' } },
		thresholds: { failed_operations: ['rate<0.01'] },
		setupTimeout: '2m',
	})
})

test('the waiting users, the duration and the error limit are settings', () => {
	const options = loadOptions({ LOAD_USERS: '40', LOAD_DURATION: '5m', LOAD_MAX_ERROR_RATE: '0.05' })
	assert.deepEqual(options.scenarios, {
		'waiting-users': { executor: 'constant-vus', vus: 40, duration: '5m' },
	})
	assert.deepEqual(options.thresholds, { failed_operations: ['rate<0.05'] })
})

test('the fixed pace starts operations at a set rate whether or not the server keeps up', () => {
	const options = loadOptions({ LOAD_PROFILE: 'fixed-pace', LOAD_RATE: '80', LOAD_MAX_USERS: '200' })
	assert.deepEqual(options.scenarios, {
		'fixed-pace': {
			executor: 'constant-arrival-rate',
			rate: 80,
			timeUnit: '1s',
			duration: '2m',
			preAllocatedVUs: 20,
			maxVUs: 200,
		},
	})
})

test('the fixed pace defaults to 50 operations a second with up to 100 users', () => {
	const options = loadOptions({ LOAD_PROFILE: 'fixed-pace' })
	assert.deepEqual(options.scenarios, {
		'fixed-pace': {
			executor: 'constant-arrival-rate',
			rate: 50,
			timeUnit: '1s',
			duration: '2m',
			preAllocatedVUs: 20,
			maxVUs: 100,
		},
	})
})

test('a fixed pace allowing fewer users than it starts with is rejected', () => {
	assert.throws(() => loadOptions({ LOAD_PROFILE: 'fixed-pace', LOAD_USERS: '30', LOAD_MAX_USERS: '10' }),
		/LOAD_MAX_USERS must be at least LOAD_USERS/)
})

test('the setup time limit is a setting', () => {
	assert.equal(loadOptions({ LOAD_SETUP_TIMEOUT: '5m' }).setupTimeout, '5m')
})
