// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Options } from 'k6/options'

import { choiceSetting, countSetting, durationSeconds, durationSetting, fractionSetting } from './settings.ts'
import type { Env } from './settings.ts'

/** profileNames are the load shapes a test can run, the default first. */
const profileNames = ['waiting-users', 'fixed-pace'] as const

/** allowanceDecimals is how many decimals of a drop allowance count before it is cut to a whole number. */
const allowanceDecimals = 6

/** LoadShape is the scenario of a load shape and the limits a run of it must keep. */
type LoadShape = Required<Pick<Options, 'scenarios' | 'thresholds'>>

/**
 * Returns the k6 options of a load test: its load shape, its limits and its setup time limit.
 * @param env - The environment holding the LOAD_ settings.
 * @returns The options a load script exports.
 */
export function loadOptions(env: Env): Options {
	const profile = choiceSetting(env, 'LOAD_PROFILE', profileNames)
	const shape = profile === 'waiting-users' ? waitingUsers(env) : fixedPace(env)
	return { ...shape, setupTimeout: durationSetting(env, 'LOAD_SETUP_TIMEOUT', '2m') }
}

/**
 * Returns the shape where each user sends again once its answer comes back.
 * @param env - The environment holding the LOAD_ settings.
 * @returns The scenario and the limit on failed operations.
 */
function waitingUsers(env: Env): LoadShape {
	return {
		scenarios: {
			'waiting-users': {
				executor: 'constant-vus',
				vus: countSetting(env, 'LOAD_USERS', 20),
				duration: durationSetting(env, 'LOAD_DURATION', '2m'),
			},
		},
		thresholds: { failed_operations: [`rate<=${maxErrorRate(env)}`] },
	}
}

/**
 * Returns the shape where operations start at a set rate whether or not the server keeps up.
 * @param env - The environment holding the LOAD_ settings.
 * @returns The scenario and the limits on failed operations and on operations that never start.
 */
function fixedPace(env: Env): LoadShape {
	const users = countSetting(env, 'LOAD_USERS', 20)
	const maxUsers = countSetting(env, 'LOAD_MAX_USERS', 100)
	if (maxUsers < users) {
		throw new Error(`LOAD_MAX_USERS must be at least LOAD_USERS, got ${maxUsers} and ${users}`)
	}
	const rate = countSetting(env, 'LOAD_RATE', 50)
	const duration = durationSetting(env, 'LOAD_DURATION', '2m')
	const plannedOperations = rate * durationSeconds(duration)
	return {
		scenarios: {
			'fixed-pace': {
				executor: 'constant-arrival-rate',
				rate,
				timeUnit: '1s',
				duration,
				preAllocatedVUs: users,
				maxVUs: maxUsers,
			},
		},
		thresholds: {
			failed_operations: [`rate<=${maxErrorRate(env)}`],
			dropped_iterations: [`count<=${dropAllowance(maxErrorRate(env), plannedOperations)}`],
		},
	}
}

/**
 * Returns how many planned operations may never start, the whole number within a share of them.
 * @param share - The share of the planned operations that may never start, above 0 up to 1.
 * @param plannedOperations - How many operations the run plans to start.
 * @returns The whole number of operations within that share.
 */
function dropAllowance(share: number, plannedOperations: number): number {
	return Math.floor(Number((share * plannedOperations).toFixed(allowanceDecimals)))
}

/**
 * Returns the share of operations a run may fail, the LOAD_MAX_ERROR_RATE setting.
 * @param env - The environment holding the LOAD_ settings.
 * @returns The share, above 0 up to 1.
 */
function maxErrorRate(env: Env): number {
	return fractionSetting(env, 'LOAD_MAX_ERROR_RATE', 0.01)
}
