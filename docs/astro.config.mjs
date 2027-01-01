import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

import { remarkVersion } from './version.mjs';

export default defineConfig({
	site: 'https://docs.alph.one',
	markdown: {
		remarkPlugins: [remarkVersion],
	},
	integrations: [
		starlight({
			title: 'AlphOne',
			description:
				'A plugin-first CRM. Self-hosted, conversations first, built in Go and React.',
			social: [
				{
					icon: 'github',
					label: 'GitHub',
					href: 'https://github.com/gopherium/AlphOne',
				},
			],
			editLink: {
				baseUrl: 'https://github.com/gopherium/AlphOne/edit/main/docs/',
			},
			sidebar: [
				{
					label: 'Start here',
					items: [
						{ slug: 'start/what-is-alphone' },
						{ slug: 'start/local-development' },
					],
				},
				{
					label: 'Using AlphOne',
					items: [
						{ slug: 'guides/tasks' }, 
						{ slug: 'guides/contacts' },
						{ slug: 'guides/fields' },
						{ slug: 'guides/email' },
						{ slug: 'guides/automation' },
						{ slug: 'guides/n8n' },
						{ slug: 'guides/agents' },
					],
				},
				{
					label: 'Self-hosting',
					items: [
						{ slug: 'self-hosting/install' },
						{ slug: 'self-hosting/configuration' },
						{ slug: 'self-hosting/commands' },
						{ slug: 'self-hosting/updates-and-backups' },
					],
				},
				{
					label: 'Email',
					items: [
						{ slug: 'email/overview' },
						{ slug: 'email/microsoft-365' },
					],
				},
				{
					label: 'WhatsApp',
					items: [
						{ slug: 'whatsapp/meta-setup' },
						{ slug: 'whatsapp/api' },
					],
				},
				{
					label: 'Extending',
					items: [
						{ slug: 'extending/screens' },
						{ slug: 'extending/graph' },
						{ slug: 'extending/commands' },
						{ slug: 'extending/roles' },
						{ slug: 'extending/events' },
						{ slug: 'extending/contacts' },
						{ slug: 'extending/files' },
						{ slug: 'extending/settings' },
					],
				},
				{
					label: 'Contributing',
					items: [
						{ slug: 'contributing/add-a-translatable-string' },
						{ slug: 'contributing/translate-alphone' },
					],
				},
				{
					label: 'Reference',
					items: [
						{ slug: 'reference/graphql-api' },
						{ slug: 'reference/rest-api' },
						{ slug: 'reference/webhooks' },
					],
				},
				{
					label: 'Legal',
					items: [{ slug: 'legal/privacy-policy' }],
				},
			],
		}),
	],
});
