// SPDX-License-Identifier: AGPL-3.0-or-later

/** CONTROLS matches the cells a form's first control is found among. */
const CONTROLS = 'input:not([aria-hidden="true"]), textarea, [role="checkbox"]'

/**
 * Moves focus to a form's first cell.
 * @param form - The form, which always holds at least one cell.
 */
export function focusFirstControl(form: HTMLFormElement): void {
	;(form.querySelector(CONTROLS) as HTMLElement).focus()
}

/**
 * Runs a focus move only when focus is still where the action started, inside the confirm that held it, or on the page.
 * @param focusedElement - The element focus was on when the action started, or the confirm that held it.
 * @param moveFocus - The focus move to run.
 */
export function moveFocusIfStillAtStart(focusedElement: Element | null, moveFocus: () => void): void {
	const activeElement = document.activeElement
	if ([focusedElement, document.body].includes(activeElement) || isInsideConfirm(focusedElement, activeElement)) {
		moveFocus()
	}
}

/**
 * Reports whether an element sits inside the confirm an action started from.
 * @param focusedElement - The element focus was on when the action started, or the confirm that held it.
 * @param activeElement - The element holding focus.
 * @returns Whether the action started from a confirm that holds the element.
 */
function isInsideConfirm(focusedElement: Element | null, activeElement: Element | null) {
	return focusedElement?.getAttribute('role') === 'alertdialog' && focusedElement.contains(activeElement)
}

/**
 * Returns where an action pressed in a confirm starts from: the confirm that holds the focus, else the focused element.
 * @returns The element.
 */
export function focusedConfirm(): Element | null {
	const activeElement = document.activeElement
	return activeElement?.closest('[role="alertdialog"]') ?? activeElement
}
