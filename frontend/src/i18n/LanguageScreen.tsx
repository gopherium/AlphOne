// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	Button,
	Card,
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
import { useId, useState } from 'react'

import { setLocaleMutation, supportedLocalesQuery } from './localeOperations'

/**
 * Renders the screen where a reader picks the language the interface speaks.
 * @returns The language screen element.
 */
export function LanguageScreen() {
	const toaster = useToaster()
	const formId = useId()
	const [localesResult] = useGraphQuery({ query: supportedLocalesQuery })
	const [{ fetching: isSaving }, runSetLocale] = useGraphMutation(setLocaleMutation)
	const [chosenLocale, setChosenLocale] = useState(displayLocale())
	const [savedLocale, setSavedLocale] = useState<string>()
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
	const isLocaleChanged = chosenLocale !== (savedLocale ?? displayLocale())
	const saveLocale = async () => {
		if (!isLocaleChanged || isSaving) {
			return
		}
		const sentLocale = chosenLocale
		const saveResult = await runSetLocale({ locale: sentLocale })
		if (saveResult.data) {
			setSavedLocale(sentLocale)
			return
		}
		toaster.show(writeFailure(__('Could not save the language.', 'alphone'), saveResult.error))
	}
	return (
		<PageScreen
			title={__('Language', 'alphone')}
			headingLevel={2}
			actions={
				<Button
					type="submit"
					form={formId}
					size="compact"
					disabled={!isLocaleChanged || isSaving}
					loading={isSaving}
					loadingAnnouncement={__('Saving changes', 'alphone')}
				>
					{__('Save changes', 'alphone')}
				</Button>
			}
		>
			<Card.Root>
				<Card.Content>
					<Stack direction="column" gap="sm">
						<form
							id={formId}
							className="godmin-form"
							onSubmit={(event) => {
								event.preventDefault()
								void saveLocale()
							}}
						>
							<SelectControl
								label={__('Language', 'alphone')}
								value={localeOptions.find((option) => option.value === chosenLocale)}
								items={localeOptions}
								onValueChange={(item) => item?.value != null && setChosenLocale(item.value)}
							/>
						</form>
						{savedLocale !== undefined && chosenLocale === savedLocale && (
							<Text role="status">{__('The language changes when the page next loads.', 'alphone')}</Text>
						)}
					</Stack>
				</Card.Content>
			</Card.Root>
		</PageScreen>
	)
}
