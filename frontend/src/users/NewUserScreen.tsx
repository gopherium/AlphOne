// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	Button,
	InputControl,
	PageBreadcrumb,
	PageBreadcrumbs,
	PageScreen,
	RequiredField,
	Text,
	ValidationError,
	__,
	rejectionMessage,
	useRejectedField,
	useSession,
	useToaster,
	writeFailure,
} from '@alphone/frontend-sdk'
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
import type { ReactNode, RefObject } from 'react'

import { accountErrorMessages } from './errorMessages'
import { roleLabels, startingRole } from './roles'

/**
 * Returns the words a rejected invitation reads as, the server's own only for a rejected value it named no code for.
 * @param error - The mutation error.
 * @returns The words, empty when the rejection has none worth showing.
 */
function inviteErrorMessage(error: unknown): string {
	const uncodedErrorMessage = error instanceof AccountValidationError && error.code === undefined ? error.message : ''
	return addUserErrorMessageOf(error, accountErrorMessages(), uncodedErrorMessage)
}

/**
 * Returns a failed invitation as the validation error the SDK reads, in the words the reader is told.
 * @param error - The mutation error.
 * @returns The validation error, or nothing when the failure has no words worth showing.
 */
function inviteFailure(error: unknown): ValidationError | undefined {
	const inviteFailureMessage = fieldError(error)?.message ?? inviteErrorMessage(error)
	return inviteFailureMessage === '' ? undefined : new ValidationError(inviteFailureMessage)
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
 * Renders the Add User page around the view it shows, with the buttons of its page header.
 * @param props - The buttons of the page header, none for a view that sends nothing, and the view.
 * @returns The page.
 */
function AddUserPage({ actions, children }: { actions?: ReactNode; children: ReactNode }) {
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
			actions={actions}
		>
			{children}
		</PageScreen>
	)
}

/**
 * Renders the Add User page with the invitation form, its Send invitation in the page header.
 * @param props - What runs when the mail went out, and what runs with the link when no mail server delivered it.
 * @returns The page.
 */
function InvitationFormPage({
	onDelivered,
	onUndelivered,
}: {
	onDelivered: () => void | Promise<void>
	onUndelivered: (activationLink: string) => void
}) {
	const queryClient = useQueryClient()
	const toaster = useToaster()
	const isUnmounted = useIsUnmounted()
	const formId = useId()
	const grantableRoles = useSession()?.grantable ?? []
	const [email, setEmail] = useState('')
	const [name, setName] = useState('')
	const [role, setRole] = useState(() => startingRole(grantableRoles))
	const rejectedFields = { email: useRejectedField(email), name: useRejectedField(name) }
	const inviteMutation = useMutation({
		mutationFn: (sentInvite: NewInvite) =>
			invite({ ...sentInvite, email: sentInvite.email.trim(), name: sentInvite.name.trim() }),
		onError: (error, sentInvite) => {
			const fieldName = rejectedFieldName(error)
			const inviteValidationError = inviteFailure(error)
			if (
				fieldName === undefined ||
				!rejectedFields[fieldName].reject(rejectionMessage(inviteValidationError), sentInvite[fieldName])
			) {
				toaster.show(writeFailure(__('Could not send the invitation.', 'alphone'), inviteValidationError))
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
		<AddUserPage
			actions={
				<Button type="submit" form={formId} size="compact" loading={inviteMutation.isPending}>
					{__('Send invitation', 'alphone')}
				</Button>
			}
		>
			<form
				id={formId}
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
			</form>
		</AddUserPage>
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
	const linkInputRef = useRef<HTMLInputElement>(null)
	const statusId = useId()
	useEffect(() => {
		linkInputRef.current?.focus()
	}, [])

	return (
		<div className="godmin-form">
			<Text id={statusId} role="status">
				{__('No mail server is configured. Deliver the activation link by hand.', 'alphone')}
			</Text>
			<InputControl
				ref={linkInputRef}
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
 * Renders the Add User page with the invitation form, reporting the handled invitation upward or
 * showing the activation link when no mail server delivered it.
 * @param onDone - Called once the invitation is handled.
 * @returns The new user screen.
 */
function NewUserScreen({ onDone }: { onDone: () => void | Promise<void> }) {
	const [activationLink, setActivationLink] = useState<string | null>(null)

	return activationLink === null ? (
		<InvitationFormPage onDelivered={onDone} onUndelivered={setActivationLink} />
	) : (
		<AddUserPage>
			<ActivationLink link={activationLink} onDone={onDone} />
		</AddUserPage>
	)
}

/**
 * Renders the new user form, returning to the user list on success.
 * @returns The new user screen element.
 */
export function NewUserRoute() {
	const navigate = useNavigate()
	return <NewUserScreen onDone={() => navigate({ to: '/users' })} />
}
