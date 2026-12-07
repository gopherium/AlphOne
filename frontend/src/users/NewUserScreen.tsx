// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	Button,
	InputControl,
	PageBreadcrumb,
	PageBreadcrumbs,
	PageScreen,
	Text,
	ValidatedInputControl,
	ValidationError,
	__,
	rejectionMessage,
	useRejectedField,
	useSession,
	useToaster,
	writeFailure,
} from '@alphone/frontend-sdk'
import type { RejectedField } from '@alphone/frontend-sdk'
import {
	ValidationError as AccountValidationError,
	fieldError,
	invite,
	usersQueryKey,
} from '@gopherium/react-auth/admin'
import type { Invitation, NewInvite } from '@gopherium/react-auth/admin'
import { RoleSelect, addUserErrorMessageOf } from '@gopherium/react-auth/wpds/users'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useEffect, useId, useRef, useState } from 'react'
import type { ComponentProps, RefObject } from 'react'

import { accountErrorMessages } from './errorMessages'
import { roleLabels, startingRole } from './roles'

/** FieldProps are the props of the WPDS field a required field draws. */
type FieldProps = ComponentProps<typeof ValidatedInputControl>

/** RequiredFieldProps are what a field the form needs filled takes beside the props of the WPDS field. */
type RequiredFieldProps = Omit<FieldProps, 'value' | 'required' | 'customValidity' | 'ref'> & {
	/** value is what the field holds. */
	value: string
	/** rejectedField is the server's rejection of the field's value, if any, and the ref that ties it to the field. */
	rejectedField: RejectedField
	/** missingValueMessage is the words the field shows under it while it holds nothing but spaces. */
	missingValueMessage: string
}

/**
 * Renders a field the form needs filled, its words under it once the reader leaves it or sends the form.
 * @param props - The value, the server's rejection of it, the words for a missing value and the field's own props.
 * @returns The field.
 */
function RequiredField({ rejectedField: { ref, validity }, missingValueMessage, ...fieldProps }: RequiredFieldProps) {
	const missingValueValidity =
		fieldProps.value.trim() === '' ? { type: 'invalid' as const, message: missingValueMessage } : undefined
	return <ValidatedInputControl {...fieldProps} ref={ref} required customValidity={validity ?? missingValueValidity} />
}

/**
 * Returns the words a refused invitation reads as, the server's own only for a refused value it named no code for.
 * @param error - The mutation error.
 * @returns The words, empty when the refusal has none worth showing.
 */
function refusalWords(error: unknown): string {
	const unnamed = error instanceof AccountValidationError && error.code === undefined ? error.message : ''
	return addUserErrorMessageOf(error, accountErrorMessages(), unnamed)
}

/**
 * Returns a failed invitation as the validation error the SDK reads, in the words the reader is told.
 * @param error - The mutation error.
 * @returns The validation error, or nothing when the failure has no words worth showing.
 */
function inviteFailure(error: unknown): ValidationError | undefined {
	const words = fieldError(error)?.message ?? refusalWords(error)
	return words === '' ? undefined : new ValidationError(words)
}

/**
 * Returns the name of the form field a failed invitation is about.
 * @param error - The mutation error.
 * @returns The field name, or nothing when the failure is about no field the form holds.
 */
function rejectedFieldName(error: unknown): 'email' | 'name' | undefined {
	const errorFieldName = fieldError(error)?.field
	return errorFieldName === 'email' || errorFieldName === 'name' ? errorFieldName : undefined
}

/**
 * Returns the toast of an invitation answered after the form unmounted.
 * @param invitation - The invitation the server answered.
 * @returns The toast, where to get an activation link when no mail server delivered it.
 */
function invitationToastAfterUnmount(invitation: Invitation): string {
	return invitation.delivered
		? __('Invitation sent.', 'alphone')
		: __('No mail server is configured. Use Resend invitation in Users to get an activation link.', 'alphone')
}

/**
 * Returns whether the component calling it has unmounted.
 * @returns The ref, true once the component unmounts.
 */
function useIsUnmounted(): RefObject<boolean> {
	const isUnmounted = useRef(false)
	useEffect(() => {
		isUnmounted.current = false
		return () => {
			isUnmounted.current = true
		}
	}, [])
	return isUnmounted
}

/**
 * Renders the invitation form.
 * @param props - What runs when the mail went out, and what runs with the link when no mail server delivered it.
 * @returns The form.
 */
function InvitationForm({
	onDelivered,
	onUndelivered,
}: {
	onDelivered: () => void | Promise<void>
	onUndelivered: (activationLink: string) => void
}) {
	const queryClient = useQueryClient()
	const toaster = useToaster()
	const isUnmounted = useIsUnmounted()
	const grantableRoles = useSession()?.grantable ?? []
	const [email, setEmail] = useState('')
	const [name, setName] = useState('')
	const [role, setRole] = useState(() => startingRole(grantableRoles))
	const rejectedFields = { email: useRejectedField(email), name: useRejectedField(name) }
	const inviteMutation = useMutation({
		mutationFn: (input: NewInvite) => invite({ ...input, email: input.email.trim(), name: input.name.trim() }),
		onError: (error, sentInvite) => {
			const fieldName = rejectedFieldName(error)
			const failure = inviteFailure(error)
			if (fieldName === undefined || !rejectedFields[fieldName].reject(rejectionMessage(failure), sentInvite[fieldName])) {
				toaster.show(writeFailure(__('Could not send the invitation.', 'alphone'), failure))
			}
		},
		onSuccess: async (invitation) => {
			await queryClient.invalidateQueries({ queryKey: usersQueryKey })
			if (isUnmounted.current) {
				toaster.show(invitationToastAfterUnmount(invitation))
				return
			}
			if (invitation.delivered) {
				await onDelivered()
				toaster.show(__('Invitation sent.', 'alphone'))
				return
			}
			onUndelivered(invitation.activation_link)
		},
	})

	return (
		<form
			className="godmin-form"
			onSubmit={(event) => {
				event.preventDefault()
				inviteMutation.mutate({ email, name, role })
			}}
		>
			<RequiredField
				label={__('Email', 'alphone')}
				type="email"
				autoComplete="off"
				value={email}
				rejectedField={rejectedFields.email}
				missingValueMessage={__('Please enter an email address.', 'alphone')}
				onChange={(event) => setEmail(event.target.value)}
			/>
			<RequiredField
				label={__('Name', 'alphone')}
				autoComplete="off"
				value={name}
				rejectedField={rejectedFields.name}
				missingValueMessage={__('Please provide a name.', 'alphone')}
				onChange={(event) => setName(event.target.value)}
			/>
			<RoleSelect grantable={grantableRoles} value={role} onChange={setRole} roleLabels={roleLabels()} />
			<Button type="submit" loading={inviteMutation.isPending}>
				{__('Send invitation', 'alphone')}
			</Button>
		</form>
	)
}

/**
 * Renders the activation link to deliver by hand in place of the form, the focus on its field.
 * @param props - The link, and what runs once the reader is done with it.
 * @returns The link and the way back to the list.
 */
function ActivationLink({
	link,
	onDone,
}: {
	link: string
	onDone: () => void | Promise<void>
}) {
	const linkInput = useRef<HTMLInputElement>(null)
	const statusId = useId()
	useEffect(() => {
		linkInput.current?.focus()
	}, [])

	return (
		<div className="godmin-form">
			<Text id={statusId} role="status">
				{__('No mail server is configured. Deliver the activation link by hand.', 'alphone')}
			</Text>
			<InputControl
				ref={linkInput}
				label={__('Activation link', 'alphone')}
				aria-describedby={statusId}
				readOnly
				value={link}
			/>
			<Button onClick={() => onDone()}>{__('Done', 'alphone')}</Button>
		</div>
	)
}

/**
 * Renders the invitation form, reporting the handled invitation upward or
 * showing the activation link when no mail server delivered it.
 * @param onCreated - Called once the invitation is handled.
 * @returns The new user screen.
 */
function NewUserScreen({ onCreated }: { onCreated: () => void | Promise<void> }) {
	const [activationLink, setActivationLink] = useState<string | null>(null)

	return (
		<PageScreen
			title={__('Add User', 'alphone')}
			subtitle={__('Create a brand new user and add them to this workspace.', 'alphone')}
			breadcrumbs={
				<PageBreadcrumbs label={__('Breadcrumbs', 'alphone')}>
					<PageBreadcrumb render={<Link to="/users" activeOptions={{ exact: true }} />}>
						{__('Users', 'alphone')}
					</PageBreadcrumb>
				</PageBreadcrumbs>
			}
			headingLevel={2}
		>
			{activationLink === null ? (
				<InvitationForm onDelivered={onCreated} onUndelivered={setActivationLink} />
			) : (
				<ActivationLink link={activationLink} onDone={onCreated} />
			)}
		</PageScreen>
	)
}

/**
 * Renders the new user form, returning to the user list on success.
 * @returns The new user screen element.
 */
export function NewUserRoute() {
	const navigate = useNavigate()
	return <NewUserScreen onCreated={() => navigate({ to: '/users' })} />
}
