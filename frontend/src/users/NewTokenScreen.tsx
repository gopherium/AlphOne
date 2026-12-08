// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	Button,
	CheckboxControl,
	Fieldset,
	PageBreadcrumb,
	PageBreadcrumbs,
	PageScreen,
	Stack,
	Text,
	ValidatedInputControl,
	__,
	graphExtensions,
	rejectionMessage,
	sprintf,
	useGraphMutation,
	useRejectedField,
	useToaster,
	writeFailure,
} from '@alphone/frontend-sdk'
import type { GraphFailure, TokenArea } from '@alphone/frontend-sdk'
import { Link } from '@tanstack/react-router'
import { useId, useState } from 'react'

import {
	defaultLifetime,
	grantableAreas,
	lifetimeChoices,
	lifetimeDays,
} from './tokenFormat'
import { apiTokenCreateMutation } from './tokenOperations'

/** nameRequiredReason is the reason a token create fails for that is about its name. */
const nameRequiredReason = 'token_name_required'

/**
 * Returns the words a failed create rejected the token name with.
 * @param error - The failure the create answered with.
 * @returns The server's words, or an empty string when the failure is not about the name.
 */
function nameRejectionMessage(error: GraphFailure | undefined): string {
	return graphExtensions(error).reason === nameRequiredReason ? rejectionMessage(error) : ''
}

/** grants is the access a token may be granted in one area. */
type Grants = Record<string, 'read' | 'write' | undefined>

/**
 * Returns the scopes the ticked areas ask for.
 * @param areas - The areas the form offers, in order.
 * @param grants - The access ticked per area.
 * @returns The scope strings, sorted by area.
 */
function scopesOf(areas: readonly TokenArea[], grants: Grants): string[] {
	return areas
		.filter((area) => grants[area.value] === 'read' || grants[area.value] === 'write')
		.map((area) => `${area.value}:${grants[area.value]}`)
}

/**
 * Renders the checkbox granting one access in one area.
 * @returns The checkbox element.
 */
function GrantBox({
	area,
	areaLabel,
	access,
	description,
	grants,
	onGrant,
}: {
	area: string
	areaLabel: string
	access: 'read' | 'write'
	description?: string
	grants: Grants
	onGrant: (grants: Grants) => void
}) {
	const label = sprintf(
		access === 'read' ? __('Read %(area)s', 'alphone') : __('Write %(area)s', 'alphone'),
		{ area: areaLabel },
	)
	return (
		<CheckboxControl
			className="alphone-tokens__grant"
			label={label}
			description={description}
			checked={grants[area] === access}
			onCheckedChange={(checked) => onGrant({ ...grants, [area]: checked ? access : undefined })}
		/>
	)
}

/**
 * Renders the secret of a new token with the control copying it.
 * @returns The secret panel.
 */
function TokenSecret({ secret }: { secret: string }) {
	const [isCopied, setIsCopied] = useState<boolean | null>(null)
	const copySecret = async () => {
		try {
			await navigator.clipboard.writeText(secret)
			setIsCopied(true)
		} catch {
			setIsCopied(false)
		}
	}

	return (
		<Stack direction="column" gap="sm">
			<Text>{__('Copy the secret now, it is never shown again.', 'alphone')}</Text>
			<code>{secret}</code>
			<Button variant="outline" aria-label={__('Copy secret', 'alphone')} onClick={() => void copySecret()}>
				{__('Copy secret', 'alphone')}
			</Button>
			{isCopied === true ? <Text role="status">{__('Copied.', 'alphone')}</Text> : null}
			{isCopied === false ? <Text role="alert">{__('Copy it by hand.', 'alphone')}</Text> : null}
		</Stack>
	)
}

/**
 * Renders the form creating a scoped token, showing its secret exactly once.
 * @returns The new token screen.
 */
export function NewTokenScreen() {
	const toaster = useToaster()
	const formId = useId()
	const [name, setName] = useState('')
	const [grants, setGrants] = useState<Grants>({})
	const [lifetime, setLifetime] = useState(defaultLifetime)
	const [secret, setSecret] = useState<string | null>(null)
	const [{ fetching: isCreating }, runCreate] = useGraphMutation(apiTokenCreateMutation)
	const rejectedName = useRejectedField(name)
	const { ref: nameFieldRef, validity: nameValidity } = rejectedName
	const areas = grantableAreas()
	const scopes = scopesOf(areas, grants)
	const createToken = async () => {
		const createResult = await runCreate({ name, scopes, ttlDays: lifetimeDays(lifetime) })
		if (createResult.data) {
			setSecret(createResult.data.apiTokenCreate.secret)
		} else if (!rejectedName.reject(nameRejectionMessage(createResult.error), name)) {
			toaster.show(writeFailure(__('Could not create the token.', 'alphone'), createResult.error))
		}
	}
	const breadcrumbs = (
		<PageBreadcrumbs label={__('Breadcrumbs', 'alphone')}>
			<PageBreadcrumb render={<Link to="/users/tokens" activeOptions={{ exact: true }} />}>
				{__('API tokens', 'alphone')}
			</PageBreadcrumb>
		</PageBreadcrumbs>
	)

	if (secret !== null) {
		return (
			<PageScreen title={__('New token', 'alphone')} breadcrumbs={breadcrumbs} headingLevel={2}>
				<TokenSecret secret={secret} />
			</PageScreen>
		)
	}
	return (
		<PageScreen
			title={__('New token', 'alphone')}
			breadcrumbs={breadcrumbs}
			headingLevel={2}
			actions={
				<Button
					type="submit"
					form={formId}
					size="compact"
					disabled={name.trim() === '' || scopes.length === 0 || isCreating}
					loading={isCreating}
				>
					{__('Create token', 'alphone')}
				</Button>
			}
		>
			<form
				id={formId}
				className="godmin-form"
				onSubmit={(event) => {
					event.preventDefault()
					void createToken()
				}}
			>
				<ValidatedInputControl
					ref={nameFieldRef}
					label={__('Name', 'alphone')}
					value={name}
					customValidity={nameValidity}
					onChange={(event) => setName(event.target.value)}
				/>
				<Fieldset.Root>
					<Fieldset.Legend>{__('Areas', 'alphone')}</Fieldset.Legend>
					{areas.map((area) => (
						<Stack key={area.value} direction="row" gap="sm">
							<GrantBox
								area={area.value}
								areaLabel={area.label}
								access="read"
								grants={grants}
								onGrant={setGrants}
							/>
							<GrantBox
								area={area.value}
								areaLabel={area.label}
								access="write"
								description={area.writeDescription}
								grants={grants}
								onGrant={setGrants}
							/>
						</Stack>
					))}
				</Fieldset.Root>
				<label>
					{__('Expires', 'alphone')}
					<select value={lifetime} onChange={(event) => setLifetime(event.target.value)}>
						{lifetimeChoices().map((choice) => (
							<option key={choice.value} value={choice.value}>
								{choice.label}
							</option>
						))}
					</select>
				</label>
			</form>
		</PageScreen>
	)
}
