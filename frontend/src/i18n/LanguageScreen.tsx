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
	serverFailureMessage,
	useGraphMutation,
	useGraphQuery,
} from '@alphone/frontend-sdk'
import { useId, useRef, useState } from 'react'

import { SaveFailedNotice } from '../SaveFailedNotice'
import { languageSettingsQuery, setLocaleMutation } from './localeOperations'

/**
 * Renders the screen where a reader picks the language the interface speaks, once the stored language is read.
 * @returns The language screen element.
 */
export function LanguageScreen() {
	const [settingsResult] = useGraphQuery({ query: languageSettingsQuery, requestPolicy: 'network-only' })
	if (settingsResult.error !== undefined) {
		return (
			<PageScreen title={__('Language', 'alphone')} headingLevel={2}>
				<ErrorNotice>{__('The languages could not be read.', 'alphone')}</ErrorNotice>
			</PageScreen>
		)
	}
	if (settingsResult.data === undefined) {
		return (
			<PageScreen title={__('Language', 'alphone')} headingLevel={2}>
				<LoadingScreen label={__('Reading the languages', 'alphone')} />
			</PageScreen>
		)
	}
	return (
		<LanguageForm
			supportedLocales={settingsResult.data.supportedLocales}
			storedLocale={settingsResult.data.locale}
		/>
	)
}

/**
 * Returns the picked and the stored language, the state of a save and the save that stores the pick.
 * @param storedLocale - The language the server stores for the reader when the page opens.
 * @returns The picked and stored languages, whether they differ, the save state, its failure words and the save.
 */
function useLocaleChoice(storedLocale: string) {
	const [{ fetching: isSaving }, runSetLocale] = useGraphMutation(setLocaleMutation)
	const [chosenLocale, setChosenLocale] = useState(storedLocale)
	const [savedLocale, setSavedLocale] = useState(storedLocale)
	const [saveFailureMessage, setSaveFailureMessage] = useState<string>()
	const isLocaleChanged = chosenLocale !== savedLocale
	if (saveFailureMessage !== undefined && !isLocaleChanged) {
		setSaveFailureMessage(undefined)
	}
	const saveLocale = async () => {
		if (!isLocaleChanged || isSaving) {
			return
		}
		const sentLocale = chosenLocale
		setSaveFailureMessage(undefined)
		const saveResult = await runSetLocale({ locale: sentLocale })
		if (saveResult.data) {
			setSavedLocale(sentLocale)
			return
		}
		setSaveFailureMessage(serverFailureMessage(saveResult.error))
	}
	return { chosenLocale, setChosenLocale, savedLocale, isLocaleChanged, isSaving, saveFailureMessage, saveLocale }
}

/**
 * Renders the language page with its form, starting from the language the server stores for the reader.
 * @param props - The languages the server serves and the one it stores for the reader.
 * @returns The language page.
 */
function LanguageForm({ supportedLocales, storedLocale }: { supportedLocales: string[]; storedLocale: string }) {
	const formId = useId()
	const saveButtonRef = useRef<HTMLButtonElement>(null)
	const { chosenLocale, setChosenLocale, savedLocale, isLocaleChanged, isSaving, saveFailureMessage, saveLocale } =
		useLocaleChoice(storedLocale)
	const localeOptions = supportedLocales.map((locale) => ({ label: locale, value: locale }))
	const isNextLoadLineShown = !isLocaleChanged && savedLocale !== displayLocale()
	return (
		<PageScreen
			title={__('Language', 'alphone')}
			headingLevel={2}
			actions={
				<Button
					ref={saveButtonRef}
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
			<Stack direction="column" gap="xl">
				<SaveFailedNotice failureMessage={saveFailureMessage} saveButtonRef={saveButtonRef} />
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
							{isNextLoadLineShown && (
								<Text role="status">
									{__('The language changes when the page next loads.', 'alphone')}
								</Text>
							)}
						</Stack>
					</Card.Content>
				</Card.Root>
			</Stack>
		</PageScreen>
	)
}
