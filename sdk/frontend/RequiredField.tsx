// SPDX-License-Identifier: AGPL-3.0-or-later

import { ValidatedInputControl } from '@wordpress/ui'
import type { ComponentProps } from 'react'

import type { RejectedField } from './rejectedField'

/** FieldProps are the props of the WPDS field a required field draws. */
type FieldProps = ComponentProps<typeof ValidatedInputControl>

/** RequiredFieldProps are what a field the form needs filled takes beside the props of the WPDS field. */
export type RequiredFieldProps = Omit<FieldProps, 'value' | 'required' | 'customValidity' | 'ref'> & {
	/** value is what the field holds. */
	value: string
	/** rejectedField is the server's rejection of the field's value, if any, and the ref that ties it to the field. */
	rejectedField?: RejectedField
	/** missingValueMessage is the words the field shows under it while it holds nothing but spaces. */
	missingValueMessage: string
}

/**
 * Renders a required field, its words shown while blank, once the form is sent or the field was left with text in it.
 * @param props - The value, the server's rejection of it if any, the missing value words and the field's own props.
 * @returns The field.
 */
export function RequiredField({ rejectedField, missingValueMessage, ...fieldProps }: RequiredFieldProps) {
	const missingValueValidity =
		fieldProps.value.trim() === '' ? { type: 'invalid' as const, message: missingValueMessage } : undefined
	return (
		<ValidatedInputControl
			{...fieldProps}
			ref={rejectedField?.ref}
			required
			customValidity={rejectedField?.validity ?? missingValueValidity}
		/>
	)
}
