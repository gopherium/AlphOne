---
title: Local development
description: Run the API, the database, and the React frontend on your machine, from clone to first login.
---

This page takes you from a fresh clone to a working login. You will run
three things: a PostgreSQL container, the Go backend, and the Vite dev
server for the frontend.

## Prerequisites

- **Go** 1.26 or newer
- **Node.js** 26 or newer, with **pnpm** 11 (`npm install -g pnpm`)
- **Docker** with the compose plugin

## 1. Clone and start the database

```sh
git clone https://github.com/gopherium/AlphOne.git
cd AlphOne
make db-up
```

`make db-up` starts a PostgreSQL 18 container on port **5433** (not the
default 5432, so it never collides with a local PostgreSQL). The
superuser is `postgres` with password `alphone`. The same container also
backs the Go test suite.

## 2. Configure the environment

Copy the template:

```sh
cp .env.example .env
```

The binary loads `.env` from the working directory at startup, and real
environment variables take precedence over it. The template's
`ALPHONE_DATABASE_URL` already points at the container from step 1, so
there is nothing to edit for a first run.

## 3. Create the first login

The quickest start is the development seeder. One command migrates the
database and fills it with a demo data set:

```sh
make seed
```

It creates two logins on the same password `password1234`. One is an
admin, `admin@example.com`, and one is a member, `maria@example.com`,
so you can see both tiers without making a second account yourself.
It also creates a few contacts, a day of tasks, and WhatsApp
conversations with text, an image, and delivery ticks, so every screen
has something to show.
Running it again is safe, it repairs a half-seeded database instead of
duplicating anything. The credentials are public knowledge: never run
the seeder against a production database.

`make seed` runs `go run ./cmd/alphone seed -yes`. Without `-yes` the
seeder only says what it would store.

When your `.env` sets `ALPHONE_SMTP_HOST`, the seeder exits 1 and stores
nothing. Run `go run ./cmd/alphone seed -yes -allow-mail-relay` when the
relay only delivers to a test inbox. Otherwise comment out every
`ALPHONE_SMTP_` line, not only the host, because AlphOne rejects the
other mail settings without a host. Put them back after seeding.

To create another account instead, use `account:create-admin`. It
prompts for a password on stdin, minimum 12 characters:

```sh
go run ./cmd/alphone account:create-admin \
  -email you@example.com -name "Your Name" -role admin
```

`-role member` creates a member instead. `go run ./cmd/alphone` with no
command lists every command, and [Commands](/self-hosting/commands/)
describes each one.

## 4. Run the backend

```sh
make dev
```

`make dev` starts the database container when it is not running yet and
then runs `go run ./cmd/alphone serve`. Migrations run automatically at
startup, so a fresh database is ready on first boot. The API listens on
`localhost:8080` (change it with `ALPHONE_ADDR`).

The WhatsApp plugin starts with the rest of the app. Without its
`ALPHONE_WHATSAPP_*` variables it runs inert: the screens exist but no
webhook verifies and no message sends. That is fine for everyday
development. To test against a real number, follow
[Meta setup](/whatsapp/meta-setup/) and fill in the `ALPHONE_WHATSAPP_*`
values in your `.env` before starting the backend.

## 5. Run the frontend

In a second terminal, from the repository root:

```sh
pnpm install
pnpm dev
```

`pnpm dev` starts the Vite dev server for the frontend package. It is a
root script for `pnpm --filter @alphone/frontend dev`, which selects
the `@alphone/frontend` package inside the pnpm workspace.

Vite serves the app on [http://localhost:5173](http://localhost:5173) and
proxies every `/api` request to the backend on port 8080 (point it
elsewhere with `ALPHONE_API`). Open it and log in with the admin account
from step 3.

:::note
Always use the `localhost` hostname. The session cookie is `Secure` with
the `__Host-` prefix, and browsers only accept that on HTTPS or on
`localhost`. On a LAN address over plain HTTP the login succeeds but the
cookie is dropped, and you land back on the login screen.
:::

## Serving the built frontend from Go

To exercise the production layout, where the Go binary serves the built
SPA itself:

```sh
make demo
```

That builds the frontend and runs the binary against it, so the whole
app lives on [http://localhost:8080](http://localhost:8080) with no Vite
in front. Use it for manual testing when you want to see exactly what a
release serves. Use `make dev` plus `pnpm dev` when you want hot reload.

## Resetting the database

Manual testing accumulates junk. To get back to the seeded demo data:

```sh
make db-reset
```

That drops every schema AlphOne owns, `core`, `auth`, `gonsole` with the
account command records, `storage` with the files plugins keep, and one
per plugin, then runs `make seed`,
which re-migrates and refills. It destroys every local record, so never
point it at anything you care about. With `ALPHONE_SMTP_HOST` in your
`.env`, the schemas are still dropped but the seed step exits 1. Then
seed as [Create the first login](#3-create-the-first-login) says.

## Working on the n8n integration

AlphOne talks to an automation engine over HTTP with an API token. To
run the whole loop on your machine, start the scratch n8n that ships
behind its own compose profile:

```sh
make n8n        # http://localhost:5678
```

The first visit asks you to create an owner account, which is local to
the container and involves no n8n cloud service.

### Install the AlphOne node

```sh
make n8n-node
```

That installs the published
[`n8n-nodes-alphone`](https://www.npmjs.com/package/n8n-nodes-alphone)
from npm and restarts the container, so you exercise the same package a
user installs rather than a local build. It prints the installed version
when it finishes. Two nodes appear afterwards, **AlphOne** and **AlphOne
Trigger**.

To try an unpublished change instead, run `pnpm dev` in the node
repository, which starts its own n8n with the node linked.

### Connect it

Create an **AlphOne API** credential:

| Field | Value |
| ----- | ----- |
| Base URL | `http://host.docker.internal:8080` |
| API Token | a secret from `alphone token:create -email admin@example.com -name n8n -scope meta:read -scope webhooks:write -scope tasks:write -scope contacts:read`. Without `-scope` it holds every area, and without `-ttl` it lasts ninety days by default, set with `ALPHONE_TOKEN_TTL_DAYS` |

The token is minted for the seeded admin, `admin@example.com`, because
registering a trigger needs the `manage_webhooks` capability and only an
admin holds it. A token for the member `maria@example.com` works for tasks
and contacts, but activating a trigger with it fails with `admin required`.
If you created your own admin instead of seeding, use its address.

Press the test button. It asks AlphOne for its version and should report
success. `localhost` inside the container means the container itself, so
it never reaches AlphOne. See the [automation
guide](/guides/automation/) for the base URL in other layouts.

The backend may listen on loopback only, which is the default. Docker
Desktop forwards loopback to `host.docker.internal`, so it works
unchanged. On Docker Engine for Linux, set `ALPHONE_ADDR=0.0.0.0:8080`
in your `.env` so the container can reach it, and mind that this exposes
the API to your network.

### Let AlphOne deliver to it

The scratch n8n hands out webhook addresses on `http://localhost:5678`,
and AlphOne refuses to deliver to loopback unless you allow it. Add the
entry to your `.env`, where `.env.example` already carries it commented,
and restart the backend:

```ini
ALPHONE_WEBHOOK_ALLOWED_HOSTS=localhost:5678
```

That opens `http://localhost:5678` and nothing else on your machine. See
[Configuration](/self-hosting/configuration/#webhooks) for the format.

### Prove the loop

Activating a workflow that starts with **AlphOne Trigger** is what
registers the webhook: the node asks AlphOne to create a subscription and
stores its id and signing secret. An inactive trigger has no subscription,
so nothing is delivered.

With a workflow active, create a contact in AlphOne and confirm it
arrives. To check from the AlphOne side:

```sh
docker compose exec postgres psql -U postgres -d postgres -c \
  "SELECT event_name, status, attempts, last_error
     FROM core.webhook_deliveries ORDER BY created_at DESC LIMIT 5"
```

A row reading `delivered` with `attempts = 1` means the whole chain
worked. A row stuck `pending` with `subscriber answered 404` means the
subscription outlived its workflow, which happens when a workflow is
deleted without being deactivated first. List them with the `webhooks`
query and remove the stale one with `deleteWebhook`, otherwise it retries
for a day. A row stuck `pending` with a `last_error` naming
`webhook: address refused` means the `localhost:5678` entry above is missing.

## Running the checks

The repository gates every change on tests and linters:

```sh
make test          # Go tests, needs the database from make db-up
make lint          # golangci-lint plus the docblock linter
cd frontend && pnpm run cover   # frontend tests with 100% coverage thresholds
```

The storage tests also run against a real S3 store. `make test-s3`
starts Garage on `127.0.0.1:3900` from the `s3` profile of
`compose.yaml`, makes the bucket and the key the tests use, and runs the
storage tests built with the `s3` tag. It runs them in short mode with
the S3 settings the Makefile sets, so the storage tests that need the
database skip. `make s3-down` removes Garage again. To run them by hand,
start Garage with `make s3-up` and add `-tags s3` to `go test`. A run by
hand reads the `ALPHONE_TEST_S3_*` settings listed in `.env.example`
from the environment or `.env`, and fails at once when one is missing.

End-to-end tests drive a real browser against a real server. `make e2e`
rebuilds the isolated database, creates its admin account, and runs
Playwright, so every run starts from the same state. `make e2e-serve`
runs the server against that database on its own, for driving the app
by hand.

The core specs live in `test/e2e/tests`. A plugin keeps its own
`.spec.ts` files in `plugins/<id>/e2e`, and Playwright runs them as a
project of their own named `plugins`. They import the shared helpers
from `test/e2e`, such as `../../../test/e2e/graph`. A plugin that needs
settings in the test server lists them in `plugins/<id>/e2e.env`, one
`KEY=value` per line, and `make e2e-serve` loads every such file. Those
values are fixed test values, never real credentials.

## Load tests

A load test sends many requests at once. It measures how fast the
server answers and how many answers fail. The tests use
[k6](https://grafana.com/docs/k6/latest/). The Makefile runs a pinned k6
version with `go run`, so there is nothing to install.

The tests run against a load server of their own, on its own database,
so they never touch your development data:

```sh
make load-reset   # new alphone_load database, an admin and a token in test/load/.token
make load-serve   # the load server on 127.0.0.1:8090, leave it running
make load-seed    # in a second terminal: 2,000 contacts with one task each
make load         # every load test, 20 users for 2 minutes each
```

`make load AREA=mixes` runs the tests of one folder, and
`make load TEST=mixes/daily-work` runs one test. A test fails when more
than 1% of its operations fail. An answer with a status other than 200
counts as failed, and so does a 200 answer that carries GraphQL errors.
A fixed pace also fails when more than 1% of the operations it planned
never start, which happens when every user is still waiting for an
answer. Each run writes its summary to `test/load/results`, named after
the commit and the time, so you can compare runs.

These settings change a run, for example `make load LOAD_USERS=40`:

| Setting | Default | What it sets |
| --- | --- | --- |
| `LOAD_PROFILE` | `waiting-users` | `waiting-users` sends again once each answer comes back. `fixed-pace` starts operations at a set rate, whether or not the server keeps up. |
| `LOAD_USERS` | `20` | The users, or the users ready at the start of a fixed pace. |
| `LOAD_DURATION` | `2m` | How long each test runs. |
| `LOAD_RATE` | `50` | Operations a second in a fixed pace. |
| `LOAD_MAX_USERS` | `100` | The most users a fixed pace may start. |
| `LOAD_MAX_ERROR_RATE` | `0.01` | The share of operations that may fail, and in a fixed pace the share that may never start. |
| `LOAD_SETUP_TIMEOUT` | `2m` | The time a test's setup may take. |
| `LOAD_SAMPLE_SIZE` | `200` | The seeded contacts a test reads and searches, read page by page. |
| `LOAD_SEED_CONTACTS` | `2000` | The contacts `make load-seed` creates. |
| `LOAD_SEED_USERS` | `10` | The users the seed sends with. |
| `LOAD_SEED_DAYS` | `30` | The days from today the seeded tasks are due over. |
| `LOAD_SEED_MAX_DURATION` | `10m` | The time the seed may take. |

The load server lets each user run 1000 operations at once
(`LOAD_OPERATIONS_PER_USER`). It sends mail only to a local port where
nothing listens.

To add a test, add one file under `test/load/tests/<area>/`. It picks
operations from `test/load/lib/operations.ts` and its load shape from
`test/load/lib/profiles.ts`, as `tests/mixes/daily-work.ts` does. A new
operation is one more entry in `operations.ts`. k6 runs TypeScript
without checking its types, so run
`pnpm --filter @alphone/load typecheck` after a change.
