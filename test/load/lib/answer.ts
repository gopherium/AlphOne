// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Reports whether a graph answer failed: a status other than 200, a body that is not a JSON object, or any error.
 * @param status - The HTTP status of the answer, 0 when no answer came.
 * @param body - The answer body, null when there is none.
 * @returns Whether the answer counts as a failed operation.
 */
export function isFailedAnswer(status: number, body: string | null): boolean {
	if (status !== 200 || !body) {
		return true
	}
	const answer = jsonObject(body)
	if (answer === null) {
		return true
	}
	return Array.isArray(answer.errors) && answer.errors.length > 0
}

/**
 * Returns the object a JSON text holds, or null when the text is not JSON or not an object.
 * @param text - The JSON text.
 * @returns The parsed object, or null.
 */
function jsonObject(text: string): Record<string, unknown> | null {
	let parsed: unknown
	try {
		parsed = JSON.parse(text)
	} catch {
		return null
	}
	if (typeof parsed !== 'object' || parsed === null) {
		return null
	}
	if (Array.isArray(parsed)) {
		return null
	}
	return parsed as Record<string, unknown>
}
