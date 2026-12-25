// SPDX-License-Identifier: AGPL-3.0-or-later

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { expect, test } from 'vitest'

import { Button, RequiredField, useRejectedField } from '../index'

/** missingNameMessage is the words a Name of nothing but spaces shows under it. */
const missingNameMessage = 'Please provide a name.'

/** nameTakenMessage is the words the server rejects the name with. */
const nameTakenMessage = 'That name is already taken.'

/** Renders a form with a required Name and a check the server rejects its name with, recording each name it sends. */
function NameForm({ hasRejectedField, onSend }: { hasRejectedField: boolean; onSend: (name: string) => void }) {
	const [name, setName] = useState('')
	const rejectedName = useRejectedField(name)
	return (
		<form
			onSubmit={(event) => {
				event.preventDefault()
				onSend(name)
			}}
		>
			<RequiredField
				label="Name"
				value={name}
				rejectedField={hasRejectedField ? rejectedName : undefined}
				missingValueMessage={missingNameMessage}
				onChange={(event) => setName(event.target.value)}
			/>
			<Button type="submit">Send</Button>
			<Button type="button" onClick={() => rejectedName.reject(nameTakenMessage, name)}>
				Check name
			</Button>
		</form>
	)
}

test('marks the field as required in its label', () => {
	render(<NameForm hasRejectedField onSend={() => {}} />)

	expect(screen.getByLabelText('Name (Required)')).toBeRequired()
})

test('shows the missing value words under the field once its form is sent', async () => {
	const sentNames: string[] = []
	render(<NameForm hasRejectedField onSend={(name) => sentNames.push(name)} />)
	const nameField = screen.getByLabelText('Name (Required)')
	expect(nameField).toHaveAccessibleDescription('')

	fireEvent.click(screen.getByRole('button', { name: 'Send' }))

	await waitFor(() => expect(nameField).toHaveAccessibleDescription(missingNameMessage))
	expect(nameField).toHaveFocus()
	expect(sentNames).toEqual([])
})

test('shows no words under an empty field the reader leaves', () => {
	render(<NameForm hasRejectedField onSend={() => {}} />)
	const nameField = screen.getByLabelText('Name (Required)')

	fireEvent.focus(nameField)
	fireEvent.blur(nameField)

	expect(nameField).toHaveAccessibleDescription('')
})

test('shows the missing value words once the reader leaves only spaces in the field', async () => {
	render(<NameForm hasRejectedField onSend={() => {}} />)
	const nameField = screen.getByLabelText('Name (Required)')
	fireEvent.change(nameField, { target: { value: '   ' } })
	expect(nameField).toHaveAccessibleDescription('')

	fireEvent.blur(nameField)

	await waitFor(() => expect(nameField).toHaveAccessibleDescription(missingNameMessage))
})

test('shows the missing value words once the reader empties a field they had left with a value', async () => {
	render(<NameForm hasRejectedField onSend={() => {}} />)
	const nameField = screen.getByLabelText('Name (Required)')
	fireEvent.change(nameField, { target: { value: 'Maria Perez' } })
	fireEvent.blur(nameField)
	expect(nameField).toHaveAccessibleDescription('')

	fireEvent.change(nameField, { target: { value: '' } })

	await waitFor(() => expect(nameField).toHaveAccessibleDescription(missingNameMessage))
})

test('takes a value of spaces only for a missing one', async () => {
	const sentNames: string[] = []
	render(<NameForm hasRejectedField onSend={(name) => sentNames.push(name)} />)
	const nameField = screen.getByLabelText('Name (Required)')
	fireEvent.change(nameField, { target: { value: '   ' } })

	fireEvent.click(screen.getByRole('button', { name: 'Send' }))

	await waitFor(() => expect(nameField).toHaveAccessibleDescription(missingNameMessage))
	expect(sentNames).toEqual([])
})

test('shows the words the server rejected the value with in place of the missing value words', async () => {
	render(<NameForm hasRejectedField onSend={() => {}} />)
	const nameField = screen.getByLabelText('Name (Required)')
	fireEvent.click(screen.getByRole('button', { name: 'Send' }))
	await waitFor(() => expect(nameField).toHaveAccessibleDescription(missingNameMessage))

	fireEvent.click(screen.getByRole('button', { name: 'Check name' }))

	await waitFor(() => expect(nameField).toHaveAccessibleDescription(nameTakenMessage))
})

test('draws a required field that has no rejected field', async () => {
	const sentNames: string[] = []
	render(<NameForm hasRejectedField={false} onSend={(name) => sentNames.push(name)} />)
	const nameField = screen.getByLabelText('Name (Required)')
	expect(nameField).toBeRequired()
	fireEvent.click(screen.getByRole('button', { name: 'Send' }))
	await waitFor(() => expect(nameField).toHaveAccessibleDescription(missingNameMessage))

	fireEvent.change(nameField, { target: { value: 'Maria Perez' } })
	fireEvent.click(screen.getByRole('button', { name: 'Send' }))

	expect(sentNames).toEqual(['Maria Perez'])
})
