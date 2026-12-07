// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { loadOptions } from './profiles.ts'

test('by default 20 users each wait for an answer for 2 minutes, failing above 1% of failed operations', () => {
	assert.deepEqual(loadOptions({}), {
		scenarios: { 'waiting-users': { executor: 'constant-vus', vus: 20, duration: '2m' } },
		thresholds: { failed_operations: ['rate<=0.01'] },
		setupTimeout: '2m',
	})
})

test('the waiting users, the duration and the error limit are settings', () => {
	const options = loadOptions({ LOAD_USERS: '40', LOAD_DURATION: '5m', LOAD_MAX_ERROR_RATE: '0.05' })
	assert.deepEqual(options.scenarios, {
		'waiting-users': { executor: 'constant-vus', vus: 40, duration: '5m' },
	})
	assert.deepEqual(options.thresholds, { failed_operations: ['rate<=0.05'] })
})

test('a fixed pace also fails when more than the error limit of its planned operations never start', () => {
	assert.deepEqual(loadOptions({ LOAD_PROFILE: 'fixed-pace' }).thresholds, {
		failed_operations: ['rate<=0.01'],
		dropped_iterations: ['count<=60'],
	})
	const options = loadOptions({
		LOAD_PROFILE: 'fixed-pace', LOAD_RATE: '80', LOAD_DURATION: '90s', LOAD_MAX_ERROR_RATE: '0.05',
	})
	assert.deepEqual(options.thresholds, {
		failed_operations: ['rate<=0.05'],
		dropped_iterations: ['count<=360'],
	})
})

test('a fixed pace may drop the whole share its error limit allows, whatever the rounding of the product', () => {
	for (const [maxErrorRate, dropAllowance] of [['0.29', 29], ['0.57', 57], ['0.07', 7], ['0.015', 1]] as const) {
		const options = loadOptions({
			LOAD_PROFILE: 'fixed-pace', LOAD_RATE: '100', LOAD_DURATION: '1s', LOAD_MAX_ERROR_RATE: maxErrorRate,
		})
		assert.deepEqual(options.thresholds?.dropped_iterations, [`count<=${dropAllowance}`])
	}
})

/**
 * Returns the scenarios of a fixed pace over the default 20 users and 2 minutes.
 * @param rate - The operations started each second.
 * @param maxUsers - The most users the pace may start.
 * @returns The scenarios k6 runs.
 */
function fixedPaceScenarios(rate: number, maxUsers: number): object {
	return {
		'fixed-pace': {
			executor: 'constant-arrival-rate',
			rate,
			timeUnit: '1s',
			duration: '2m',
			preAllocatedVUs: 20,
			maxVUs: maxUsers,
		},
	}
}

test('the fixed pace starts operations at a set rate whether or not the server keeps up', () => {
	const options = loadOptions({ LOAD_PROFILE: 'fixed-pace', LOAD_RATE: '80', LOAD_MAX_USERS: '200' })
	assert.deepEqual(options.scenarios, fixedPaceScenarios(80, 200))
})

test('the fixed pace defaults to 50 operations a second with up to 100 users', () => {
	assert.deepEqual(loadOptions({ LOAD_PROFILE: 'fixed-pace' }).scenarios, fixedPaceScenarios(50, 100))
})

test('a fixed pace allowing fewer users than it starts with is rejected', () => {
	assert.throws(() => loadOptions({ LOAD_PROFILE: 'fixed-pace', LOAD_USERS: '30', LOAD_MAX_USERS: '10' }),
		/LOAD_MAX_USERS must be at least LOAD_USERS/)
})

test('the setup time limit is a setting', () => {
	assert.equal(loadOptions({ LOAD_SETUP_TIMEOUT: '5m' }).setupTimeout, '5m')
})
