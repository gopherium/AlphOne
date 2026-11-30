// SPDX-License-Identifier: AGPL-3.0-or-later

import { graphFetch, printGraphDocument } from '@alphone/frontend-sdk'
import type { TypedDocumentNode } from '@graphql-typed-document-node/core'

import {
	InvalidCredentialsError,
	InvalidTokenError,
	RateLimitedError,
	UnauthorizedError,
} from '@gopherium/react-auth'
import {
	LastPrivilegedError,
	RoleChangedError,
	RoleNotGrantableError,
	RoleRefusedError,
	RoleUnknownError,
	SelfDisableError,
	SelfRoleError,
	UserNotEditableError,
	UserNotFoundError,
	ValidationError,
} from '@gopherium/react-auth/admin'
import type { Invitation, NewInvite, User } from '@gopherium/react-auth/admin'

import {
	acceptInviteMutation,
	inviteMutation,
	loginMutation,
	logoutMutation,
	meQuery,
	requestPasswordResetMutation,
	resendInviteMutation,
	resetPasswordMutation,
	setUserDisabledMutation,
	setUserRoleMutation,
	usersQuery,
} from './operations'

interface GraphError {
	message: string
	extensions?: { code?: string; reason?: string; meta?: Record<string, unknown>; retryAfter?: number }
}

interface GraphResult<TData> {
	data?: TData | null
	errors?: GraphError[]
}

/**
 * Posts one typed operation to the graph endpoint, refusing a rate limited answer.
 * @param document - The typed operation document.
 * @param variables - The operation variables.
 * @param signal - Aborts the in-flight request.
 * @returns The raw answer.
 */
async function post<TData, TVariables>(
	document: TypedDocumentNode<TData, TVariables>,
	variables?: TVariables,
	signal?: AbortSignal,
): Promise<Response> {
	const response = await graphFetch('/api/graphql', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ query: printGraphDocument(document), variables }),
		signal,
	})
	if (response.status === 429) {
		throw new RateLimitedError('too many requests')
	}
	return response
}

/**
 * Posts one typed operation to the graph endpoint, failing on any answer that is not ok.
 * @param document - The typed operation document.
 * @param variables - The operation variables.
 * @param signal - Aborts the in-flight request.
 * @returns The parsed data and errors envelope.
 */
async function execute<TData, TVariables>(
	document: TypedDocumentNode<TData, TVariables>,
	variables?: TVariables,
	signal?: AbortSignal,
): Promise<GraphResult<TData>> {
	const response = await post(document, variables, signal)
	if (!response.ok) {
		throw new Error(`graphql request failed with status ${response.status}`)
	}
	return (await response.json()) as GraphResult<TData>
}

/**
 * Posts one account write to the graph endpoint, failing a refused request with the reason its answer names.
 * @param document - The typed operation document.
 * @param variables - The operation variables.
 * @param signal - Aborts the in-flight request.
 * @returns The parsed data and errors envelope.
 */
async function executeWrite<TData, TVariables>(
	document: TypedDocumentNode<TData, TVariables>,
	variables: TVariables,
	signal?: AbortSignal,
): Promise<GraphResult<TData>> {
	const response = await post(document, variables, signal)
	if (!response.ok) {
		throw await refusedRequest(response)
	}
	return (await response.json()) as GraphResult<TData>
}

/**
 * Returns the plain error a rejected account write fails with, carrying its reason as code.
 * @param reason - The stable reason the server named.
 * @returns The error.
 */
function writeErrorOf(reason: string): Error {
	return Object.assign(new Error('account write refused'), { code: reason })
}

/**
 * Returns the error a rate limited account write fails with, carrying the reason as code when the server named one.
 * @param reason - The stable reason the server named, if any.
 * @returns The error.
 */
function rateLimitErrorOf(reason: string | undefined): RateLimitedError {
	const error = new RateLimitedError('too many requests')
	return reason === undefined ? error : Object.assign(error, { code: reason })
}

/**
 * Returns the error an account write request turned down by the server fails with.
 * @param response - The answer whose status is not ok.
 * @returns A plain error carrying the reason the answer names, else one naming the status.
 */
async function refusedRequest(response: Response): Promise<Error> {
	const body = (await response.json().catch(() => undefined)) as GraphResult<unknown> | null | undefined
	const reason = body?.errors?.[0]?.extensions?.reason
	return reason ? writeErrorOf(reason) : new Error(`graphql request failed with status ${response.status}`)
}

/**
 * Returns the first error of a graph result.
 * @param result - The parsed graph response.
 * @returns The first error, or undefined without errors.
 */
function firstError<TData>(result: GraphResult<TData>): GraphError | undefined {
	return result.errors?.[0]
}

/**
 * Returns the first error code of a graph result.
 * @param result - The parsed graph response.
 * @returns The extensions code, or undefined without errors.
 */
function firstCode<TData>(result: GraphResult<TData>): string | undefined {
	return result.errors?.[0]?.extensions?.code
}

/**
 * Returns the first error message of a graph result.
 * @param result - The parsed graph response.
 * @param fallback - The message used when no error carries one.
 * @returns The message explaining the failure.
 */
function firstMessage<TData>(result: GraphResult<TData>, fallback: string): string {
	return result.errors?.[0]?.message ?? fallback
}

/**
 * Maps a graph user onto the admin account shape.
 * @param user - The graph user selection.
 * @returns The account as the admin screens consume it.
 */
function toAccount(user: {
	id: string
	email: string
	name: string
	disabled: boolean
	confirmed: boolean
	createdAt: string
	role?: string
	withinReach: boolean
}): User {
	return {
		id: user.id,
		email: user.email,
		name: user.name,
		disabled: user.disabled,
		confirmed: user.confirmed,
		created_at: new Date(user.createdAt),
		role: user.role ?? '',
		editable: user.withinReach,
	}
}

/**
 * Loads the session through the me query.
 * @param signal - Aborts the in-flight request.
 * @returns The current user, or null when unauthenticated.
 */
async function fetchSession(signal?: AbortSignal) {
	const result = await execute(meQuery, undefined, signal)
	if (firstCode(result) === 'UNAUTHENTICATED') {
		return null
	}
	if (!result.data) {
		throw new Error(firstMessage(result, 'loading session failed'))
	}
	return result.data.me
}

/**
 * Logs in through the login mutation.
 * @param email - The account email address.
 * @param password - The account password.
 * @returns The authenticated user.
 */
async function login(email: string, password: string) {
	const result = await execute(loginMutation, { email, password })
	const code = firstCode(result)
	if (code === 'UNAUTHENTICATED') {
		throw new InvalidCredentialsError('invalid credentials')
	}
	if (code === 'RATE_LIMITED') {
		throw new RateLimitedError('too many login attempts')
	}
	if (!result.data) {
		throw new Error(firstMessage(result, 'login failed'))
	}
	return result.data.login.me
}

/**
 * Ends the session through the logout mutation.
 */
async function logout(): Promise<void> {
	const result = await execute(logoutMutation)
	if (result.errors?.length) {
		throw new Error(firstMessage(result, 'logout failed'))
	}
}

/**
 * Probes the session through the me query.
 * @param signal - Aborts the in-flight request.
 * @returns True when the session is revoked.
 */
async function isSessionRevoked(signal?: AbortSignal): Promise<boolean> {
	const result = await execute(meQuery, undefined, signal)
	return firstCode(result) === 'UNAUTHENTICATED'
}

/**
 * Lists the accounts through the users query.
 * @param signal - Aborts the in-flight request.
 * @returns The accounts as the admin screens consume them.
 */
async function fetchUsers(signal?: AbortSignal): Promise<User[]> {
	const result = await execute(usersQuery, undefined, signal)
	if (firstCode(result) === 'UNAUTHENTICATED') {
		throw new UnauthorizedError('session expired')
	}
	if (!result.data) {
		throw new Error(firstMessage(result, 'listing users failed'))
	}
	return result.data.users.map(toAccount)
}

/**
 * Maps an invitation answer onto the shape the invite screen consumes.
 * @param report - The delivery report the graph answered.
 * @returns The invitation as the screens consume it.
 */
function toInvitation(report: { delivered: boolean; activationLink?: string | null }): Invitation {
	if (report.delivered) {
		return { delivered: true }
	}
	if (!report.activationLink) {
		throw new Error('the invitation carries no activation link')
	}
	return { delivered: false, activation_link: report.activationLink }
}

/** accountErrors maps each reason an account write is refused for onto the typed error it throws. */
const accountErrors = new Map<string, new (message: string) => Error>([
	['user_not_editable', UserNotEditableError],
	['role_not_grantable', RoleNotGrantableError],
	['role_unknown', RoleUnknownError],
	['self_role_refused', SelfRoleError],
	['self_disable_refused', SelfDisableError],
	['last_privileged_refused', LastPrivilegedError],
	['role_changed', RoleChangedError],
	['user_not_found', UserNotFoundError],
	['capability_missing', RoleRefusedError],
])

/**
 * Refuses an account write by the code and the reason the graph carried.
 * @param result - The parsed graph response.
 */
function refuseAccountWrite<TData>(result: GraphResult<TData>): void {
	const code = firstCode(result)
	if (code === 'UNAUTHENTICATED') {
		throw new UnauthorizedError('session expired')
	}
	const error = firstError(result)
	if (code === 'RATE_LIMITED') {
		throw rateLimitErrorOf(error?.extensions?.reason)
	}
	if (error) {
		refuseAccountReason(error)
	}
}

/**
 * Refuses an account write by the typed error its reason maps onto.
 * @param error - The first error the graph carried.
 */
function refuseAccountReason(error: GraphError): void {
	const refused = accountErrors.get(error.extensions?.reason ?? '')
	if (refused) {
		throw new refused(error.message)
	}
	refuseUnmappedReason(error)
}

/**
 * Refuses an account write whose reason maps onto no typed error, as a validation or a plain error naming it.
 * @param error - The first error the graph carried.
 */
function refuseUnmappedReason(error: GraphError): void {
	const { code, reason, meta } = error.extensions ?? {}
	if (code === 'VALIDATION' || code === 'CONFLICT') {
		throw new ValidationError(error.message, { code: reason, meta })
	}
	if (reason !== undefined) {
		throw writeErrorOf(reason)
	}
}

/**
 * Sends an invitation through the invite mutation.
 * @param input - The email, name, and optional role of the invited account.
 * @returns The delivery report, carrying the link when nothing mailed it.
 */
async function invite(input: NewInvite): Promise<Invitation> {
	const result = await executeWrite(inviteMutation, {
		email: input.email,
		name: input.name,
		role: input.role ?? null,
	})
	refuseAccountWrite(result)
	if (!result.data) {
		throw new Error(firstMessage(result, 'inviting failed'))
	}
	return toInvitation(result.data.invite)
}

/**
 * Sends a new invitation to a pending account through the resendInvite mutation.
 * @param email - The address of the invited account.
 * @param signal - Aborts the in-flight request.
 * @returns The delivery report, carrying the link when nothing mailed it.
 */
async function resendInvite(email: string, signal?: AbortSignal): Promise<Invitation> {
	const result = await executeWrite(resendInviteMutation, { email }, signal)
	refuseAccountWrite(result)
	if (!result.data) {
		throw new Error(firstMessage(result, 'resending the invitation failed'))
	}
	return toInvitation(result.data.resendInvite)
}

/**
 * Throws the typed error for a token operation the graph rejected, by its code, reason and meta.
 * @param error - The first error the graph carried, if any.
 */
function throwTokenError(error: GraphError | undefined): void {
	if (!error) {
		return
	}
	const { code, reason, meta } = error.extensions ?? {}
	if (code === 'RATE_LIMITED') {
		throw new RateLimitedError('too many attempts')
	}
	if (reason === 'token_invalid') {
		throw new InvalidTokenError('the link is no longer valid')
	}
	if (code === 'VALIDATION') {
		throw new ValidationError(error.message, { code: reason, meta })
	}
}

/**
 * Accepts an invitation through the acceptInvite mutation.
 * @param token - The activation link's secret.
 * @param password - The password the invited person chooses.
 * @returns The activated and signed-in user.
 */
async function acceptInvite(token: string, password: string) {
	const result = await execute(acceptInviteMutation, { token, password })
	throwTokenError(firstError(result))
	if (!result.data) {
		throw new Error(firstMessage(result, 'activation failed'))
	}
	return result.data.acceptInvite.me
}

/**
 * Asks for a reset link through the requestPasswordReset mutation.
 * @param email - The address asking for a reset.
 */
async function requestPasswordReset(email: string): Promise<void> {
	const result = await execute(requestPasswordResetMutation, { email })
	throwTokenError(firstError(result))
	if (!result.data) {
		throw new Error(firstMessage(result, 'requesting the reset failed'))
	}
}

/**
 * Replaces the password behind a reset link through the resetPassword mutation.
 * @param token - The reset link's secret.
 * @param password - The password the person chooses.
 */
async function resetPassword(token: string, password: string): Promise<void> {
	const result = await execute(resetPasswordMutation, { token, password })
	throwTokenError(firstError(result))
	if (!result.data) {
		throw new Error(firstMessage(result, 'resetting the password failed'))
	}
}

/**
 * Updates an account's disabled flag through the setUserDisabled mutation.
 * @param id - The identifier of the user to update.
 * @param disabled - Whether the account should be disabled.
 */
async function setUserDisabled(id: string, disabled: boolean): Promise<void> {
	const result = await executeWrite(setUserDisabledMutation, { id, disabled })
	refuseAccountWrite(result)
	if (result.errors?.length) {
		throw new Error(firstMessage(result, 'updating user failed'))
	}
}

/**
 * Sets the role an account holds through the setUserRole mutation.
 * @param id - The identifier of the account to update.
 * @param role - The role the account is to hold.
 * @param signal - Aborts the in-flight request.
 */
async function setUserRole(id: string, role: string, signal?: AbortSignal): Promise<void> {
	const result = await executeWrite(setUserRoleMutation, { id, role }, signal)
	refuseAccountWrite(result)
	if (result.errors?.length) {
		throw new Error(firstMessage(result, 'changing the role failed'))
	}
}

/**
 * graphAuthTransport carries every react-auth backend call over the graph.
 */
export const graphAuthTransport = {
	fetchSession,
	login,
	logout,
	isSessionRevoked,
	fetchUsers,
	setUserDisabled,
	setUserRole,
	invite,
	resendInvite,
	acceptInvite,
	requestPasswordReset,
	resetPassword,
}
