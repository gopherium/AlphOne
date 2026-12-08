// SPDX-License-Identifier: AGPL-3.0-or-later

/** Env is the environment a load script reads its settings from, k6's __ENV. */
export type Env = Record<string, string | undefined>

/** wholeNumberPattern matches a whole number written with digits only. */
const wholeNumberPattern = /^[0-9]+$/

/** durationPattern matches a k6 duration such as 90s, 2m or 1h30m. */
const durationPattern = /^([0-9]+(ms|s|m|h))+$/

/** durationPartPattern matches each number and unit of a k6 duration. */
const durationPartPattern = /([0-9]+)(ms|s|m|h)/g

/** unitSeconds is how many seconds one of each duration unit lasts. */
const unitSeconds: Record<string, number> = { ms: 0.001, s: 1, m: 60, h: 3600 }

/**
 * Returns a count setting, its default when it is unset or empty.
 * @param env - The environment to read.
 * @param name - The setting name.
 * @param fallback - The default count.
 * @returns The count, a whole number from 1.
 */
export function countSetting(env: Env, name: string, fallback: number): number {
	const text = env[name]
	if (!text) {
		return fallback
	}
	const count = Number(text)
	if (!wholeNumberPattern.test(text) || count < 1) {
		throw new Error(`${name} must be a whole number from 1, got "${text}"`)
	}
	return count
}

/**
 * Returns a duration setting as k6 reads it, its default when it is unset or empty.
 * @param env - The environment to read.
 * @param name - The setting name.
 * @param fallback - The default duration.
 * @returns The duration text, such as 2m.
 */
export function durationSetting(env: Env, name: string, fallback: string): string {
	const text = env[name]
	if (!text) {
		return fallback
	}
	if (!durationPattern.test(text)) {
		throw new Error(`${name} must be a duration such as 90s or 2m, got "${text}"`)
	}
	return text
}

/**
 * Returns how many seconds a k6 duration lasts.
 * @param duration - The duration text, such as 90s or 1h30m.
 * @returns The seconds its parts add up to.
 */
export function durationSeconds(duration: string): number {
	let seconds = 0
	for (const part of duration.matchAll(durationPartPattern)) {
		seconds += Number(part[1]) * unitSeconds[part[2]]
	}
	return seconds
}

/**
 * Returns a fraction setting, its default when it is unset or empty.
 * @param env - The environment to read.
 * @param name - The setting name.
 * @param fallback - The default fraction.
 * @returns The fraction, above 0 up to 1.
 */
export function fractionSetting(env: Env, name: string, fallback: number): number {
	const text = env[name]
	if (!text) {
		return fallback
	}
	const fraction = Number(text)
	if (!(fraction > 0 && fraction <= 1)) {
		throw new Error(`${name} must be a number above 0 up to 1, got "${text}"`)
	}
	return fraction
}

/**
 * Returns a setting that must be set.
 * @param env - The environment to read.
 * @param name - The setting name.
 * @returns The setting's text.
 */
export function requiredSetting(env: Env, name: string): string {
	const text = env[name]
	if (!text) {
		throw new Error(`set ${name}`)
	}
	return text
}

/**
 * Returns a setting that must be one of a list, the first of the list when it is unset or empty.
 * @param env - The environment to read.
 * @param name - The setting name.
 * @param choices - The accepted values, the default first.
 * @returns The chosen value.
 */
export function choiceSetting<Choice extends string>(env: Env, name: string, choices: readonly Choice[]): Choice {
	const text = env[name]
	if (!text) {
		return choices[0]
	}
	const choice = choices.find((candidate) => candidate === text)
	if (choice === undefined) {
		throw new Error(`${name} must be one of ${choices.join(', ')}, got "${text}"`)
	}
	return choice
}
