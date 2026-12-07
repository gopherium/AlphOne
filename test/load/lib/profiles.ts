// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Options, Scenario } from 'k6/options'

import { choiceSetting, countSetting, durationSetting, fractionSetting } from './settings.ts'
import type { Env } from './settings.ts'

/** profileNames are the load shapes a test can run, the default first. */
const profileNames = ['waiting-users', 'fixed-pace'] as const

/** ProfileName is one load shape a test can run. */
type ProfileName = (typeof profileNames)[number]

/**
 * Returns the k6 options of a load test: its load shape, its error limit and its setup time limit.
 * @param env - The environment holding the LOAD_ settings.
 * @returns The options a load script exports.
 */
export function loadOptions(env: Env): Options {
	const profile = choiceSetting(env, 'LOAD_PROFILE', profileNames)
	const maxErrorRate = fractionSetting(env, 'LOAD_MAX_ERROR_RATE', 0.01)
	return {
		scenarios: { [profile]: scenarioOf(profile, env) },
		thresholds: { failed_operations: [`rate<${maxErrorRate}`] },
		setupTimeout: durationSetting(env, 'LOAD_SETUP_TIMEOUT', '2m'),
	}
}

/**
 * Returns the k6 scenario of a load shape.
 * @param profile - The load shape.
 * @param env - The environment holding the LOAD_ settings.
 * @returns The scenario running that shape.
 */
function scenarioOf(profile: ProfileName, env: Env): Scenario {
	const users = countSetting(env, 'LOAD_USERS', 20)
	const duration = durationSetting(env, 'LOAD_DURATION', '2m')
	if (profile === 'waiting-users') {
		return { executor: 'constant-vus', vus: users, duration }
	}
	const maxUsers = countSetting(env, 'LOAD_MAX_USERS', 100)
	if (maxUsers < users) {
		throw new Error(`LOAD_MAX_USERS must be at least LOAD_USERS, got ${maxUsers} and ${users}`)
	}
	return {
		executor: 'constant-arrival-rate',
		rate: countSetting(env, 'LOAD_RATE', 50),
		timeUnit: '1s',
		duration,
		preAllocatedVUs: users,
		maxVUs: maxUsers,
	}
}
