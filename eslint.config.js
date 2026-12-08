// SPDX-License-Identifier: AGPL-3.0-or-later

import jsdoc from 'eslint-plugin-jsdoc'
import sonarjs from 'eslint-plugin-sonarjs'
import tsdoc from 'eslint-plugin-tsdoc'
import tseslint from 'typescript-eslint'

export default [
	{
		ignores: ['**/coverage/**', '**/dist/**', '**/node_modules/**', '**/gql/**'],
	},
	{
		files: [
			'frontend/src/**/*.{ts,tsx}',
			'sdk/frontend/**/*.{ts,tsx}',
			'plugins/*/frontend/**/*.{ts,tsx}',
			'enterprise/*/frontend/**/*.{ts,tsx}',
			'test/runbook/**/*.ts',
			'test/e2e/**/*.ts',
			'test/load/**/*.ts',
			'plugins/*/e2e/**/*.ts',
			'enterprise/*/e2e/**/*.ts',
		],
		ignores: ['frontend/src/plugins/index.ts'],
		languageOptions: {
			parser: tseslint.parser,
			parserOptions: { ecmaFeatures: { jsx: true } },
		},
		rules: {
			'max-len': ['error', { code: 120, tabWidth: 1, ignoreUrls: true }],
		},
	},
	{
		files: [
			'frontend/src/**/*.{ts,tsx}',
			'sdk/frontend/**/*.{ts,tsx}',
			'plugins/*/frontend/**/*.{ts,tsx}',
			'enterprise/*/frontend/**/*.{ts,tsx}',
			'test/runbook/**/*.ts',
			'test/e2e/**/*.ts',
			'test/load/**/*.ts',
			'plugins/*/e2e/**/*.ts',
			'enterprise/*/e2e/**/*.ts',
		],
		ignores: [
			'**/*.test.{ts,tsx}',
			'frontend/src/test/**',
			'frontend/src/plugins/index.ts',
		],
		languageOptions: {
			parser: tseslint.parser,
			parserOptions: { ecmaFeatures: { jsx: true } },
		},
		plugins: { sonarjs },
		rules: {
			complexity: ['error', 10],
			'sonarjs/cognitive-complexity': ['error', 15],
		},
	},
	{
		files: [
			'frontend/src/**/*.{ts,tsx}',
			'sdk/frontend/**/*.{ts,tsx}',
			'plugins/*/frontend/**/*.{ts,tsx}',
			'enterprise/*/frontend/**/*.{ts,tsx}',
			'test/runbook/**/*.ts',
			'test/e2e/**/*.ts',
			'test/load/**/*.ts',
			'plugins/*/e2e/**/*.ts',
			'enterprise/*/e2e/**/*.ts',
		],
		ignores: [
			'**/*.test.{ts,tsx}',
			'frontend/src/test/**',
			'frontend/src/main.tsx',
			'frontend/src/plugins/index.ts',
		],
		languageOptions: {
			parser: tseslint.parser,
			parserOptions: { ecmaFeatures: { jsx: true } },
		},
		settings: { jsdoc: { mode: 'typescript' } },
		plugins: { jsdoc, tsdoc },
		rules: {
			'tsdoc/syntax': 'error',
			'jsdoc/require-jsdoc': [
				'error',
				{
					require: { FunctionDeclaration: true, MethodDefinition: true },
					exemptEmptyConstructors: true,
				},
			],
			'jsdoc/require-param': [
				'error',
				{ checkDestructured: false, checkDestructuredRoots: false },
			],
			'jsdoc/require-param-description': 'error',
			'jsdoc/require-returns': 'error',
			'jsdoc/require-returns-description': 'error',
		},
	},
]
