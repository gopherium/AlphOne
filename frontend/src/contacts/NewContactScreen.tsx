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
import { useId, useState } from 'react'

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
	const formId = useId()
	const [name, setName] = useState('')
	const [{ fetching: isCreating }, runCreate] = useGraphMutation(createContactMutation)
	const rejectedName = useRejectedField(name)
	const { ref: nameFieldRef, validity: nameValidity } = rejectedName
	const createContact = async () => {
		const createResult = await runCreate({ name })
		if (createResult.data) {
			toaster.show(__('Contact added.', 'alphone'))
			onCreated(createResult.data.createContact)
		} else if (!rejectedName.reject(rejectionMessage(createResult.error), name)) {
			toaster.show(writeFailure(__('Could not create the contact.', 'alphone'), createResult.error))
		}
	}

	return (
		<PageScreen
			title={__('New contact', 'alphone')}
			headingLevel={2}
			breadcrumbs={<ContactBreadcrumbs />}
			actions={
				<Button
					type="submit"
					form={formId}
					size="compact"
					disabled={name.trim() === '' || isCreating}
					loading={isCreating}
				>
					{__('Create contact', 'alphone')}
				</Button>
			}
		>
			<form
				id={formId}
				className="godmin-form"
				onSubmit={(event) => {
					event.preventDefault()
					void createContact()
				}}
			>
				<ValidatedInputControl
					ref={nameFieldRef}
					label={__('Name', 'alphone')}
					value={name}
					customValidity={nameValidity}
					onChange={(event) => setName(event.target.value)}
				/>
			</form>
		</PageScreen>
	)
}
