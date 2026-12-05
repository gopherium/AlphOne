// SPDX-License-Identifier: AGPL-3.0-or-later

import { useRejectedField as useGodminRejectedField } from '@gopherium/godmin'
import { getAnnouncement as getGodminAnnouncement } from '@gopherium/godmin/testing'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { expect, test } from 'vitest'

import { Button, ValidatedInputControl, ValidationError, rejectionMessage, useRejectedField } from '../index'
import { getAnnouncement } from '../testing'

/** nameTakenMessage is the words the server rejects the sent name with. */
const nameTakenMessage = 'That name is already taken.'

/** nameTakenError is the failure a VALIDATION answer about the name maps onto. */
const nameTakenError = new ValidationError(nameTakenMessage)

/** Renders a form whose submit puts the server's words about the sent name under its field. */
function RejectedNameForm() {
	const [name, setName] = useState('')
	const rejectedName = useRejectedField(name)
	const { ref: nameFieldRef, validity: nameValidity } = rejectedName
	return (
		<form
			onSubmit={(event) => {
				event.preventDefault()
				rejectedName.reject(rejectionMessage(nameTakenError), name)
			}}
		>
			<ValidatedInputControl
				ref={nameFieldRef}
				label="Name"
				value={name}
				customValidity={nameValidity}
				onChange={(event) => setName(event.target.value)}
			/>
			<Button type="submit">Send</Button>
		</form>
	)
}

test('hands plugins the very field rejection hook godmin ships', () => {
	expect(useRejectedField).toBe(useGodminRejectedField)
})

test('hands plugin tests the announcement reader godmin ships', () => {
	expect(getAnnouncement).toBe(getGodminAnnouncement)
})

test('puts the words of a VALIDATION answer under its field, moves the focus there and says them aloud', async () => {
	render(<RejectedNameForm />)
	const field = screen.getByRole('textbox', { name: 'Name' })
	const sendButton = screen.getByRole('button', { name: 'Send' })
	act(() => field.focus())
	fireEvent.change(field, { target: { value: 'Maria Perez' } })

	act(() => sendButton.focus())
	fireEvent.click(sendButton)

	await screen.findByText(nameTakenMessage)
	expect(field).toHaveAccessibleDescription(nameTakenMessage)
	expect(field).toHaveFocus()
	await waitFor(() => expect(getAnnouncement('assertive')).toContain(nameTakenMessage))
})
