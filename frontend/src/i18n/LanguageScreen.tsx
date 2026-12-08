// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	Button,
	ErrorNotice,
	LoadingScreen,
	PageScreen,
	SelectControl,
	Text,
	__,
	displayLocale,
	useGraphMutation,
	useGraphQuery,
	useToaster,
	writeFailure,
} from '@alphone/frontend-sdk'
import { useState } from 'react'

import { setLocaleMutation, supportedLocalesQuery } from './localeOperations'

/**
 * Names a locale in its own language, so a reader finds their entry whatever language the screen speaks.
 * @param locale - The locale code, such as es-ES.
 * @returns The capitalised language name, such as Español (España).
 */
function languageName(locale: string): string {
	let name: string
	try {
		name = new Intl.DisplayNames([locale], { type: 'language', languageDisplay: 'standard' }).of(locale) ?? locale
	} catch {
		// A malformed or unsupported tag such as en_US makes Intl throw; show the code rather than crash the screen.
		return locale
	}
	return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1)
}

/**
 * Renders the screen where a reader picks the language the interface speaks.
 * @returns The language screen element.
 */
export function LanguageScreen() {
	const toaster = useToaster()
	const [asked] = useGraphQuery({ query: supportedLocalesQuery })
	const [written, runSetLocale] = useGraphMutation(setLocaleMutation)
	const [chosen, setChosen] = useState(displayLocale())
	const [saved, setSaved] = useState(false)
	if (asked.error !== undefined) {
		return (
			<PageScreen title={__('Language', 'alphone')} headingLevel={2}>
				<ErrorNotice>{__('The languages could not be read.', 'alphone')}</ErrorNotice>
			</PageScreen>
		)
	}
	if (asked.data === undefined) {
		return (
			<PageScreen title={__('Language', 'alphone')} headingLevel={2}>
				<LoadingScreen label={__('Reading the languages', 'alphone')} />
			</PageScreen>
		)
	}
	const offered = asked.data.supportedLocales.map((locale) => ({ label: languageName(locale), value: locale }))
	const choose = (picked: string) => {
		setSaved(false)
		setChosen(picked)
	}
	const submit = async () => {
		const answered = await runSetLocale({ locale: chosen })
		if (answered.data) {
			setSaved(true)
			return
		}
		setSaved(false)
		toaster.show(writeFailure(__('Could not save the language.', 'alphone'), answered.error))
	}
	return (
		<PageScreen title={__('Language', 'alphone')} headingLevel={2}>
			<form
				className="godmin-form"
				onSubmit={(event) => {
					event.preventDefault()
					void submit()
				}}
			>
				<SelectControl
					label={__('Language', 'alphone')}
					value={offered.find((option) => option.value === chosen)}
					items={offered}
					onValueChange={(item) => item?.value != null && choose(item.value)}
				/>
				<Button type="submit" loading={written.fetching}>
					{__('Save', 'alphone')}
				</Button>
				{saved && <Text role="status">{__('The language changes when the page next loads.', 'alphone')}</Text>}
			</form>
		</PageScreen>
	)
}
