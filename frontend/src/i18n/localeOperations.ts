// SPDX-License-Identifier: AGPL-3.0-or-later

import { graphql } from '../gql'

export const languageSettingsQuery = graphql(`
	query LanguageSettings {
		supportedLocales
		locale
	}
`)

export const setLocaleMutation = graphql(`
	mutation SetLocale($locale: String!) {
		setLocale(locale: $locale)
	}
`)
