// SPDX-License-Identifier: AGPL-3.0-or-later

import { Card } from '@alphone/frontend-sdk'
import { HttpResponse, cardClasses, getAnnouncement, graphql, server } from '@alphone/frontend-sdk/testing'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test } from 'vitest'

import { gate } from './gate'
import { busyClasses, compactClasses, renderAt, renderWithRouterAt } from './render'
import { failureTitle } from './saveFailedNotice'

/** unservedLocaleMessage is the words the server rejects the picked language with. */
const unservedLocaleMessage = 'that locale is not served'

/** localeRejectionAnswer is the answer of a server that rejects the picked language. */
const localeRejectionAnswer = { errors: [{ message: unservedLocaleMessage, extensions: { code: 'VALIDATION' } }] }

beforeEach(() => {
	server.use(
		graphql.query('LanguageSettings', () =>
			HttpResponse.json({ data: { supportedLocales: ['en-US', 'es-ES'], locale: 'en-US' } })),
	)
})

test('offers every locale the server serves', async () => {
	renderAt('/language')

	await userEvent.click(await screen.findByRole('combobox', { name: 'Language' }))

	expect(await screen.findByRole('option', { name: 'en-US' })).toBeInTheDocument()
	expect(screen.getByRole('option', { name: 'es-ES' })).toBeInTheDocument()
})

test('sets Save last in the title box of the bar, compact, naming the form of the Language field', async () => {
	renderAt('/language')
	const languageField = await screen.findByRole('combobox', { name: 'Language' })

	const saveButton = screen.getByRole('button', { name: 'Save changes' })
	const titleBox = saveButton.closest('.godmin-bar__box') as HTMLElement
	expect(titleBox).not.toBeNull()
	expect(within(titleBox).getAllByRole('button').at(-1)).toBe(saveButton)
	expect([...saveButton.classList]).toEqual(expect.arrayContaining(compactClasses()))
	const languageForm = languageField.closest('form') as HTMLFormElement
	expect(languageForm).not.toBeNull()
	expect(saveButton).toHaveAttribute('type', 'submit')
	expect(saveButton).toHaveAttribute('form', languageForm.id)
})

test('draws the Language field inside a card', async () => {
	server.use(
		graphql.mutation('SetLocale', ({ variables }) => HttpResponse.json({ data: { setLocale: variables.locale } })),
	)
	renderAt('/language')
	const languageField = await screen.findByRole('combobox', { name: 'Language' })

	await userEvent.click(languageField)
	await userEvent.click(await screen.findByRole('option', { name: 'es-ES' }))
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
	const nextLoadLine = await screen.findByText('The language changes when the page next loads.')

	const card = document.getElementsByClassName(cardClasses(Card.Root).join(' ')).item(0) as HTMLElement
	expect(card).not.toBeNull()
	const cardContent = card.getElementsByClassName(cardClasses(Card.Content).join(' ')).item(0) as HTMLElement
	expect(cardContent).not.toBeNull()
	expect(cardContent).toContainElement(languageField.closest('form'))
	expect(cardContent).toContainElement(nextLoadLine)
	expect(languageField.compareDocumentPosition(nextLoadLine) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
	expect(within(card).queryByRole('heading')).not.toBeInTheDocument()
	expect(card).not.toContainElement(screen.getByRole('button', { name: 'Save changes' }))
})

test('reads Save changes on the Save of the Language page', async () => {
	renderAt('/language')
	const languageForm = (await screen.findByRole('combobox', { name: 'Language' })).closest('form') as HTMLFormElement

	expect(screen.getByRole('button', { name: 'Save changes' })).toHaveAttribute('form', languageForm.id)
})

test('says Saving changes to a screen reader while the language saves', async () => {
	server.use(graphql.mutation('SetLocale', () => new Promise(() => {})))
	renderAt('/language')

	await userEvent.click(await screen.findByRole('combobox', { name: 'Language' }))
	await userEvent.click(await screen.findByRole('option', { name: 'es-ES' }))
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

	await waitFor(() => expect(getAnnouncement()).toContain('Saving changes'))
})

test('stores the chosen locale and confirms the change', async () => {
	let receivedLocale = ''
	server.use(
		graphql.mutation('SetLocale', ({ variables }) => {
			receivedLocale = variables.locale as string
			return HttpResponse.json({ data: { setLocale: variables.locale } })
		}),
	)
	renderAt('/language')

	await userEvent.click(await screen.findByRole('combobox', { name: 'Language' }))
	await userEvent.click(await screen.findByRole('option', { name: 'es-ES' }))
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

	expect(await screen.findByText('The language changes when the page next loads.')).toHaveAttribute('role', 'status')
	expect(receivedLocale).toBe('es-ES')
})

test('shows the save button busy while the choice is on its way', async () => {
	const busyClassNames = busyClasses()
	expect(busyClassNames.length).toBeGreaterThan(0)
	server.use(graphql.mutation('SetLocale', () => new Promise(() => {})))
	renderAt('/language')

	await userEvent.click(await screen.findByRole('combobox', { name: 'Language' }))
	await userEvent.click(await screen.findByRole('option', { name: 'es-ES' }))
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

	const saveButton = screen.getByRole('button', { name: 'Save changes' })
	await waitFor(() => expect([...saveButton.classList]).toEqual(expect.arrayContaining(busyClassNames)))
	expect(saveButton).toHaveAttribute('aria-disabled', 'true')
})

test('keeps Save changes off while the language is the saved one', async () => {
	renderAt('/language')
	const languageField = await screen.findByRole('combobox', { name: 'Language' })

	expect(languageField).toHaveTextContent('en-US')
	expect(screen.getByRole('button', { name: 'Save changes' })).toHaveAttribute('aria-disabled', 'true')
	await userEvent.click(languageField)
	await userEvent.click(await screen.findByRole('option', { name: 'en-US' }))

	expect(screen.getByRole('button', { name: 'Save changes' })).toHaveAttribute('aria-disabled', 'true')
})

test('turns Save changes on once another language is picked and off again once it is saved', async () => {
	server.use(
		graphql.mutation('SetLocale', ({ variables }) => HttpResponse.json({ data: { setLocale: variables.locale } })),
	)
	renderAt('/language')

	await userEvent.click(await screen.findByRole('combobox', { name: 'Language' }))
	await userEvent.click(await screen.findByRole('option', { name: 'es-ES' }))
	const saveButton = screen.getByRole('button', { name: 'Save changes' })
	expect(saveButton).not.toHaveAttribute('aria-disabled', 'true')
	await userEvent.click(saveButton)

	await screen.findByText('The language changes when the page next loads.')
	expect(saveButton).toHaveAttribute('aria-disabled', 'true')
})

test('sends no save when the form is sent with the language unchanged', async () => {
	const receivedLocales: string[] = []
	server.use(
		graphql.mutation('SetLocale', ({ variables }) => {
			receivedLocales.push(variables.locale as string)
			return HttpResponse.json({ data: { setLocale: variables.locale } })
		}),
	)
	renderAt('/language')
	const languageField = await screen.findByRole('combobox', { name: 'Language' })

	fireEvent.submit(languageField.closest('form') as HTMLFormElement)
	await userEvent.click(languageField)
	await userEvent.click(await screen.findByRole('option', { name: 'es-ES' }))
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

	await screen.findByText('The language changes when the page next loads.')
	expect(receivedLocales).toEqual(['es-ES'])
})

test('sends one save when the form is sent again while the save runs', async () => {
	const receivedLocales: string[] = []
	const saveAnswerGate = gate()
	server.use(
		graphql.mutation('SetLocale', async ({ variables }) => {
			receivedLocales.push(variables.locale as string)
			await saveAnswerGate.held
			return HttpResponse.json({ data: { setLocale: variables.locale } })
		}),
	)
	renderAt('/language')
	const languageField = await screen.findByRole('combobox', { name: 'Language' })

	await userEvent.click(languageField)
	await userEvent.click(await screen.findByRole('option', { name: 'es-ES' }))
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
	await waitFor(() => expect(receivedLocales).toEqual(['es-ES']))
	fireEvent.submit(languageField.closest('form') as HTMLFormElement)
	saveAnswerGate.release()

	await screen.findByText('The language changes when the page next loads.')
	expect(receivedLocales).toEqual(['es-ES'])
})

test('keeps a language picked while the save runs as an unsaved change once the save lands', async () => {
	const saveAnswerGate = gate()
	server.use(
		graphql.mutation('SetLocale', async ({ variables }) => {
			await saveAnswerGate.held
			return HttpResponse.json({ data: { setLocale: variables.locale } })
		}),
	)
	renderAt('/language')
	const languageField = await screen.findByRole('combobox', { name: 'Language' })

	await userEvent.click(languageField)
	await userEvent.click(await screen.findByRole('option', { name: 'es-ES' }))
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
	await userEvent.click(languageField)
	await userEvent.click(await screen.findByRole('option', { name: 'en-US' }))
	saveAnswerGate.release()

	await waitFor(() =>
		expect(screen.getByRole('button', { name: 'Save changes' })).not.toHaveAttribute('aria-disabled', 'true'),
	)
	expect(languageField).toHaveTextContent('en-US')
	expect(screen.queryByText('The language changes when the page next loads.')).not.toBeInTheDocument()
})

test(
	'shows a notice with Try again above the form when the language save fails, in the words of the server',
	async () => {
		server.use(graphql.mutation('SetLocale', () => HttpResponse.json(localeRejectionAnswer)))
		renderAt('/language')
		const languageField = await screen.findByRole('combobox', { name: 'Language' })

		await userEvent.click(languageField)
		await userEvent.click(await screen.findByRole('option', { name: 'es-ES' }))
		await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

		const noticeTitle = await screen.findByText(failureTitle)
		expect(screen.getByText(unservedLocaleMessage)).toBeVisible()
		const tryAgainButton = screen.getByRole('button', { name: 'Try again' })
		const card = document.getElementsByClassName(cardClasses(Card.Root).join(' ')).item(0) as HTMLElement
		expect(card).not.toContainElement(noticeTitle)
		expect(card).not.toContainElement(tryAgainButton)
		expect(noticeTitle.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
		const failureAnnouncement = `${failureTitle} ${unservedLocaleMessage}`
		await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(failureAnnouncement))
		expect(languageField).toHaveTextContent('es-ES')
		await waitFor(() =>
			expect(screen.getByRole('button', { name: 'Save changes' })).not.toHaveAttribute('aria-disabled', 'true'),
		)
	},
)

test('shows no toast when the language save fails', async () => {
	server.use(graphql.mutation('SetLocale', () => HttpResponse.json(localeRejectionAnswer)))
	renderAt('/language')

	await userEvent.click(await screen.findByRole('combobox', { name: 'Language' }))
	await userEvent.click(await screen.findByRole('option', { name: 'es-ES' }))
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

	await screen.findByText(failureTitle)
	expect(document.querySelector('.godmin-toast')).toBeNull()
	expect(screen.queryByText(/Could not save the language/)).not.toBeInTheDocument()
})

test('sends the save again when Try again is pressed', async () => {
	const receivedLocales: string[] = []
	server.use(
		graphql.mutation('SetLocale', ({ variables }) => {
			receivedLocales.push(variables.locale as string)
			return HttpResponse.json(
				receivedLocales.length === 1 ? localeRejectionAnswer : { data: { setLocale: variables.locale } },
			)
		}),
	)
	renderAt('/language')

	await userEvent.click(await screen.findByRole('combobox', { name: 'Language' }))
	await userEvent.click(await screen.findByRole('option', { name: 'es-ES' }))
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
	await userEvent.click(await screen.findByRole('button', { name: 'Try again' }))

	await screen.findByText('The language changes when the page next loads.')
	expect(receivedLocales).toEqual(['es-ES', 'es-ES'])
	expect(screen.getByRole('button', { name: 'Save changes' })).toHaveFocus()
	expect(screen.queryByText(failureTitle)).not.toBeInTheDocument()
})

test('takes the failure notice away when the next save starts', async () => {
	const receivedLocales: string[] = []
	const saveAnswerGate = gate()
	server.use(
		graphql.mutation('SetLocale', async ({ variables }) => {
			receivedLocales.push(variables.locale as string)
			if (receivedLocales.length === 1) {
				return HttpResponse.json(localeRejectionAnswer)
			}
			await saveAnswerGate.held
			return HttpResponse.json({ data: { setLocale: variables.locale } })
		}),
	)
	renderAt('/language')

	await userEvent.click(await screen.findByRole('combobox', { name: 'Language' }))
	await userEvent.click(await screen.findByRole('option', { name: 'es-ES' }))
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
	await screen.findByText(failureTitle)
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

	await waitFor(() => expect(receivedLocales).toEqual(['es-ES', 'es-ES']))
	expect(screen.queryByText(failureTitle)).not.toBeInTheDocument()
	saveAnswerGate.release()
	await screen.findByText('The language changes when the page next loads.')
})

test('takes the failure notice away once the saved language is picked again', async () => {
	server.use(
		graphql.query('LanguageSettings', () =>
			HttpResponse.json({ data: { supportedLocales: ['en-US', 'es-ES', 'fr-FR'], locale: 'en-US' } })),
		graphql.mutation('SetLocale', () => HttpResponse.json(localeRejectionAnswer)),
	)
	renderAt('/language')
	const languageField = await screen.findByRole('combobox', { name: 'Language' })

	await userEvent.click(languageField)
	await userEvent.click(await screen.findByRole('option', { name: 'es-ES' }))
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
	await screen.findByText(failureTitle)
	await userEvent.click(languageField)
	await userEvent.click(await screen.findByRole('option', { name: 'fr-FR' }))
	expect(screen.getByText(failureTitle)).toBeInTheDocument()
	await userEvent.click(languageField)
	await userEvent.click(await screen.findByRole('option', { name: 'en-US' }))

	expect(screen.queryByText(failureTitle)).not.toBeInTheDocument()
	expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
})

test('shows no failure notice when the saved language is picked again while the failed save runs', async () => {
	const busyClassNames = busyClasses()
	const saveAnswerGate = gate()
	server.use(
		graphql.mutation('SetLocale', async () => {
			await saveAnswerGate.held
			return HttpResponse.json(localeRejectionAnswer)
		}),
	)
	renderAt('/language')
	const languageField = await screen.findByRole('combobox', { name: 'Language' })

	await userEvent.click(languageField)
	await userEvent.click(await screen.findByRole('option', { name: 'es-ES' }))
	const saveButton = screen.getByRole('button', { name: 'Save changes' })
	await userEvent.click(saveButton)
	await userEvent.click(languageField)
	await userEvent.click(await screen.findByRole('option', { name: 'en-US' }))
	saveAnswerGate.release()
	await waitFor(() => expect([...saveButton.classList]).not.toEqual(expect.arrayContaining(busyClassNames)))
	await userEvent.click(languageField)
	await userEvent.click(await screen.findByRole('option', { name: 'es-ES' }))

	expect(saveButton).not.toHaveAttribute('aria-disabled', 'true')
	expect(screen.queryByText(failureTitle)).not.toBeInTheDocument()
	expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
})

test('reports an unreadable language list inside the page shell', async () => {
	server.use(
		graphql.query('LanguageSettings', () =>
			HttpResponse.json({ errors: [{ message: 'boom' }] })),
	)
	renderAt('/language')

	expect(await screen.findByText('The languages could not be read.')).toBeInTheDocument()
	expect(screen.getByRole('heading', { level: 1, name: 'Language' })).toBeInTheDocument()
})

test('shows the title alone in the failure notice when the save answered nothing at all', async () => {
	server.use(graphql.mutation('SetLocale', () => HttpResponse.json({ data: null })))
	renderAt('/language')

	await userEvent.click(await screen.findByRole('combobox', { name: 'Language' }))
	await userEvent.click(await screen.findByRole('option', { name: 'es-ES' }))
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

	const noticeTitle = await screen.findByText(failureTitle, { ignore: '[role="status"] *, [role="alert"] *' })
	expect(noticeTitle.nextElementSibling).toBe(screen.getByRole('button', { name: 'Try again' }).parentElement)
})

test('takes the line about the next load away once another language is picked', async () => {
	server.use(
		graphql.mutation('SetLocale', ({ variables }) => HttpResponse.json({ data: { setLocale: variables.locale } })),
	)
	renderAt('/language')
	const languageField = await screen.findByRole('combobox', { name: 'Language' })

	await userEvent.click(languageField)
	await userEvent.click(await screen.findByRole('option', { name: 'es-ES' }))
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
	await screen.findByText('The language changes when the page next loads.')
	await userEvent.click(languageField)
	await userEvent.click(await screen.findByRole('option', { name: 'en-US' }))

	expect(screen.queryByText('The language changes when the page next loads.')).not.toBeInTheDocument()
})

test('keeps a saved language as the stored one once the page is left and opened again', async () => {
	let storedLocale = 'en-US'
	server.use(
		graphql.query('LanguageSettings', () =>
			HttpResponse.json({ data: { supportedLocales: ['en-US', 'es-ES'], locale: storedLocale } })),
		graphql.mutation('SetLocale', ({ variables }) => {
			storedLocale = String(variables.locale)
			return HttpResponse.json({ data: { setLocale: storedLocale } })
		}),
	)
	const { router } = renderWithRouterAt('/language')
	await userEvent.click(await screen.findByRole('combobox', { name: 'Language' }))
	await userEvent.click(await screen.findByRole('option', { name: 'es-ES' }))
	await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
	await screen.findByText('The language changes when the page next loads.')

	await router.navigate({ to: '/tasks' })
	await router.navigate({ to: '/language' })

	const languageField = await screen.findByRole('combobox', { name: 'Language' })
	expect(languageField).toHaveTextContent('es-ES')
	expect(screen.getByText('The language changes when the page next loads.')).toBeInTheDocument()
	await userEvent.click(languageField)
	await userEvent.click(await screen.findByRole('option', { name: 'en-US' }))
	expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled()
})
