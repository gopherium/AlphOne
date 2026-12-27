// SPDX-License-Identifier: AGPL-3.0-or-later

import { errorText, formatNumber } from '@gopherium/gottext'
import { UnauthorizedError } from '@gopherium/react-auth'
import { cacheExchange } from '@urql/exchange-graphcache'
import { relayPagination } from '@urql/exchange-graphcache/extras'
import { retryExchange } from '@urql/exchange-retry'
import { createClient as createEventStreamClient } from 'graphql-sse'
import { Client, composeExchanges, fetchExchange, getOperationName, subscriptionExchange } from 'urql'
import type { CombinedError, Exchange, Operation, OperationResult } from 'urql'
import { map, pipe, tap } from 'wonka'

import { ValidationError, validationMessage } from './errors'
import type { FrontendPlugin } from './index'

/** The graph endpoint every operation is posted to. */
const graphEndpoint = '/api/graphql'

/** The bounds of the wait between event stream reconnections. */
const initialRetryDelay = 1_000
const maxRetryDelay = 30_000

/**
 * Returns how long to wait before the next event stream reconnection.
 * @param retries - How many reconnections have already been attempted.
 * @returns The delay in milliseconds, capped and jittered.
 */
function retryDelay(retries: number): number {
	const delay = Math.min(initialRetryDelay * 2 ** retries, maxRetryDelay)
	return delay / 2 + (Math.random() * delay) / 2
}

/**
 * Returns the extensions code the first graph error of a failure carries.
 * @param error - The failure a graph operation answered with.
 * @returns The code, or undefined for a transport failure.
 */
function errorCode(error: CombinedError): string | undefined {
	const code = error.graphQLErrors[0]?.extensions?.code
	return typeof code === 'string' ? code : undefined
}

/**
 * Returns the extensions the first graph error of a failure carries.
 * @param error - The failure a graph operation answered with.
 * @returns The extensions, empty when the operation succeeded.
 */
export function graphExtensions(error: CombinedError | undefined): Record<string, unknown> {
	return (error?.graphQLErrors[0]?.extensions ?? {}) as Record<string, unknown>
}

/** ErrorCopy names the translated templates a refused answer is rendered from. */
export interface ErrorCopy {
	/** templates answers the message each reason stands for, keyed by reason. */
	templates: () => Record<string, string>
	/** fallback answers the words shown when the server said nothing readable. */
	fallback: () => string
}

/** copy holds the templates the screens render a refused answer from. */
let copy: ErrorCopy = { templates: () => ({}), fallback: () => '' }

/**
 * Stores the translated copy every refused answer is rendered from.
 * @param chosen - The templates and the words to fall back on.
 */
export function configureErrorText(chosen: ErrorCopy): void {
	copy = chosen
}

/**
 * Returns the data an answer carries, every number written in the format locale.
 * @param meta - The data the answer carries, of any shape.
 * @returns The data a template is filled from, or undefined when the answer carries no object.
 */
function writtenMeta(meta: unknown): Record<string, unknown> | undefined {
	if (typeof meta !== 'object' || meta === null) {
		return undefined
	}
	return Object.fromEntries(
		Object.entries(meta).map(([name, value]) => [name, typeof value === 'number' ? formatNumber(value) : value]),
	)
}

/**
 * Returns what a reader is shown for a refused answer, in their own language.
 * @param error - The failure a graph operation answered with.
 * @returns The message to show.
 */
function spokenMessage(error: CombinedError): string {
	const answered = error.graphQLErrors[0]
	const extensions = (answered?.extensions ?? {}) as Record<string, unknown>
	const reason = extensions.reason
	return errorText(
		{
			message: answered?.message ?? error.message,
			code: typeof reason === 'string' ? reason : undefined,
			meta: writtenMeta(extensions.meta),
		},
		copy.templates(),
		copy.fallback(),
	)
}

/** StoredReason is a reason a server named as data, its stable code beside the values it carries. */
export interface StoredReason {
	/** code is the stable snake_case name of the reason. */
	code: string
	/** meta carries the named values the reason's message is filled from. */
	meta?: unknown
}

/**
 * Returns what a reader is shown for a reason a server named, in their own language.
 * @param reason - The code and the values the server named.
 * @param templates - The translated message each code stands for.
 * @param fallback - The words shown when no template fits the reason.
 * @returns The message to show.
 */
export function reasonText(reason: StoredReason, templates: Record<string, string>, fallback: string): string {
	return errorText({ message: fallback, code: reason.code, meta: writtenMeta(reason.meta) }, templates, fallback)
}

/**
 * Reports whether a failure is the one a graph operation answers with.
 * @param error - The failure to read.
 * @returns Whether it carries the graph errors of an answer.
 */
function answeredFailure(error: unknown): error is CombinedError {
	return typeof error === 'object' && error !== null && 'graphQLErrors' in error && Array.isArray(error.graphQLErrors)
}

/**
 * Maps a graph failure onto the error class the screens branch on, keeping an error a call threw as it is.
 * @param error - The failure a graph operation answered with, or what its call threw.
 * @returns The mapped error, or undefined when the operation succeeded.
 */
export function graphError(error: unknown): Error | undefined {
	if (!error) {
		return undefined
	}
	if (!answeredFailure(error)) {
		return error instanceof Error ? error : new Error(String(error))
	}
	const message = spokenMessage(error)
	switch (errorCode(error)) {
		case 'UNAUTHENTICATED':
			return new UnauthorizedError(message)
		case 'VALIDATION':
		case 'CONFLICT':
			return new ValidationError(message)
		default:
			return new Error(message)
	}
}

/**
 * Reports whether a failure is an answer naming the reason the server refused.
 * @param error - The failure to read.
 * @returns Whether a reason came with it.
 */
function namesReason(error: unknown): error is CombinedError {
	return answeredFailure(error) && typeof graphExtensions(error).reason === 'string'
}

/**
 * Returns the words a graph failure rejected a value with.
 * @param failure - The failure a graph operation answered with, or what its call threw.
 * @returns The server's words when it rejected the value, or an empty string for any other failure.
 */
export function rejectionMessage(failure: unknown): string {
	return validationMessage(graphError(failure), '')
}

/**
 * Returns the words a server sent with a failed write, on their own.
 * @param error - The failure the write answered with.
 * @returns The sentence of the reason the server named or its words rejecting the values, else an empty string.
 */
export function serverFailureMessage(error: unknown): string {
	return namesReason(error) ? spokenMessage(error) : rejectionMessage(error)
}

/**
 * Returns what a failed write says: what failed, then the server's words when it named a reason or rejected the values.
 * @param failureSummary - The sentence naming what failed.
 * @param error - The failure the write answered with.
 * @returns The words of the toast.
 */
export function writeFailure(failureSummary: string, error: unknown): string {
	const serverMessage = serverFailureMessage(error)
	return serverMessage === '' ? failureSummary : `${failureSummary} ${serverMessage}`
}

/**
 * Returns an exchange announcing every operation the graph rejects as unauthenticated.
 * @param onSessionExpired - Called once per rejected operation.
 * @returns The exchange reporting expiry as a side effect.
 */
function sessionExchange(onSessionExpired: () => void): Exchange {
	return ({ forward }) =>
		(operations$) =>
			pipe(
				forward(operations$),
				tap((result) => {
					if (result.error && errorCode(result.error) === 'UNAUTHENTICATED') {
						onSessionExpired()
					}
				}),
			)
}

/** GraphClient carries the configured client beside its doorbell. */
export interface GraphClient {
	/** client serves every graph operation the screens run. */
	client: Client
	/** refetch reruns the named active queries against the network. */
	refetch: (operations: readonly string[]) => void
	/** onRefetch calls the listener with the operations every refetch names, returning its removal. */
	onRefetch: (listener: (operations: readonly string[]) => void) => () => void
	/** onStreamOpen calls the listener on every event stream connection, returning its removal. */
	onStreamOpen: (listener: () => void) => () => void
}

/**
 * Returns the subscription exchange beside the registrar for its connections.
 * @returns The exchange and the registrar taking connection listeners.
 */
function eventStreamExchange(): { exchange: Exchange; onStreamOpen: GraphClient['onStreamOpen'] } {
	const listeners = new Set<() => void>()
	const stream = createEventStreamClient({
		url: graphEndpoint,
		credentials: 'same-origin',
		retryAttempts: Infinity,
		retry: (retries) =>
			new Promise((resolve) => {
				setTimeout(resolve, retryDelay(retries))
			}),
		on: {
			connected: () => {
				for (const listener of listeners) {
					listener()
				}
			},
		},
	})
	const exchange = subscriptionExchange({
		forwardSubscription: (request) => ({
			subscribe: (sink) => ({
				unsubscribe: stream.subscribe({ ...request, query: request.query as string }, sink),
			}),
		}),
	})
	return {
		exchange,
		onStreamOpen: (listener) => {
			listeners.add(listener)
			return () => {
				listeners.delete(listener)
			}
		},
	}
}

/** The bounds of the wait between resends of a refused read. */
const initialResendDelay = 100
const maxResendDelay = 1_000
const maxResendAttempts = 3

/**
 * Returns whether a failure is the graph endpoint refusing a read for concurrency.
 * @param error - The failure a graph operation answered with.
 * @param operation - The operation that failed.
 * @returns Whether the operation is worth resending.
 */
function refusedRead(error: CombinedError, operation: Operation): boolean {
	return operation.kind === 'query' && (error.response as Response | undefined)?.status === 429
}

/**
 * Returns the exchange resending a read the graph endpoint refused for concurrency.
 * @returns The retry exchange.
 */
export function graphRetryExchange(): Exchange {
	return retryExchange({
		initialDelayMs: initialResendDelay,
		maxDelayMs: maxResendDelay,
		maxNumberAttempts: maxResendAttempts,
		randomDelay: true,
		retryIf: refusedRead,
	})
}

/** GraphKeys names how the cache tells apart each GraphQL type without an id, by type name. */
export type GraphKeys = Record<string, (data: Record<string, unknown>) => string | null>

/** GraphKeyedPlugin is a plugin as the cache reads it, by its id and the types it keys. */
type GraphKeyedPlugin = Pick<FrontendPlugin, 'id' | 'graphKeys'>

/**
 * Returns the keys of the core types the graph returns without an id.
 * @returns A fresh map of the core keys.
 */
function coreGraphKeys(): GraphKeys {
	return {
		AdminSettings: () => null,
		ContactPage: () => null,
		CreateTaskPayload: () => null,
		CreateWebhookPayload: () => null,
		LoginPayload: () => null,
	}
}

/**
 * Returns the core keys beside every key the plugins declare, refusing a type keyed twice.
 * @param plugins - The plugins whose keys join the core ones.
 * @returns A fresh map of every key.
 */
export function graphKeysOf(plugins: readonly GraphKeyedPlugin[]): GraphKeys {
	const keys = coreGraphKeys()
	const owners = new Map(Object.keys(keys).map((typename) => [typename, 'the core']))
	for (const plugin of plugins) {
		for (const [typename, key] of Object.entries(plugin.graphKeys ?? {})) {
			const owner = owners.get(typename)
			if (owner !== undefined) {
				throw new Error(`graph: ${plugin.id} keys ${typename}, which ${owner} already keys`)
			}
			owners.set(typename, plugin.id)
			keys[typename] = key
		}
	}
	return keys
}

/**
 * Returns a result without its data when it is a read the graph failed.
 * @param result - The result of an operation.
 * @returns The result, the same one unless it is a failed read.
 */
function withoutDataOfFailedRead(result: OperationResult): OperationResult {
	return result.operation.kind === 'query' && result.error !== undefined ? { ...result, data: undefined } : result
}

/**
 * Passes the graph's results on, a failed read without its data.
 * @param input - The exchange the results come from.
 * @returns The function handing operations on.
 */
const failedReadExchange: Exchange = ({ forward }) => (operations$) =>
	pipe(forward(operations$), map(withoutDataOfFailedRead))

/**
 * Returns the normalized cache exchange configured for the AlphOne schema and the plugins' types.
 * @param keys - The keys the cache files each type without an id by.
 * @returns The cache exchange, which stores nothing of a failed read.
 */
export function graphCacheExchange(keys: GraphKeys): Exchange {
	return composeExchanges([
		cacheExchange({
			keys,
			resolvers: {
				Query: {
					contacts: relayPagination(),
				},
			},
		}),
		failedReadExchange,
	])
}

/**
 * Returns an exchange tracking active queries beside the trigger rerunning them and its listener registrar.
 * @returns The exchange, the trigger naming which queries to rerun, and the registrar told of each trigger.
 */
export function doorbellExchange(): {
	exchange: Exchange
	refetch: GraphClient['refetch']
	onRefetch: GraphClient['onRefetch']
} {
	const active = new Map<number, Operation>()
	const listeners = new Set<(operations: readonly string[]) => void>()
	let graphClient!: Client
	const exchange: Exchange = ({ client, forward }) => {
		graphClient = client
		return (operations$) =>
			forward(
				pipe(
					operations$,
					tap((operation) => {
						if (operation.kind === 'query') {
							active.set(operation.key, operation)
						} else if (operation.kind === 'teardown') {
							active.delete(operation.key)
						}
					}),
				),
			)
	}
	const refetch: GraphClient['refetch'] = (operations) => {
		const wanted = new Set<string | undefined>(operations)
		for (const operation of active.values()) {
			if (wanted.has(getOperationName(operation.query))) {
				graphClient.reexecuteOperation(
					graphClient.createRequestOperation('query', operation, {
						...operation.context,
						requestPolicy: 'network-only',
					}),
				)
			}
		}
		for (const listener of listeners) {
			listener(operations)
		}
	}
	const onRefetch: GraphClient['onRefetch'] = (listener) => {
		listeners.add(listener)
		return () => {
			listeners.delete(listener)
		}
	}
	return { exchange, refetch, onRefetch }
}

/** RouterRefusal is the JSON answer a route refuses a request with before the graph reads it. */
interface RouterRefusal {
	/** error is the refusal in the server's words. */
	error: string
	/** code is the stable snake_case name of the refusal. */
	code: string
}

/**
 * Reports whether a parsed answer is a router refusal naming its code.
 * @param body - The parsed answer, of any shape.
 * @returns Whether it carries a message beside a code.
 */
function routerRefusal(body: unknown): body is RouterRefusal {
	return typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string' &&
		'code' in body && typeof body.code === 'string'
}

/**
 * Returns the answer the graph client reads, a router refusal turned into the refused input naming its code.
 * @param response - The answer the server sent.
 * @returns The answer, rewritten only for a router refusal.
 */
async function graphReadable(response: Response): Promise<Response> {
	if (response.status !== 403 || !response.headers.get('Content-Type')?.includes('application/json')) {
		return response
	}
	const body: unknown = await response.clone().json().catch(() => undefined)
	if (!routerRefusal(body)) {
		return response
	}
	return Response.json(
		{ errors: [{ message: body.error, extensions: { code: 'VALIDATION', reason: body.code } }] },
		{ status: response.status, statusText: response.statusText },
	)
}

/**
 * Fetches one graph request, reading a router refusal as a graph error.
 * @param input - The address the request goes to.
 * @param init - The request options.
 * @returns The answer the graph client reads.
 */
export async function graphFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
	return graphReadable(await fetch(input, init))
}

/**
 * Returns the configured graph client every screen and plugin of one signed-in account shares.
 * @param options - The session expiry callback bridging to the auth layer, beside the keys the cache files answers by.
 * @returns The client beside its doorbell trigger.
 */
export function createGraphClient(options: { onSessionExpired: () => void; keys?: GraphKeys }): GraphClient {
	const doorbell = doorbellExchange()
	const stream = eventStreamExchange()
	const client = new Client({
		url: graphEndpoint,
		fetch: graphFetch,
		fetchOptions: { credentials: 'same-origin' },
		preferGetMethod: false,
		exchanges: [
			doorbell.exchange,
			graphCacheExchange(options.keys ?? graphKeysOf([])),
			sessionExchange(options.onSessionExpired),
			stream.exchange,
			graphRetryExchange(),
			fetchExchange,
		],
	})
	return { client, refetch: doorbell.refetch, onRefetch: doorbell.onRefetch, onStreamOpen: stream.onStreamOpen }
}
