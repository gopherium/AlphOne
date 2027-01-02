// SPDX-License-Identifier: AGPL-3.0-or-later

import type { MenuItem } from '@gopherium/godmin/router'
import type { Catalog } from '@gopherium/gottext'
import type { AnyRoute } from '@tanstack/react-router'
import type { ComponentType } from 'react'

import type { GraphKeys } from './graph'

export interface ContactPanel {
	id: string
	Panel: ComponentType<{ contactId: string }> & { preload?: () => Promise<void> | undefined }
}

export interface PluginLocale {
	domain: string
	load: (locale: string) => Promise<Catalog | undefined>
}

export interface ChannelName {
	value: string
	label: string
}

export interface TokenArea {
	value: string
	label: string
	/** writeDescription is the line under the area's Write box that says what writing the area does. */
	writeDescription?: string
}

export interface FrontendPlugin {
	id: string
	routes: (parent: AnyRoute) => AnyRoute[]
	nav: MenuItem[]
	contactPanels?: ContactPanel[]
	channels?: ChannelName[]
	tokenAreas?: TokenArea[]
	graphKeys?: GraphKeys
	locale?: PluginLocale
	errorTemplates?: () => Record<string, string>
}

export {
	Badge,
	Button,
	ButtonLink,
	Card,
	Checkbox,
	CheckboxControl,
	Collapsible,
	CollapsibleCard,
	Drawer,
	EmptyState,
	Fieldset,
	Icon,
	IconButton,
	InputControl,
	Link,
	Menu,
	Notice,
	SelectControl,
	Skeleton,
	Stack,
	Text,
	TextareaControl,
	Tooltip,
	ValidatedInputControl,
	ValidityIndicator,
	VisuallyHidden,
} from '@wordpress/ui'
export {
	calendar,
	caution,
	check,
	chevronDown,
	chevronLeft,
	chevronRight,
	close,
	comment,
	commentAuthorAvatar,
	commentReplyLink,
	envelope,
	file,
	formatBold,
	formatItalic,
	formatListBullets,
	formatListNumbered,
	inbox,
	inlineImage,
	institution,
	key,
	language,
	link,
	list,
	lock,
	menu,
	moreHorizontal,
	moveTo,
	notAllowed,
	pencil,
	people,
	quote,
	trash,
	upload,
} from '@wordpress/icons'
export { ThemeProvider } from '@wordpress/theme'
export { useResizeObserver } from '@wordpress/compose'
export {
	ConfirmDialog,
	CopyButton,
	ErrorNotice,
	FileButton,
	FileRow,
	FileRowList,
	FormDialog,
	InitialsAvatar,
	keyFromLabel,
	ListEmpty,
	ListNoResults,
	LoadingScreen,
	LoadMore,
	LogItem,
	LogList,
	LogTime,
	markLatest,
	MenuCount,
	MoreItemsSeparator,
	NavigationScreen,
	Page as PageScreen,
	PageBreadcrumb,
	PageBreadcrumbs,
	PageTab,
	PageTabs,
	PageTitle,
	pageWindow,
	paginationOf,
	RenameDialog,
	RepeatRows,
	RowControls,
	runEach,
	SectionTitle,
	SMALL_VIEWPORT,
	Toaster,
	useBulkRun,
	useDialogRun,
	useListRun,
	useMediaQuery,
	useRowOrder,
	useServerPaging,
	useToaster,
	useUnsavedText,
	viewNarrows,
} from '@gopherium/godmin'
export type {
	BulkFailure,
	BulkOutcome,
	BulkRun,
	BulkWords,
	ConfirmDialogProps,
	DialogAnswer,
	DialogRun,
	FormDialogProps,
	ListRun,
	ListRunState,
	PagedView,
	PageWindow,
	PaginationInfo,
	RenameDialogProps,
	RowLabels,
	RowOrder,
	RowOrderOptions,
	RunSettled,
	ServedPage,
	ServedSize,
	ServerPaging,
	ToastAction,
	ToasterHandle,
	UnsavedText,
} from '@gopherium/godmin'
export { DrilldownItem, NavigationItem, NavigationList, UnsavedChangesDialog } from '@gopherium/godmin/router'
export type { MenuItem, UnsavedChangesDialogProps } from '@gopherium/godmin/router'
export { channelName, configureChannelNames } from './channels'
export { ValidationError, validationMessage } from './errors'
export { useLastAnswer } from './lastAnswer'
export { useRejectedField } from './rejectedField'
export type { RejectedField, RejectedValidity } from './rejectedField'
export { RequiredField } from './RequiredField'
export type { RequiredFieldProps } from './RequiredField'
export { MANAGE_USERS, useSession } from './session'
export { can } from '@gopherium/react-auth'
export type { Capability, Role, Session } from './session'
export {
	configureErrorText,
	createGraphClient,
	graphError,
	graphExtensions,
	graphFetch,
	graphKeysOf,
	reasonText,
	rejectionMessage,
	serverFailureMessage,
	writeFailure,
} from './graph'
export type { ErrorCopy, StoredReason } from './graph'
export type { GraphClient, GraphKeys } from './graph'
export { dialogWrite } from './dialogWrite'
export { AccountGraph } from './AccountGraph'
export { GraphProvider, useGraph } from './GraphProvider'
export { useConnection } from './useConnection'
export type { ConnectionPage, ConnectionResult } from './useConnection'
export { useOffsetPages } from './useOffsetPages'
export type { OffsetPage } from './useOffsetPages'
export { listSearch, openOnTap, useListView } from './listView'
export type { ListDefaults, ListSearch, ListView } from './listView'
export { useAdminSettings, useWriteTimeout } from './adminSettings'
export { FormatLocaleGate } from './FormatLocaleGate'
export type { AdminSettings, AdminSettingsRead } from './adminSettings'
export { useHiddenPlugins } from './hiddenPlugins'
export {
	stringifyDocument as printGraphDocument,
	useQuery as useGraphQuery,
	useMutation as useGraphMutation,
	useSubscription as useGraphSubscription,
} from 'urql'
export type { CombinedError as GraphFailure } from 'urql'
export { useGraphEvents, useGraphStream } from './stream'
export { __, _n, _nx, _x, sprintf } from '@wordpress/i18n'
export {
	displayLocale,
	formatBytes,
	formatDate,
	formatList,
	formatMoney,
	formatNumber,
	formatTime,
	formatWeekday,
	globCatalogs,
	rememberFormatLocale,
	rememberLocale,
} from '@gopherium/gottext'
export type { Catalog } from '@gopherium/gottext'
