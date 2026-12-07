// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	Button,
	PageScreen,
	ValidatedInputControl,
	__,
	rejectionMessage,
	useGraphMutation,
	useRejectedField,
	useToaster,
	writeFailure,
} from '@alphone/frontend-sdk'
import { useState } from 'react'

import { ContactBreadcrumbs } from './ContactBreadcrumbs'
import { createContactMutation } from './operations'

/** CreatedContact is the contact the creation form hands back. */
export interface CreatedContact {
	id: string
	name: string
}

/**
 * Renders the new-contact form.
 * @returns The creation screen.
 */
export function NewContactScreen({
	onCreated,
}: {
	onCreated: (contact: CreatedContact) => void
}) {
	const toaster = useToaster()
	const [name, setName] = useState('')
	const [{ fetching: isCreating }, runCreate] = useGraphMutation(createContactMutation)
	const rejectedName = useRejectedField(name)
	const { ref: nameFieldRef, validity: nameValidity } = rejectedName
	const createContact = async () => {
		const result = await runCreate({ name })
		if (result.data) {
			toaster.show(__('Contact added.', 'alphone'))
			onCreated(result.data.createContact)
		} else if (!rejectedName.reject(rejectionMessage(result.error), name)) {
			toaster.show(writeFailure(__('Could not create the contact.', 'alphone'), result.error))
		}
	}

	return (
		<PageScreen title={__('New contact', 'alphone')} headingLevel={2} breadcrumbs={<ContactBreadcrumbs />}>
			<form
				className="godmin-form"
				onSubmit={(event) => {
					event.preventDefault()
					void createContact()
				}}
			>
				<div className="godmin-form__row">
					<ValidatedInputControl
						ref={nameFieldRef}
						label={__('Name', 'alphone')}
						value={name}
						customValidity={nameValidity}
						onChange={(event) => setName(event.target.value)}
					/>
					<Button
						type="submit"
						disabled={name.trim() === '' || isCreating}
						loading={isCreating}
					>
						{__('Create contact', 'alphone')}
					</Button>
				</div>
			</form>
		</PageScreen>
	)
}
