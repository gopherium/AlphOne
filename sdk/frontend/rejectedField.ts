// SPDX-License-Identifier: AGPL-3.0-or-later

import { useRejectedField as useGodminRejectedField } from '@gopherium/godmin'

/** FieldElement is a form control that holds a validity message of its own. */
type FieldElement = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement

/** RejectedValidity is the custom validity a field takes while a server's message stands under it. */
export interface RejectedValidity {
	/** type is always invalid while a message stands. */
	type: 'invalid'
	/** message is the words the field shows under it. */
	message: string
}

/** RejectedField is what a field takes from the hook, beside the call that puts a server's message under it. */
export interface RejectedField {
	/** ref is the callback ref the field takes. */
	ref: (field: FieldElement | null) => void
	/** validity is the custom validity the field takes, undefined while no message stands. */
	validity: RejectedValidity | undefined
	/** reject is the call that puts a message about the sent value under the field, answering whether it stands. */
	reject: (message: string, sentValue: string) => boolean
}

/** useRejectedField is godmin's hook holding a server's message under one field until the value changes. */
export const useRejectedField: (value: string) => RejectedField = useGodminRejectedField
