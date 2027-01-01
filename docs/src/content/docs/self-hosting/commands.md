---
title: Commands
description: Every command the alphone binary takes, what it changes, and how it answers.
---

The `alphone` binary runs the server and every task you do by hand, such
as creating an admin or minting an API token. In the container image it
lives at `/alphone`. On the [Install](/self-hosting/install/) setup, put
`docker compose exec alphone /alphone` in front of each command below,
for example `docker compose exec alphone /alphone account:list`. Add
`-T` after `exec` when you pipe input into the command, as in
[Install](/self-hosting/install/#4-start-it-and-create-the-admin-login).

Every command reads the variables listed in
[Configuration](/self-hosting/configuration/). All of them except `list`,
`help`, `version` and a `seed` preview need `ALPHONE_DATABASE_URL`.

## Listing the commands

Run with no command, the binary lists every command and exits:

```sh
alphone
```

```text
AlphOne Version %VERSION%

Usage:
  alphone <command> [flags] [arguments]

Every command answers -h. A command that offers -json answers one JSON document. A command that offers -yes is a dry run until -yes.

Available commands:
  check                    check every setting, every plugin and every command name
  help                     print the help of one command
  list                     list every command
  migrate                  apply every schema step
  seed                     store the demo data
  serve                    run the server
  version                  print the version
 account
  account:create-admin     create an account under a role
  account:disable          disable one account
  account:enable           enable one disabled account
  account:grant-role       give a role to every account holding none
  account:list             list every account with its role
  account:records          list who applied which change, the newest first
  account:role             set one account's role
 email                     plugin
  email:connect-microsoft  connect a shared mailbox of Microsoft 365 to a workspace, the client secret on standard input
  email:disconnect         stop reading the mailbox of a workspace and forget its client secret, the stored mail stays
  email:ingest             feed one raw mail on standard input into the mailbox of a workspace
  email:status             say how the mailbox of a workspace is read and what went wrong
 token
  token:create             mint a token for one account and show its secret once
  token:list               list the tokens of one account or of every account
  token:revoke             revoke one token of one account

Every command is described at https://docs.alph.one/self-hosting/commands/
```

`alphone list` prints the same. `alphone help` followed by a command, or
the command followed by `-h`, prints the help page of that command:

```sh
alphone help token:revoke
```

```text
revoke one token of one account

Usage:
  alphone token:revoke [flags]

Flags:
  -email address
    	address of the account that owns the tokens
  -id id
    	id of the token to revoke
  -yes
    	apply the change, a dry run without it
```

A plugin can offer commands of its own, named after the plugin, and they
show in the listing under the plugin's name. A plugin that fails to load
shows under `Not loaded:` after the commands, with the reason:

```text
Not loaded:
  plugin fields: ALPHONE_FIELDS_ENTRIES_MAX: must stand above zero, got "0"
```

## Previews and exit codes

`seed`, `account:grant-role`, `account:role`, `account:disable`,
`account:enable`, `token:revoke`, `email:ingest`,
`email:connect-microsoft` and `email:disconnect` only show what they
would change until you add `-yes`. Without it they change nothing, and
they add one line on the error stream:

```text
would set maria@example.com to admin
alphone: dry run, nothing changed, pass -yes to apply
```

Every command exits with one of three codes:

| Code | Meaning |
| --- | --- |
| `0` | The command ran, or showed what it would change. |
| `1` | The command ran and failed, for example over a refused setting, an unknown account or a refused change. The reason follows `alphone:` on the error stream. |
| `2` | The line itself is wrong, such as an unknown command, a missing flag or argument, a flag value it cannot read, or an unknown role. The reason follows `alphone:`, then the help page of the command when there is one. |

```sh
alphone frobnicate
```

```text
alphone: unknown command "frobnicate", run "alphone list" to see every command
```

## Server, schema and setup

### serve

Runs the server. It applies every migration first, the same ones
`migrate` applies, then starts the plugins and listens on
`ALPHONE_ADDR`. The container image runs `serve` when no command is
named. If your compose file or your script names a command of its own,
that command must be `serve`.

`serve` stops on `SIGTERM` or Ctrl+C. It first lets running requests
and the plugins finish, within the three shutdown graces
`ALPHONE_SHUTDOWN_GRACE`, `ALPHONE_SHUTDOWN_CANCEL_GRACE` and
`ALPHONE_SHUTDOWN_STOP_GRACE`. Whatever stops it must wait longer than
the three added together. Their defaults and the HTTP timeouts `serve`
reads are under
[Timeouts and shutdown](/self-hosting/configuration/#timeouts-and-shutdown).

### migrate

Applies every schema step and exits without serving: the accounts, the
command records, the core, the file storage and every plugin.

```sh
alphone migrate
```

```text
migrated accounts
migrated records
migrated core
migrated storage
migrated plugins
```

The `storage` step creates the tables that hold the plugins' files,
whatever `ALPHONE_STORAGE_DRIVER` says.

Running it again changes nothing. Every migration waits for one database
lock, so a starting server and `migrate` never migrate together.

### check

Reads every setting and loads every plugin without connecting to the
database:

```sh
alphone check
```

```text
settings, plugins and command names are valid
```

A refused value exits 1 and names the variable:

```sh
ALPHONE_TOKEN_TTL_DAYS=soon alphone check
```

```text
alphone: ALPHONE_TOKEN_TTL_DAYS: must be a whole number, got "soon"
```

Run it after you change the environment and before you restart the
server.

### seed

Stores the demo data: demo accounts, contacts, tasks, WhatsApp
conversations and a sample mailbox with a few threads. Never run it
against a production database, because the demo logins share the public
password `password1234`. Without `-yes` it only says what it would do:

```text
would store the demo data
alphone: dry run, nothing changed, pass -yes to apply
```

With `-yes` it applies every migration, stores the core demo data, then
the demo data of each plugin, and starts no plugin:

```sh
alphone seed -yes
```

```text
migrated accounts
migrated records
migrated core
migrated storage
migrated plugins
seeded the core demo data
login: admin@example.com / password1234 (admin)
login: maria@example.com / password1234 (member)
alphone: demo data is for development only, never seed a production database
```

The `migrated` lines and the last warning go to the error stream.
Running it again repairs a half seeded database without duplicating
anything, and an account that already exists keeps its password. The
contacts a plugin's demo data creates raise `contact.created`, so a
webhook subscribed to that event receives them at the next start of the
server.

While `ALPHONE_SMTP_HOST` holds a value, `seed` exits 1 before it
migrates or stores anything, on a dry run too. A relay usually means an
install that sends real mail, and the demo logins share a public
password:

```text
alphone: seed: ALPHONE_SMTP_HOST is set, pass -allow-mail-relay to store the demo data anyway
```

- `-allow-mail-relay` stores the demo data while a relay is set. Pass it
  only on a machine you develop on, with a relay that delivers to a test
  inbox. A host of only spaces counts as unset.

### version

```sh
alphone version
```

```text
alphone %VERSION%
```

With `-json` it answers one document:

```json
{
  "name": "alphone",
  "version": "%VERSION%"
}
```

## Accounts

The account commands work on the whole deployment, on purpose. They find
an account by its address whatever workspace it works in. Anyone who can
run the binary next to the database already holds every workspace, so
the commands do not narrow that.

### account:create-admin

Creates one account under a role, ready to log in. It needs `-email`,
`-name` and `-role`, and reads the password, at least 12 characters,
from the first line of its input. Typed at the `Password:` prompt or
piped in, the result is the same:

```sh
printf '%s\n' "$ADMIN_PASSWORD" | alphone account:create-admin \
  -email you@example.com -name "Your Name" -role admin
```

```text
migrated accounts
migrated records
migrated core
migrated storage
Password: created user you@example.com
```

It first applies the account, record, core and storage migrations, so it
works on an empty database. It takes no `-as` and is not recorded, which makes it
the way to create the first admin, and the way back in when no account
can act. An unknown role exits 2 and names the roles, as in
`alphone: unknown role "owner", want admin or member`. An address that
is already taken exits 1 with `alphone: gouncer: email already taken`.

### account:list

Lists every account with its role, a dash when it holds none, and
whether it is enabled:

```sh
alphone account:list
```

```text
admin@example.com     admin   enabled
invited@example.com   member  enabled
disabled@example.com  member  disabled
maria@example.com     member  enabled
you@example.com       admin   enabled
```

With `-json` it answers `{"accounts": [...]}`, each account with `id`,
`email`, `name`, `role` and `disabled`.

### Changing an account

Four commands change accounts that already exist. Each one only shows
what it would change until you add `-yes`, and each one acts as the
account you name with `-as`:

| Command | What it changes |
| --- | --- |
| `account:role <email> <role> -as <address>` | Sets the role of one account. |
| `account:disable <email> -as <address>` | Disables one account. |
| `account:enable <email> -as <address>` | Enables one disabled account. |
| `account:grant-role -role <role> -as <address>` | Gives the role to every account holding none, and says how many it changed. With `-yes`, once the acting account passes its checks, it applies the account, record and core migrations before it gives the role. |

```sh
alphone account:role maria@example.com admin -as you@example.com
alphone account:role maria@example.com admin -as you@example.com -yes
```

```text
would set maria@example.com to admin
alphone: dry run, nothing changed, pass -yes to apply
set maria@example.com to admin
```

Leaving out `-as`, or giving it only spaces, exits 2. The message names
the command, so for `account:role` it reads
`alphone: account:role wants -as <email>`. The acting account must
exist, be enabled, have been activated and hold a role that carries
`manage_users`, which in AlphOne is the admin role. The check runs
before anything changes, on a dry run too. When it fails, the command
exits 1 and says why:

| Error | Why |
| --- | --- |
| `no account answers to nobody@example.com` | No account has that address. |
| `the account disabled@example.com is disabled` | The acting account is disabled. |
| `the account invited@example.com was never activated` | The acting account never set its password from its invitation. |
| `the account maria@example.com holds the role member, which lacks manage_users` | Its role may not manage users. |
| `the account admin@example.com holds no role, so it lacks manage_users` | It holds no role at all. |
| `the account you@example.com cannot change its own role` | No account changes its own role. |
| `the account you@example.com cannot disable itself` | No account disables itself. |

`account:role` and `account:disable` refuse to act on the account named
in `-as`, on a dry run too, even when another admin is left. Name
another admin in `-as` to make that change.

The acting account also reaches only as far as its own role. A change
that gives a role carrying a capability the acting account's role lacks
is refused, and so is a change to an account whose role carries one,
with a line such as
`the role <role> carries <capability>, which the account <address> lacks`.
With the roles AlphOne ships, an admin reaches every account. A role a
plugin declares can carry more than admin does. It reaches an admin's
account, or gives the admin role, only when it also carries every
capability admin carries, which are `manage_users`, `manage_webhooks`,
`email.manage_mailbox`, `email.delete_messages` and `email.delete_files`,
the last three given by the email plugin. A plugin role carrying
`manage_users` alone can change members but not admins.

`account:enable` refuses an account holding no role, or a role that
nothing declares any more, such as one a removed plugin declared. It
exits 1, on a dry run too:

| Error | Why |
| --- | --- |
| `the account maria@example.com holds no role, give it a declared role before enabling it` | It holds no role at all. |
| `the account maria@example.com holds the undeclared role steward, give it a declared role before enabling it` | Neither AlphOne nor a plugin declares its role. |

Give the account a role with `account:role` first, then enable it.

The last enabled admin always stays. When two changes race, the one that
would leave no enabled admin is refused with
`<address> is the last enabled privileged account`.

`account:role`, `account:disable` and `account:enable` read the
account's role before they write. When someone changes that role in
between, the command changes nothing and stops with
`the role of <address> changed after the check, run the command again`.

`-as` asks for no password. It names who answers for the change.
Anyone who can run commands against the database can name any
account, so keep access to the server as tight as before.

These four commands need the command records. On a database that does
not hold them yet, such as one last migrated by a release from before
the command line was rebuilt, they stop with
`the command records are missing, run migrate first`, previews
included. Run `migrate`, or start `serve` once. When nobody
holds a role at all, [Updates and backups](/self-hosting/updates-and-backups/#rolling-back)
shows the way back in.

### account:records

Each change those four commands apply with `-yes` is recorded with its
time, the acting address, the command, its arguments and its flags.
Previews and refused attempts are not recorded. `account:records` lists
the newest first, 50 of them unless `-limit` or
`ALPHONE_COMMAND_RECORDS_LIMIT` asks for another number:

```sh
alphone account:records -limit 3
```

```text
2026-10-04T15:24:55Z  you@example.com  account:enable   maria@example.com
2026-10-04T15:24:55Z  you@example.com  account:disable  maria@example.com
2026-10-04T15:24:55Z  you@example.com  account:role     maria@example.com admin
```

With `-json` it answers `{"records": [...]}`, each record with
`applied_at`, `actor`, `account_id`, `command`, `args` and `flags`.

A record is stored after its change. If storing it fails, for example
because it takes longer than `ALPHONE_COMMAND_RECORD_TIMEOUT`, the
command exits 1 with the change already made.

## API tokens

`token:create`, `token:list` and `token:revoke` manage the tokens
programs use to call the API, see
[GraphQL API](/reference/graphql-api/#authenticating). Each one acts on
the account `-email` names, found by its address in upper or lower
case. `token:create` and `token:list -email` act in the workspace that
account works in, and `token:revoke` finds the account's token in any
workspace. `token:list -all` takes no `-email` and lists the tokens of
every account in every workspace. They take no `-as` and are not
recorded.

They apply no migration, so on a database no version has migrated yet
they exit 1. After an update they still run, so run `migrate`, or start
`serve` once, before you use them. Until then `token:list` can miss a
token the update moves into its owner's workspace.

### token:create

Mints a token for one account and shows its secret once. It needs
`-email` and `-name`:

```sh
alphone token:create -email you@example.com -name "my agent" \
  -scope tasks:read -scope contacts:read
```

```text
created token 01a10784-b944-72a3-b676-0f61036eb956
secret: a1_...
store it now, it is never shown again
scopes contacts:read tasks:read, expires 2027-01-02
```

- `-scope` grants one area and whether the token may write there, such
  as `tasks:read` or `tasks:write`. Repeat it for each area. Without it
  the token holds every area, shown as `scopes *`.
  `alphone help token:create` lists the areas.
- `-ttl` sets how many days the token lasts, or `never`. `-ttl 0`
  mints a token that never expires too. Without `-ttl` the token lasts
  `ALPHONE_TOKEN_TTL_DAYS` days, ninety by default.

Without `-name` it exits 2 with `alphone: token:create wants -name <name>`.
A `-ttl` that is neither `never` nor a whole number of days from 0 to
106751, or a `-scope` whose area no schema declares or whose access is
neither `read` nor `write`, also exits 2, before any database is reached:

```sh
alphone token:create -email you@example.com -name "my agent" -ttl soon
```

```text
alphone: token:create: invalid value "soon" for flag -ttl: want a whole number of days or never
```

A malformed `ALPHONE_TOKEN_TTL_DAYS` exits 1 instead, as every refused
setting does.

### token:list

With `-email` it lists the tokens of one account, their secrets left
out:

```sh
alphone token:list -email you@example.com
```

```text
01a10784-b944-72a3-b676-0f61036eb956  my agent  scopes contacts:read tasks:read  created 2026-10-04  last used never  expires 2027-01-02
```

With `-all` it lists every token of every account in every workspace.
Each line starts with the owner's address and, after `tenant`, the id of
the workspace the token is stored in. A token whose account no longer
exists shows `(no account)` as its owner:

```sh
alphone token:list -all
```

```text
admin@example.com  tenant 00000000-0000-7000-8000-000000000001  01a10784-b957-7537-b4af-7d04cc2ce486  n8n  scopes *  created 2026-10-04  last used never  expires never
you@example.com  tenant 00000000-0000-7000-8000-000000000001  01a10784-b944-72a3-b676-0f61036eb956  my agent  scopes contacts:read tasks:read  created 2026-10-04  last used never  expires 2027-01-02
```

Pass one of `-email` and `-all`. Both or neither exit 2. With `-json`
it answers `{"tokens": [...]}`, each token with `id`, `name`, `scopes`,
`created_at`, `last_used_at` and `expires_at`, the last two `null` when
unset. With `-all` each token also carries `owner`, `null` when no
account answers for it, and `tenant_id`.

When an account moves to another workspace, the tokens it held stay in
the old one and still work. `token:list -email` no longer shows them,
but `token:list -all` does, with the workspace that keeps them.
`token:revoke` revokes them, while the API tokens page cannot yet.

### token:revoke

Revokes one token of one account, in whichever workspace keeps it. It
needs `-email` and `-id`, and only names the token until you add
`-yes`:

```sh
alphone token:revoke -email admin@example.com -id 01a10784-b957-7537-b4af-7d04cc2ce486
```

```text
would revoke token 01a10784-b957-7537-b4af-7d04cc2ce486 (n8n) of admin@example.com
alphone: dry run, nothing changed, pass -yes to apply
```

With `-yes` it answers `revoked token` and the id. An id the account
does not hold exits 1 with `alphone: apitoken: not found`, with or
without `-yes`. Without `-id` it exits 2 with
`alphone: token:revoke wants -id <id>`, and an `-id` that is not a UUID
exits 2 before any database is reached, both with or without `-yes`.

To find a token the account left in another workspace, run
`token:list -all` and take the id from the line that starts with the
account's address.

## Email

The email plugin offers four commands. Three of them serve a shared
mailbox of Microsoft 365, and
[Microsoft 365 mailbox](/email/microsoft-365/) walks you through them.
`email:ingest` brings in one mail by hand. Every mail is stored as
[Stored mail](/email/overview/) describes.

Each command needs the id of the workspace. An install with one workspace
holds only the default one, `00000000-0000-7000-8000-000000000001`.
`email:connect-microsoft`, `email:disconnect` and `email:ingest` also need
`-as`, which names the acting account. Its role must carry
`email.manage_mailbox`, which admin carries. Every run of the three
applied with `-yes` is recorded, and `account:records` lists it.

### email:connect-microsoft

Connects a shared mailbox of Microsoft 365 to a workspace. `serve` then
reads its inbox and its sent mail. The command takes the client secret
from the first line of its input, so the secret is in no record and in no
list of running programs:

```sh
printf '%s\n' "$CLIENT_SECRET" | alphone email:connect-microsoft \
  00000000-0000-7000-8000-000000000001 -as you@example.com \
  -mailbox info@example.com -alias sales@example.com \
  -tenant-id 11111111-2222-4333-8444-555555555555 \
  -client-id 66666666-7777-4888-9999-000000000000
```

```text
Client secret: would connect info@example.com, its inbox and its sent mail can be read
aliases: sales@example.com
would import the mail of known contacts received since 2026-11-30
alphone: dry run, nothing changed, pass -yes to apply
```

- `-mailbox` is the address of the shared mailbox.
- `-alias` gives its other addresses as a comma list. Leave it out and the
  stored ones stay. `-alias ""` removes them. A line that names another
  mailbox drops the old ones.
- `-tenant-id` is the Directory (tenant) ID and `-client-id` the
  Application (client) ID of the app at Microsoft.

The command signs in at Microsoft and reads the mailbox once, on a preview
too. When Microsoft rejects the secret or the app, or knows no such
mailbox, it exits 1 and saves nothing. When Microsoft does not let the app
read the mailbox yet, it prints a warning and exits 0, and with `-yes` it
connects the mailbox all the same. AlphOne then tries again by itself.

The secret is stored encrypted, so the command needs
`ALPHONE_ENCRYPTION_KEY`, see
[Encryption](/self-hosting/configuration/#encryption). Without the key it
exits 1 and asks Microsoft nothing. A line with no secret, or with an id
that is no UUID, exits 2.

Run it again for the same mailbox to give it a new secret. AlphOne goes on
where it stopped, and tries the mail that failed again. Run it for another
mailbox, and that one replaces the first. The mail stored so far stays.

### email:disconnect

Stops reading the mailbox of a workspace and deletes its client secret.
The stored mail stays:

```sh
alphone email:disconnect 00000000-0000-7000-8000-000000000001 \
  -as you@example.com
```

```text
would disconnect info@example.com, the mail stored so far stays
alphone: dry run, nothing changed, pass -yes to apply
```

With `-yes` it answers
`disconnected info@example.com, the mail stored so far stays`. When some
mail could not be stored, a second line says that the record of it goes
too. A workspace with no connected mailbox exits 1 with
`email:disconnect: the workspace has no connected mailbox`.

### email:status

Says how the mailbox of a workspace is read. It changes nothing, so it
takes neither `-as` nor `-yes`:

```sh
alphone email:status 00000000-0000-7000-8000-000000000001
```

```text
mailbox         info@example.com
aliases         sales@example.com
provider        microsoft
state           connected
last good read  2026-12-30T17:20:04Z
next read       2026-12-30T17:21:04Z
listed          214 mails, 37 name a known contact
set aside       1 mail
  received 2026-11-02T09:00:00Z  temporary_database_error
```

`state` is one of `not connected`, `workspace closed`, `importing`,
`connected`, `waiting` and `needs attention`. The last two add a line
`problem` that says what is wrong. The guide explains each
[state](/email/microsoft-365/#when-the-state-is-not-connected).

#### Mail set aside

AlphOne tries a mail that failed again after a minute or two, then less
often, at most 30 minutes apart. Meanwhile a line `to try again` counts
it. When the tries do not help, AlphOne sets the mail aside and stops
trying. `email:status` lists each such mail by the time it arrived, with
the reason:

| Reason | What failed | When it is set aside |
| --- | --- | --- |
| `provider_error` | Microsoft did not hand the mail over. | Once the mail is older than 30 days. |
| `file_store_error` | AlphOne could not save a file of the mail. | Once the mail is older than 30 days. |
| `temporary_database_error` | The database did not take the mail. | After 6 hours. |
| `permanent_database_error` | The database rejects this mail for good. | At once. |
| `too_slow` | The mail took all the time one read has. | After 3 tries in a row. |
| `interrupted` | AlphOne stopped in the middle of this mail. | After 3 tries in a row. |
| `panic` | A fault in AlphOne. Please [open an issue](https://github.com/gopherium/AlphOne/issues), without the mail itself. | After 3 tries in a row. |

These times and counts are the defaults. `ALPHONE_EMAIL_POLL_BACKOFF_MAX`
sets the 30 minutes, `ALPHONE_EMAIL_SYNC_WINDOW` the 30 days,
`ALPHONE_EMAIL_RETRY_WINDOW` the 6 hours and
`ALPHONE_EMAIL_POLL_ATTEMPTS_MAX` the 3 tries, see
[Email plugin](/self-hosting/configuration/#email-plugin).

The list shows the newest 20. To see more, add `-limit` and a number, such
as `-limit 100`.

Run [`email:connect-microsoft`](#emailconnect-microsoft) again for the
same mailbox to try each failed mail that arrived within
`ALPHONE_EMAIL_SYNC_WINDOW` once more. Bring an older one in by hand, see
[Bring in a mail from Outlook](#bring-in-a-mail-from-outlook).

### email:ingest

Feeds one raw mail, read from its input, into the mailbox of a
workspace, through the same steps that store any mail. Support can bring
in one mail by hand with it, and a test can repeat one. It needs the id
of the workspace and `-as`, and only says what it would answer until you
add `-yes`:

```sh
alphone email:ingest 00000000-0000-7000-8000-000000000001 \
  -as you@example.com < mail.eml
alphone email:ingest 00000000-0000-7000-8000-000000000001 \
  -as you@example.com -yes < mail.eml
```

```text
would answer stored
alphone: dry run, nothing changed, pass -yes to apply
stored
```

The mail comes on the command's input, so on the
[Install](/self-hosting/install/) setup add `-T` after `exec`.

- The workspace is named by its id. An install with one workspace holds
  only the default one, `00000000-0000-7000-8000-000000000001`. An id
  that is no UUID exits 2. An id that names no workspace stores nothing.
  It exits 1 when the line names `-mailbox`, and 2 otherwise, as for any
  workspace with no mailbox.
- `-as` names the acting account, whose role must carry
  `email.manage_mailbox`, which admin carries. Every run applied with
  `-yes` is recorded, and `account:records` lists it.
- `-mailbox` gives the address of the workspace's mailbox, and `-alias`
  its other addresses as a comma list, such as
  `-alias sales@example.com`. With `-yes` they store the mailbox of a
  workspace that holds none. A workspace that already holds one ignores
  both. A workspace with no mailbox, on a line with no `-mailbox`, exits
  2 with
  `email:ingest: the workspace holds no mailbox, name its address with -mailbox`.
- `-received` sets the time the mailbox received the mail, such as
  `2026-11-02T09:00:00Z`. A thread lists its mail by this time. Unset,
  it is the time the command runs, and a time it cannot read exits 2.
- `-sent-copy` marks the mail as a copy read from the Sent folder. The
  mail is then stored as sent by the workspace and linked to the
  contacts it was sent to, Bcc included.
- `-provider-thread` gives the provider's own thread id of the mail, so
  two mails fed with the same id can share a thread.

The command names the mail by a hash of the file and by `-sent-copy`.
The same file fed twice the same way answers `duplicate`. Fed again with
`-sent-copy`, it marks the stored mail as sent by the workspace and links
its Bcc contacts. A mail with no Message-ID that also lacks a From or a
Date is stored a second time instead, as a mail sent by the workspace.
Fed again after an admin deleted the mail, the file answers
`already_deleted` and stores nothing, see
[Deleting mail and freeing space](/email/overview/#deleting-mail-and-freeing-space).
It answers one word:

| Answer | Meaning |
| --- | --- |
| `stored` | A new mail is stored. |
| `stored_headers_only` | A new mail is stored with its headers only, because it was over a limit or too broken to read. |
| `linked` | The mail was already stored, and this copy linked another contact to it. |
| `duplicate` | The mail was already stored, and this copy linked no other contact to it. The copy can still add addresses the stored mail lacks, mark the mail as sent by the workspace under `-sent-copy`, give the mail's thread the `-provider-thread` id it carries, and lead the reply ids and Thread-Index it carries to the mail's thread when no thread holds them yet. |
| `no_known_contact` | The mail names no known contact, so nothing is stored. |
| `headers_only_no_known_contact` | The mail was over a limit or too broken to read, and its headers name no known contact, so nothing is stored. |
| `failed` | The mail is set aside, and this run stores nothing, see [When a mail cannot be stored](/email/overview/#when-a-mail-cannot-be-stored). |
| `workspace_closed` | The workspace is deactivated and `ALPHONE_TENANT_MACHINE_GRACE` has passed, so nothing is stored. |
| `already_deleted` | An admin of the workspace deleted this mail before, so nothing is stored, see [The same mail fed again](/email/overview/#the-same-mail-fed-again). |

Any other failure exits 1 and says why, and feeding the same file again
tries it once more. A mail the command stores raises
`email.message.received` the way any new mail does.

#### Bring in a mail from Outlook

Do this for a mail that `email:status` lists as set aside and that is
older than `ALPHONE_EMAIL_SYNC_WINDOW`, 30 days by default, or for one
from the days under `not read`:

1. Open the shared mailbox in Outlook on the web and find the mail by the
   time it arrived. `email:status` gives that time in UTC.
2. Open its **More actions** menu, the three dots, and choose
   **Download**. Take the `EML` format, because AlphOne does not read
   `MSG`.
3. Copy the file to `/srv/alphone/mail.eml` on the server.
4. Give it to AlphOne. Put the address of an AlphOne admin after `-as` and
   the time the mail arrived after `-received`:

```sh
cd /srv/alphone
docker compose exec -T alphone /alphone email:ingest \
  00000000-0000-7000-8000-000000000001 -as you@example.com \
  -received 2026-11-02T09:00:00Z -yes < mail.eml
```

It answers `stored`. For a mail your team sent, add `-sent-copy` before
`-yes`. A file from Outlook can lack a part of the original mail, so the
mail can show as a thread of its own.

`email:status` still lists the mail as set aside, or the days as not read,
until you disconnect the mailbox. You do not have to do it again.

## Old names

Releases before the command line was rebuilt took other names. The old
`token create` and `token list` spellings still work for now, and print
a notice first, such as
`alphone: "token list" is deprecated, use "token:list"`.

| Before | Now |
| --- | --- |
| `alphone` alone started the server | `alphone serve`. A run with no command lists the commands. |
| `alphone createadmin` | `alphone account:create-admin`. Pass `-role admin`. The old name exits 2. |
| `alphone grantrole` | `alphone account:grant-role`, which also needs `-as` and `-yes`. The old name exits 2. |
| `alphone seed` | `alphone seed -yes`. Without `-yes` it only previews. |
| `alphone token create` | `alphone token:create`. The old spelling still works. |
| `alphone token list` | `alphone token:list`. The old spelling still works. |
| `alphone token revoke` | `alphone token:revoke`, which also needs `-yes`. The old spelling exits 2, so a preview is never mistaken for a revoke. |
