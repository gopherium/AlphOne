// SPDX-License-Identifier: AGPL-3.0-or-later

import http from 'k6/http'
import type { RefinedResponse, ResponseType } from 'k6/http'
import { Rate } from 'k6/metrics'

import { isFailedAnswer } from './answer.ts'
import { requiredSetting } from './settings.ts'
import type { Env } from './settings.ts'

/** Session is the graph address a load script sends to and the headers that sign each operation. */
export interface Session {
	graphURL: string
	headers: Record<string, string>
}

/** Operation is one GraphQL operation a load script sends, with the variables it sends for a context. */
export interface Operation<Context> {
	name: string
	document: string
	variables: (context: Context) => Record<string, unknown>
}

/** failedOperations is the share of operations whose answer failed, the metric the error limit applies to. */
export const failedOperations = new Rate('failed_operations')

/**
 * Returns the session the ALPHONE_URL and ALPHONE_TOKEN settings name.
 * @param env - The environment holding the settings.
 * @returns The session every operation of the script is sent through.
 */
export function sessionFrom(env: Env): Session {
	const address = requiredSetting(env, 'ALPHONE_URL').replace(/\/+$/, '')
	return {
		graphURL: `${address}/api/graphql`,
		headers: {
			'Content-Type': 'application/json',
			Authorization: `Bearer ${requiredSetting(env, 'ALPHONE_TOKEN')}`,
		},
	}
}

/**
 * Sends one operation and counts whether its answer failed.
 * @param session - The session to send through.
 * @param operation - The operation to send.
 * @param context - What the operation reads its variables from.
 */
export function sendOperation<Context>(session: Session, operation: Operation<Context>, context: Context): void {
	const answer = operationAnswer(session, operation, context)
	recordFailure(operation, isFailedAnswer(answer.status, answerText(answer)))
}

/**
 * Sends one operation, counts whether its answer failed, and returns the answer's data, null when it failed.
 * @param session - The session to send through.
 * @param operation - The operation to send.
 * @param context - What the operation reads its variables from.
 * @returns The data of the answer, or null.
 */
export function operationData<Context>(session: Session, operation: Operation<Context>, context: Context): unknown {
	const answer = operationAnswer(session, operation, context)
	const text = answerText(answer)
	const isFailed = isFailedAnswer(answer.status, text)
	recordFailure(operation, isFailed)
	if (isFailed) {
		return null
	}
	return (JSON.parse(String(text)) as { data: unknown }).data
}

/**
 * Returns the graph's answer to one operation, sent tagged with the operation's name.
 * @param session - The session to send through.
 * @param operation - The operation to send.
 * @param context - What the operation reads its variables from.
 * @returns The answer.
 */
function operationAnswer<Context>(
	session: Session, operation: Operation<Context>, context: Context,
): RefinedResponse<ResponseType | undefined> {
	const body = JSON.stringify({ query: operation.document, variables: operation.variables(context) })
	return http.post(session.graphURL, body, { headers: session.headers, tags: { operation: operation.name } })
}

/**
 * Returns the body of an answer as text, null when it has none.
 * @param answer - The answer.
 * @returns The body text, or null.
 */
function answerText(answer: RefinedResponse<ResponseType | undefined>): string | null {
	return typeof answer.body === 'string' ? answer.body : null
}

/**
 * Records in the failed operations metric whether one answer of an operation failed.
 * @param operation - The operation the answer belongs to.
 * @param isFailed - Whether the answer failed.
 */
function recordFailure<Context>(operation: Operation<Context>, isFailed: boolean): void {
	failedOperations.add(isFailed, { operation: operation.name })
}
