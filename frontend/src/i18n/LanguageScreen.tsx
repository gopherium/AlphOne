// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	Button,
	ErrorNotice,
	LoadingScreen,
	PageScreen,
	SelectControl,
	Stack,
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
 * Renders the screen where a reader picks the language the interface speaks.
 * @returns The language screen element.
 */
export function LanguageScreen() {
	const toaster = useToaster()
	const [localesResult] = useGraphQuery({ query: supportedLocalesQuery })
	const [{ fetching: isSaving }, runSetLocale] = useGraphMutation(setLocaleMutation)
	const [chosenLocale, setChosenLocale] = useState(displayLocale())
	const [isLocaleSaved, setIsLocaleSaved] = useState(false)
	if (localesResult.error !== undefined) {
		return (
			<PageScreen title={__('Language', 'alphone')} headingLevel={2}>
				<ErrorNotice>{__('The languages could not be read.', 'alphone')}</ErrorNotice>
			</PageScreen>
		)
	}
	if (localesResult.data === undefined) {
		return (
			<PageScreen title={__('Language', 'alphone')} headingLevel={2}>
				<LoadingScreen label={__('Reading the languages', 'alphone')} />
			</PageScreen>
		)
	}
	const localeOptions = localesResult.data.supportedLocales.map((locale) => ({ label: locale, value: locale }))
	const chooseLocale = (locale: string) => {
		setIsLocaleSaved(false)
		setChosenLocale(locale)
	}
	const saveLocale = async () => {
		const saveResult = await runSetLocale({ locale: chosenLocale })
		if (saveResult.data) {
			setIsLocaleSaved(true)
			return
		}
		setIsLocaleSaved(false)
		toaster.show(writeFailure(__('Could not save the language.', 'alphone'), saveResult.error))
	}
	return (
		<PageScreen title={__('Language', 'alphone')} headingLevel={2}>
			<Stack direction="column" gap="sm">
				<SelectControl
					label={__('Language', 'alphone')}
					value={localeOptions.find((option) => option.value === chosenLocale)}
					items={localeOptions}
					onValueChange={(item) => item?.value != null && chooseLocale(item.value)}
				/>
				<Button loading={isSaving} onClick={() => void saveLocale()}>
					{__('Save', 'alphone')}
				</Button>
				{isLocaleSaved && <Text role="status">{__('The language changes when the page next loads.', 'alphone')}</Text>}
			</Stack>
		</PageScreen>
	)
}
