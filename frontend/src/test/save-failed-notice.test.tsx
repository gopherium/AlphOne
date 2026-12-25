// SPDX-License-Identifier: AGPL-3.0-or-later

import { Button, RequiredField } from '@alphone/frontend-sdk'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useId, useRef, useState } from 'react'
import { expect, test } from 'vitest'

import { SaveFailedNotice } from '../SaveFailedNotice'
import { failureTitle } from './saveFailedNotice'

/** lockedContactMessage is the words the server sends with a failed save. */
const lockedContactMessage = 'The contact is locked.'

/** missingNameMessage is the words a blank Name shows under it. */
const missingNameMessage = 'A contact needs a name.'

/** NoticePageProps are the server's words about the failed save, the name the form loads and the send it records. */
interface NoticePageProps {
	failureMessage: string | undefined
	storedName: string
	onSend: (name: string) => void
}

/**
 * Renders the failed save notice above a form with a required Name and a Save button outside it, as in a page header.
 * @param props - The server's words about the failed save, the name the form loads and the send it records.
 * @returns The page.
 */
function NoticePage({ failureMessage, storedName, onSend }: NoticePageProps) {
	const formId = useId()
	const saveButtonRef = useRef<HTMLButtonElement>(null)
	const [name, setName] = useState(storedName)
	return (
		<>
			<Button ref={saveButtonRef} type="submit" form={formId}>
				Save changes
			</Button>
			<SaveFailedNotice failureMessage={failureMessage} saveButtonRef={saveButtonRef} />
			<form
				id={formId}
				onSubmit={(event) => {
					event.preventDefault()
					onSend(name)
				}}
			>
				<RequiredField
					label="Name"
					value={name}
					missingValueMessage={missingNameMessage}
					onChange={(event) => setName(event.target.value)}
				/>
			</form>
		</>
	)
}

/**
 * Returns the list that holds the notice.
 * @returns The list element.
 */
function noticeList(): Element | null {
	return screen.getByRole('status').closest('[data-wp-ui-notice-list]')
}

test('draws an empty list and no notice while no save failed', () => {
	render(<NoticePage failureMessage={undefined} storedName="Maria Perez" onSend={() => {}} />)

	expect(noticeList()).toHaveStyle({ display: 'contents' })
	expect(screen.getByRole('status')).toBeEmptyDOMElement()
	expect(screen.getByRole('alert')).toBeEmptyDOMElement()
	expect(screen.queryByText(failureTitle)).toBeNull()
	expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
})

test('shows the title and the server words of a failed save', () => {
	render(<NoticePage failureMessage={lockedContactMessage} storedName="Maria Perez" onSend={() => {}} />)

	expect(screen.getByText(failureTitle)).toBeVisible()
	expect(screen.getByText(lockedContactMessage)).toBeVisible()
	expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible()
	expect(noticeList()).not.toHaveStyle({ display: 'contents' })
})

test('shows the title alone when the server sent no words', () => {
	render(<NoticePage failureMessage="" storedName="Maria Perez" onSend={() => {}} />)

	const tryAgainButton = screen.getByRole('button', { name: 'Try again' })
	expect(screen.getByText(failureTitle).nextElementSibling).toBe(tryAgainButton.parentElement)
})

test('says the failed save once in the polite region', async () => {
	const { rerender } = render(<NoticePage failureMessage={undefined} storedName="Maria Perez" onSend={() => {}} />)

	rerender(<NoticePage failureMessage={lockedContactMessage} storedName="Maria Perez" onSend={() => {}} />)

	const politeRegion = screen.getByRole('status')
	const failureAnnouncement = `${failureTitle} ${lockedContactMessage}`
	await waitFor(() => expect(politeRegion).toHaveTextContent(failureAnnouncement))
	expect(within(politeRegion).getAllByText(failureAnnouncement)).toHaveLength(1)
	expect(screen.getByRole('alert')).toBeEmptyDOMElement()
})

test('sends the form of the Save button again when Try again is pressed', async () => {
	const sentNames: string[] = []
	render(
		<NoticePage
			failureMessage={lockedContactMessage}
			storedName="Maria Perez"
			onSend={(name) => sentNames.push(name)}
		/>,
	)

	await userEvent.click(screen.getByRole('button', { name: 'Try again' }))

	expect(sentNames).toEqual(['Maria Perez'])
})

test('moves the focus to the Save button when Try again is pressed and the form checks pass', async () => {
	render(<NoticePage failureMessage={lockedContactMessage} storedName="Maria Perez" onSend={() => {}} />)

	await userEvent.click(screen.getByRole('button', { name: 'Try again' }))

	expect(screen.getByRole('button', { name: 'Save changes' })).toHaveFocus()
})

test('leaves the focus in the field that failed its check when Try again is pressed', async () => {
	const sentNames: string[] = []
	render(<NoticePage failureMessage={lockedContactMessage} storedName="" onSend={(name) => sentNames.push(name)} />)

	await userEvent.click(screen.getByRole('button', { name: 'Try again' }))

	const nameField = screen.getByLabelText('Name (Required)')
	expect(nameField).toHaveFocus()
	await waitFor(() => expect(nameField).toHaveAccessibleDescription(missingNameMessage))
	expect(sentNames).toEqual([])
})

test('moves the focus to the Save button when the focus sat on the body after the press', () => {
	render(<NoticePage failureMessage={lockedContactMessage} storedName="Maria Perez" onSend={() => {}} />)
	expect(document.body).toHaveFocus()

	fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

	expect(screen.getByRole('button', { name: 'Save changes' })).toHaveFocus()
})
