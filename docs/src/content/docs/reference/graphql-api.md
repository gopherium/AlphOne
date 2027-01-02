---
title: GraphQL API
description: The endpoint, how to authenticate, and how reads, writes, paging and errors work.
---

AlphOne serves one GraphQL API. Everything the interface does goes through it,
so anything the app can do, your program can do.

```text
POST https://your-domain/api/graphql
Content-Type: application/json
```

Send `{"query": "...", "variables": {...}}` and read `data` and `errors` back.

An AI agent can read AlphOne without writing queries, see
[AI agents](/guides/agents/).

## Authenticating

Two credentials work, and every operation needs one.

**An API token**, for programs. Create one on the AlphOne host and send it as a
bearer token:

```sh
alphone token:create -email you@example.com -name "my integration"
```

```text
Authorization: Bearer a1_...
```

A token acts as the user who created it, and never reaches further than that
user does. See [Roles](#roles) for what a role may do. Work it creates
records `token:<name>` in `originSource`, so automated work stays
distinguishable from typed work.

A token narrows that authority twice over. Each `-scope` grants one area
and whether the token may write there, and an operation touching an area
the token does not hold is refused with code `UNAUTHORIZED` naming the
scope it needed. Without `-scope` the token holds every area. A token
minted with `alphone token:create` also expires, after
`ALPHONE_TOKEN_TTL_DAYS` days, ninety by default, unless `-ttl` says
otherwise. `apiTokenCreate` without `ttlDays` mints one that never
expires. An expired token is refused as `invalid token`. Tokens that
predate scopes keep full authority and no expiry until you replace them,
so run `alphone token:list -all` to see which ones those are.

Token management is the one thing a token can never do, whatever its
scopes. `apiTokens`, `apiTokenCreate` and `apiTokenRevoke` require a
session, so a leaked token cannot mint its own replacement.

A scope grants an entry point and everything that entry point reaches.
The check runs on the fields an operation starts from, not on every
field it walks through, so `contacts:read` reads a contact's open tasks
through `contact { tasks { ... } }` without holding `tasks:read`. Grant
the narrowest set of entry points an integration needs, and read a
scope as the doorway it opens rather than a fence around one table.

Mail has a doorway of its own, the `email` area. No contact field leads
to mail, so `contacts:read` reads no mail. A token holding only
`email:read` reads mail and nothing else, and a mail names its contacts
by id only. See [Reading mail through the API](/email/overview/#reading-mail-through-the-api).
Deleting mail needs `email:write` and an admin's role, see
[Deleting mail and freeing space](/email/overview/#deleting-mail-and-freeing-space).

**A session cookie**, for browsers. Call `login` and the reply sets it.
Send the address and the password as variables, because a query before sign
in holds at most 1024 bytes and a long password written into it is refused:

```graphql
mutation Login($email: String!, $password: String!) {
  login(email: $email, password: $password) {
    me { id email name }
  }
}
```

```json
{ "email": "admin@example.com", "password": "password1234" }
```

The reply:

```json
{
  "data": {
    "login": {
      "me": {
        "id": "019fdd4b-b6a3-710d-85dd-b597d7a9b453",
        "email": "admin@example.com",
        "name": "Admin"
      }
    }
  }
}
```

An anonymous caller may run only the `login`, `acceptInvite`,
`requestPasswordReset` and `resetPassword` mutations and the `locale` and
`legalLinks` queries. Anything else answers `UNAUTHENTICATED` with HTTP 200, because a GraphQL
error is not an HTTP error:

```json
{
  "errors": [
    { "message": "authentication required", "extensions": { "code": "UNAUTHENTICATED" } }
  ],
  "data": null
}
```

Always read `errors`. A 200 does not mean it worked.

## Roles

An account holds one role, and the role decides what the account may do. A stock
deployment names two. An admin manages users and webhooks, and deletes stored
mail. A member works the
product, which is contacts, tasks, and whatever your plugins add. A plugin may
declare roles of its own, so do not assume the list stops at two.

An account can also hold no role at all, which happens to accounts made before
roles existed. `me` answers an empty `role` and an empty `capabilities` for it.
Such an account still signs in, still reads `me` and `logout`, and still works
every field that names no capability, which today is most of the product. What
it cannot reach is the fields a capability guards, which today are user
management, creating webhooks and deleting stored mail. Give it a role and it
gains whatever that role holds.

What a role may do is a set of named capabilities. `me` answers the ones the
calling account holds, so a client asks what it may do rather than guessing from
the role's name:

```graphql
query { me { role capabilities grantable } }
```

`capabilities` names what the account may do. `grantable` names the roles it may
give another account, which is every role whose capabilities it already holds
itself. An admin cannot grant a role that reaches further than its own.

Four operations need the `manage_users` capability: `invite`, `resendInvite`,
`setUserDisabled` and `setUserRole`. An account without it is refused:

```json
{
  "errors": [
    {
      "message": "admin required",
      "extensions": {
        "code": "UNAUTHORIZED",
        "scope": "users:write",
        "capability": "manage_users",
        "reason": "capability_missing",
        "meta": { "scope": "users:write", "capability": "manage_users" }
      }
    }
  ],
  "data": null
}
```

`createWebhook` needs the `manage_webhooks` capability, which the admin role
holds in a stock install. An account without it is refused the same way, with
`scope` naming `webhooks:write` and `capability` naming `manage_webhooks`. The
same capability widens `webhooks` and `deleteWebhook`. A holder lists and
revokes every webhook of its workspace, and any other account only the ones it
created, see [webhooks](/reference/webhooks/#managing-subscriptions).

`emailDeleteMessages` needs the `email.delete_messages` capability, and
`emailDeleteFiles` needs `email.delete_files`. The email plugin gives both to
admin. An account without one is rejected the same way, with `scope` naming
`email:write` and `capability` naming the one it lacks, see
[Deleting mail and freeing space](/email/overview/#deleting-mail-and-freeing-space).

The message reads `admin required` whichever capability was missing, because it
has said that since before capabilities existed and clients match on it. Read
`capability` rather than the message to learn what the account's role actually
fell short of. Holding the admin role is not what the field asks for, holding
that capability is, and a plugin-declared role holding it passes just as well.

The `scope` extension still names what the field wanted, so a caller always
learns which area an operation acts in. An operation refused over a token's
scopes carries no `capability`, so the two halves stay distinguishable. Minting a wider token
does not help here. A token cannot carry more authority than the user it acts
as.

Listing users stays open to members. A member sees who its colleagues are,
which is what assigning a task to one of them needs.

Nobody changes its own role, and nobody disables its own account. Both are
refused with code `VALIDATION` and the messages `you cannot change your own
role` and `you cannot disable your own account`.

Touching an account whose role carries a capability the caller's role lacks is
refused the same way, with `you are not allowed to edit this user` and the
reason `user_not_editable`. Writing a role that carries a capability the
caller's role lacks is refused with `you are not allowed to give users that
role` and the reason `role_not_grantable`. A write that does both answers
`user_not_editable`. So an admin can neither grant a role reaching further than
admin nor demote or disable an account already holding one, whether that role
came with the product or with a plugin.

A write that would leave no enabled account able to manage users is refused with
`the last admin cannot be unseated`.

An account that holds no role, or one nothing declares any more, such as one a
removed plugin declared, can still be disabled or given a role.
`setUserDisabled` refuses to enable it with `you are not allowed to give users
that role` and the reason `role_not_grantable`. Give it a declared role with
`setUserRole` first, then enable it.

`users` marks each account with `withinReach`, true when the caller holds
`manage_users` and its role reaches that account by the rules above. A caller
without `manage_users` sees it false on every account. It is also false on an
account whose declared role carries a capability the caller's role lacks, and
true on one holding no role or a role nothing declares. A screen reads it to
leave out a role change or a disable the server would refuse. Enabling an
account also needs its role among the ones `grantable` names. The caller's own
account reads true too, and the rules above still refuse a change to it.

```graphql
query { users { id email role withinReach } }
```

`setUserRole` and `setUserDisabled` write only if the account still holds the
role they checked. If someone changed that role in between, nothing is written
and the write is refused with code `CONFLICT`, the message `role changed` and
the reason `role_changed`. Sending it again checks the new role.

`invite` takes an optional `role`. Leaving it out starts the account as a
`member`.

`resendInvite` answers as delivered and sends nothing for an unknown
address, an account in another workspace, or an account whose role carries
a capability the caller's role lacks. `invite` on an address that already
has such an account answers the same.

`invite` and `resendInvite` each count toward their own limits, one for the
calling account and one for its workspace, see
[Invitations and password resets](/self-hosting/configuration/#invitations-and-password-resets).
`invite` counts once, also when it sends the link again to an address that
already has an account. A call past a limit is rejected before anything is
written or mailed, with code `RATE_LIMITED`, the reason
`invitation_limit_reached` and `retryAfter` in seconds. Past the limit the
answer is the same for every address.

### Roles and scopes together

A role narrows the user. A scope narrows what a token carries of that user's
authority. An operation runs only when both allow it.

| The caller | What it holds | Reaching `invite` |
| ---------- | ------------- | ----------------- |
| An admin's session | the capability, and no token to narrow it | yes |
| An admin's token scoped `users:write` | both | yes |
| An admin's token scoped `contacts:read` | the capability but not the scope | no, `scope required: users:write` |
| A member's token scoped `*` | the scope but not the capability | no, `admin required` |

The token is checked first. A caller holding neither is told about the scope,
because that is the half it can fix on its own.

## Locale

AlphOne answers each reader in one locale. `locale` resolves it: the signed-in
account's stored choice wins, else the closest match to the `Accept-Language`
header, else `en-US`. The query is open to anonymous callers, so a login screen
can ask before anyone signs in.

```graphql
query { locale }
```

`supportedLocales` lists every locale AlphOne serves, the default first, so a
screen can offer the choice without hardcoding the list.

`setLocale` stores the calling account's choice and answers it back. It takes
a locale from the supported list and refuses anything else with the reason
`locale_unknown`, naming the list in `meta.supported`.

```graphql
mutation { setLocale(locale: "es-ES") }
```

## Scalars

| Scalar | Format | Example |
| ------ | ------ | ------- |
| `UUID` | RFC 4122 text | `0198d000-0000-7000-8000-000000000001` |
| `DateTime` | RFC 3339 in UTC | `2026-08-09T16:21:31Z` |
| `Date` | calendar day, no time | `2026-08-06` |
| `LocalTime` | wall clock time of day as `HH:MM`, from `00:00` to `23:59`, no time zone | `09:30` |
| `Upload` | multipart file part | see uploads below |

## Paging

Lists that can grow are connections. You ask for `first` and walk with `after`.

```graphql
query($before: Date!, $first: Int!, $after: String) {
  tasks(dueBefore: $before, status: "all", first: $first, after: $after) {
    edges {
      cursor
      node { id title dueOn dueTime status }
    }
    pageInfo { hasNextPage endCursor }
  }
}
```

```json
{
  "data": {
    "tasks": {
      "edges": [
        {
          "cursor": "eyJyYW5rIjowLCJkdWVfb24iOiIyMDI2LTA4LTA2IiwiY2xvY2siOiIwOTozMCIsImlkIjoiMDE5OGQwMDAtMDAwMC03MDAwLTgwMDAtMDAwMDAwMDAwMDAxIn0",
          "node": {
            "id": "0198d000-0000-7000-8000-000000000001",
            "title": "Chase the overdue invoice",
            "dueOn": "2026-08-06",
            "dueTime": "09:30",
            "status": "open"
          }
        }
      ],
      "pageInfo": {
        "hasNextPage": true,
        "endCursor": "eyJyYW5rIjowLCJkdWVfb24iOiIyMDI2LTA4LTA2IiwiY2xvY2siOiIwOTozMCIsImlkIjoiMDE5OGQwMDAtMDAwMC03MDAwLTgwMDAtMDAwMDAwMDAwMDAxIn0"
      }
    }
  }
}
```

Pass `endCursor` back as `after` for the next page, and stop when
`hasNextPage` is false. Treat a cursor as opaque, it is only meaningful to the
field that issued it. `first` accepts 1 to 200 and defaults to 50. The operator
can move both numbers with `ALPHONE_GRAPH_PAGE_SIZE` and
`ALPHONE_GRAPH_PAGE_CAP`, and a size outside them answers
`first_out_of_range` naming the range.

Listing tasks takes exactly one of `date`, `dueBefore` or `contactId`. Sending
none or two answers `VALIDATION`. Open tasks come with the higher priority
first, then by due date, then by time of day, then in the order they were
created. A task with no time comes after the timed tasks of its priority and
day. Done tasks keep due date and creation order, whatever their time.

With `status: "all"`, raised open tasks come first. Every other task follows by
due date, done ones included. Within one day, the normal open tasks with a time
come first, by time of day. Then come the normal open tasks with no time and
the done tasks together, in the order they were created.

### Pages with a total

A screen that numbers its pages reads `contactPage` instead of `contacts`. It
answers one page of contacts, how many contacts match in all, and the size of
the page.

```graphql
query($q: String, $offset: Int) {
  contactPage(
    q: $q
    channels: ["whatsapp"]
    orderBy: CREATED_AT
    order: DESC
    limit: 20
    offset: $offset
  ) {
    items { id name createdAt identities { channel } }
    total
    limit
  }
}
```

```json
{
  "data": {
    "contactPage": {
      "items": [
        {
          "id": "0198d000-0000-7000-8000-000000000002",
          "name": "Maria Perez",
          "createdAt": "2026-09-30T09:00:00Z",
          "identities": [{ "channel": "whatsapp" }]
        }
      ],
      "total": 1,
      "limit": 20
    }
  }
}
```

`q` searches the way `contacts` does, by name, by identity name and by the
digits of an identifier. `channels` keeps the contacts reachable on any of the
channels it names. `orderBy` takes `NAME` or `CREATED_AT`, `order` takes `ASC`
or `DESC`, and together they default to the name from A to Z. `limit` follows
the same range as `first`. `offset` skips that many contacts, so the next page
starts at `offset` plus `limit`, and the last page is the one where that sum
reaches `total`. The identities of every contact on a page load in one read.

## Admin settings

`adminSettings` answers the settings the admin screens read once as the admin
opens and again after each sign-in.

```graphql
query {
  adminSettings {
    toastMilliseconds toastActionMilliseconds dialogWriteTimeoutMilliseconds
    listPageSizes listPageSize contactPageCap formatLocale
  }
}
```

| Field | What it holds | Set with |
| ----- | ------------- | -------- |
| `toastMilliseconds` | How long a confirmation toast with no button stays, 6000 by default | `ALPHONE_TOAST_DURATION` |
| `toastActionMilliseconds` | How long a confirmation toast with a button stays, 10000 by default | `ALPHONE_TOAST_ACTION_DURATION` |
| `dialogWriteTimeoutMilliseconds` | How long a dialog waits on a save before it counts the save as failed, 60000 by default | `ALPHONE_DIALOG_WRITE_TIMEOUT` |
| `listPageSizes` | The page sizes a list offers, 10, 20, 50 and 100 by default | `ALPHONE_LIST_PAGE_SIZES` |
| `listPageSize` | The page size a list opens on, a repeater's first page, and each page of a mail thread and of a contact's mail, 20 by default | `ALPHONE_LIST_PAGE_SIZE` |
| `contactPageCap` | The most contacts one `contactPage` answers, 200 by default | `ALPHONE_GRAPH_PAGE_CAP` |
| `formatLocale` | The locale the screens write dates, times, numbers and money in, `es-ES` by default | `ALPHONE_FORMAT_LOCALE` |

Dates in the data stay ISO 8601, such as `2026-09-30`, in every query,
mutation and event.

## Hidden plugins

`hiddenPlugins` answers the ids of the plugins that hide their screens in the
caller's workspace. The admin reads it once as it opens and again after each
sign-in, and leaves out the sidebar rows and the contact panels of each plugin
it names. The email plugin is named while the workspace holds no mailbox.

```graphql
query {
  hiddenPlugins
}
```

```json
{ "data": { "hiddenPlugins": ["email"] } }
```

An empty list means every plugin shows its screens. A plugin whose answer
fails, or comes after `ALPHONE_PLUGIN_SCREENS_BUDGET`, is left out of the list,
so its screens stay shown, see
[Plugin hooks](/self-hosting/configuration/#plugin-hooks). Any signed-in caller
may read it. A token minted with scopes needs `meta:read`. A caller who is not
signed in gets the `UNAUTHENTICATED` error. A plugin hides its screens as
[Hiding your screens in a workspace](/extending/screens/#hiding-your-screens-in-a-workspace)
describes.

## Legal links

`legalLinks` answers the addresses of the install's legal pages, which the
sign-in screens show as links. The query is open to anonymous callers, since
those screens come before anyone signs in.

```graphql
query {
  legalLinks {
    privacyUrl termsUrl
  }
}
```

| Field | What it holds | Set with |
| ----- | ------------- | -------- |
| `privacyUrl` | The address of the privacy policy, `null` when unset | `ALPHONE_PRIVACY_URL` |
| `termsUrl` | The address of the terms of service, `null` when unset | `ALPHONE_TERMS_URL` |

## Writing

```graphql
mutation($input: CreateTaskInput!) {
  createTask(input: $input) {
    replay
    task { id title dueOn dueTime status }
  }
}
```

```json
{
  "input": {
    "title": "Read the reference",
    "dueOn": "2026-08-10",
    "dueTime": "11:00"
  }
}
```

```json
{
  "data": {
    "createTask": {
      "replay": false,
      "task": {
        "id": "019fe75e-4cc1-715f-8a50-dfeff9695b98",
        "title": "Read the reference",
        "dueOn": "2026-08-10",
        "dueTime": "11:00",
        "status": "open"
      }
    }
  }
}
```

`dueTime` is optional. Leave it out, or send `null`, for a task with no time,
and the task answers `dueTime: null`. A time with seconds, such as `11:00:30`,
or one outside `00:00` to `23:59`, such as `24:00`, is refused with the code
`VALIDATION` and the reason `value_malformed`.

`updateTask` changes only the fields you send. A field you leave out keeps its
value, and so does a field you send as `null`. `dueTime` is the one exception,
`dueTime: null` clears the time. Leaving `dueTime` out keeps it, so moving a
task to another day with `dueOn` alone keeps its time.

```graphql
mutation($id: UUID!) {
  updateTask(id: $id, input: { dueTime: null }) { id dueOn dueTime }
}
```

Give `CreateTaskInput` an `originEventId` and the creation becomes repeatable.
A second create with the same origin returns the task already stored and
`replay: true`, rather than a duplicate. The replay answers the task as it is
stored now, its time included, and ignores the `dueTime` the second create
names.

## Errors

Every error carries a `code` in its `extensions`.

| Code | Meaning |
| ---- | ------- |
| `UNAUTHENTICATED` | No usable credential, or the operation is not `login` |
| `UNAUTHORIZED` | The caller does not reach the field. `scope required` means the token lacks the scope `scope` names, `admin required` means the account's role holds no capability the field needs |
| `VALIDATION` | The input was refused. `message` names the field or rule |
| `NOT_FOUND` | The id names nothing |
| `CONFLICT` | The write clashes with what is stored, such as an identity another contact holds, a full list, an account whose role changed after the check, or a mail too young to delete. For an identity, `ownerContactId` names the owner |
| `RATE_LIMITED` | Too many attempts, or too many invitations or resends. `retryAfter` is in seconds |
| `COMPLEXITY_LIMIT_EXCEEDED` | The query asks for too much, see limits below |
| `INTERNAL` | AlphOne failed. The message is deliberately bare |

A refused input looks like this:

```json
{
  "errors": [
    {
      "message": "contact: empty name",
      "path": ["createContact"],
      "extensions": { "code": "VALIDATION", "reason": "contact_name_required" }
    }
  ],
  "data": null
}
```

`path` names the field that failed, which matters when one operation asks for
several.

One refusal never reaches the graph. A write a browser sends from a page at
another origin is refused before GraphQL reads it, with HTTP 403 and a plain
JSON body rather than an `errors` list. A program sending a token without
browser headers never meets it. See
[cross-origin writes](/self-hosting/configuration/#cross-origin-writes).

```json
{ "error": "cross-origin request refused", "code": "request_cross_origin" }
```

### Reasons

Beside the coarse `code`, a refused operation names a `reason`, a short fixed
name for the exact condition, and `meta`, the values its message mentions. A
client should match on `reason` and read `meta`, never parse the message. The
message can be reworded, a reason never is. An `INTERNAL` error names no
reason, its message and shape are deliberately bare.

```json
{
  "errors": [
    {
      "message": "graph: first must be between 1 and 200",
      "extensions": {
        "code": "VALIDATION",
        "reason": "first_out_of_range",
        "meta": { "min": 1, "max": 200 }
      }
    }
  ],
  "data": null
}
```

The reasons the core answers with:

| Reason | Meta | When |
| ------ | ---- | ---- |
| `authentication_required` | | no usable credential |
| `credentials_invalid` | | a login that did not match |
| `rate_limited` | `retryAfter` | too many attempts |
| `invitation_limit_reached` | `retryAfter` | the account or its workspace made all the invitations or resends its [limit](/self-hosting/configuration/#invitations-and-password-resets) allows |
| `scope_missing` | `scope` | the token lacks the area |
| `capability_missing` | `scope`, `capability` | the role lacks the capability |
| `contact_name_required` | | a contact needs a name |
| `identity_channel_required` | | an identity needs a channel |
| `identity_identifier_required` | | an identity needs an identifier |
| `identity_taken` | `ownerContactId` | the identity belongs to another contact |
| `channel_not_writable` | | the channel accepts no writes |
| `identity_not_found` | | the id names no identity |
| `contact_not_found` | | the id names no contact |
| `task_title_required` | | a task needs a title |
| `task_priority_unknown` | | the priority is not one AlphOne knows |
| `task_status_unknown` | | the status is not one AlphOne knows |
| `task_filter_choice_required` | | tasks take exactly one filter |
| `task_not_found` | | the id names no task |
| `origin_source_required` | | an origin event needs a source |
| `event_unknown` | | the event name is not one AlphOne knows |
| `webhook_url_invalid` | | the webhook URL does not parse |
| `webhook_url_internal` | | the webhook URL is an internal IP address the operator has not allowed, see [webhooks](/reference/webhooks/#internal-addresses) |
| `webhook_events_required` | | a webhook needs at least one event |
| `webhook_not_found` | | the id names no webhook |
| `first_out_of_range` | `min`, `max` | the page size is outside the range |
| `repeated_field` | `field` | the query asks the same field with the same arguments under two names, see [one name for each field](#one-name-for-each-field) |
| `locale_unknown` | `supported` | the locale is not one AlphOne serves |
| `cursor_malformed` | | the cursor is not one a field issued |
| `value_malformed` | | a scalar did not parse |
| `token_name_required` | | a token needs a name |
| `token_not_found` | | the id names no token |
| `scope_malformed` | | a scope is area colon access |
| `scopes_required` | | a scoped token needs at least one |
| `area_unknown` | | the area is not one the schema declares |
| `lifetime_negative` | | a lifetime is zero or more days |
| `lifetime_too_long` | `maxDays` | the lifetime is past the cap |
| `email_invalid` | | the address does not parse |
| `email_taken` | | the address belongs to another account |
| `name_required` | | an account needs a name |
| `name_too_long` | `max` | the name is past the cap |
| `password_too_short` | `min` | the password is under the floor |
| `password_too_long` | `max` | the password is past the cap |
| `user_not_found` | | the id names no account |
| `self_disable_refused` | | nobody disables its own account |
| `self_role_refused` | | nobody changes its own role |
| `last_privileged_refused` | | the last account able to manage users stays |
| `user_not_editable` | | the account holds a role carrying more than the caller's |
| `role_not_grantable` | | the role holds more than the caller does, or the account being enabled holds no role or one nothing declares |
| `role_unknown` | `field` | nothing declares the role |
| `role_changed` | | someone changed the account's role between the check and the write, and nothing was written |

The stock plugins add their own:

| Reason | Meta | When |
| ------ | ---- | ---- |
| `field_name_malformed` | | a field name is camelCase |
| `field_label_required` | | a field needs a label |
| `field_label_too_long` | | the label is past the cap |
| `field_kind_unknown` | | the kind is not one the plugin knows |
| `field_name_reserved` | | the name is one `reservedFieldNames` lists |
| `field_sub_fields_required` | | a repeater needs at least one sub field |
| `field_sub_fields_unexpected` | | only a repeater holds sub fields |
| `field_sub_field_nested` | | a sub field cannot be a repeater |
| `field_sub_field_name_invalid` | | a sub field name is camelCase |
| `field_sub_field_name_taken` | | two sub fields of one repeater share a name |
| `field_sub_field_name_reserved` | | a sub field is named `id`, which holds each entry's own id |
| `field_name_taken` | | another definition holds the name |
| `field_kind_locked` | | an archived definition pins the kind and sub fields |
| `field_not_found` | | the id names no live definition |
| `field_order_incomplete` | | the ids are not exactly the live definitions, each named once |
| `field_unknown` | | no live definition or sub field holds the name |
| `value_kind_mismatch` | | the value does not match the declared kind |
| `values_not_an_object` | | values arrive as an object of names |
| `field_not_a_repeater` | | the field keeps no list of entries |
| `field_entry_empty` | | every cell of the entry is blank |
| `field_entry_not_found` | | the id names no entry in that field of the contact |
| `field_entries_full` | `max` | the list already holds the [most entries](/self-hosting/configuration/#fields-plugin) it may |
| `field_repeater_entries_only` | | a repeater takes its entries one at a time, never through `writeContactFields` |
| `message_content_required` | | a message needs text |
| `conversation_not_found` | | the id names no conversation |
| `upstream_failed` | | the messaging platform did not accept |
| `number_removed` | | the number the conversation came in on is no longer connected |
| `channel_number_taken` | | another workspace holds the number, and the answer never names that workspace |
| `bodies_per_request_exceeded` | `max` | one request asks for the body of more mails than [`ALPHONE_EMAIL_BODIES_PER_REQUEST`](/self-hosting/configuration/#email-plugin) allows |
| `lists_per_request_exceeded` | `max` | one request asks for more `participants` and `attachments` lists than [`ALPHONE_EMAIL_LISTS_PER_REQUEST`](/self-hosting/configuration/#email-plugin) allows, the files of each mail `largestMessages` lists among them |
| `thread_not_found` | | the workspace holds no such thread |
| `message_not_found` | | the workspace, or the thread named, holds no such mail |
| `attachment_not_found` | | the mail holds no such attachment |
| `inside_sync_window` | `window` | a mail a mailbox sync brought in is younger than [`ALPHONE_EMAIL_SYNC_WINDOW`](/self-hosting/configuration/#email-plugin), so it cannot be deleted yet. `window` names it, such as `720h0m0s` |
| `nothing_to_delete` | | a files delete names no attachment and not the original |
| `import_not_found` | | the id names no import |
| `file_too_large` | `maxBytes` | the upload is past the cap |
| `file_unreadable` | | the file is not a CSV or spreadsheet AlphOne reads |
| `mapping_invalid` | | the mapping does not fit the columns |
| `mapping_required` | | committing needs a mapping first |
| `mapping_locked` | | the import no longer accepts a mapping |
| `already_committed` | | the import was committed before |

A plugin you install may add more, each documented by the plugin.

### Import row reasons

Each staged row of an import answers a `reason`. It is null for a row that
needs none, or an object holding a stable `code` and a `meta` object with the
values the reason names. A client matches on the code and builds its own
sentence from `meta`, and never parses a sentence. The AlphOne screens show
each code in the reader's language.

| Code | Meta | When |
| ---- | ---- | ---- |
| `row_cell_count_mismatch` | `cells`, `columns` | the row holds more or fewer cells than the header lists. The row still imports |
| `row_quote_misplaced` | `line` | a quote mark sits out of place on that line of the file, so the row was left empty |
| `row_malformed` | | AlphOne could not read the row, so it was left empty |
| `row_incomplete` | | the row has no name or no address |
| `contact_details_invalid` | | the row holds a name or an address AlphOne cannot use |
| `identity_taken` | | another contact already holds an address of the row |
| `identity_taken_by` | `ownerName` | the named contact already holds an address of the row. The row's `contactId` points at that contact |
| `value_kind_mismatch` | `field`, `kind` | a cell does not fit the kind its field declares |
| `field_unknown` | `fields` | the row fills fields that no longer exist |
| `field_text_refused` | | a field did not accept a cell and named no reason AlphOne reads |
| `legacy_text` | `text` | a reason stored before reasons were codes, kept as it was written |

## Limits

| Limit | Value |
| ----- | ----- |
| Query complexity | 2500 per operation |
| Concurrent operations | 20 per user |
| Concurrent subscriptions | 5 per user |
| Operation deadline | 60 seconds |
| JSON body | 1 MiB |
| Multipart body | 6 MiB |
| Body before sign in | 16 KiB, JSON only |
| Query before sign in | 64 tokens and 1024 bytes |
| Answer before sign in | 16 KiB |
| Concurrent operations before sign in | 5 per client address, 20 in all |

Before sign in, a request's body is read in full and checked before it takes
a slot, so a slow body never holds one. Its answer is held in memory and its
slot freed before the answer is sent, so a slow reader never holds one either.
A request past the body, query or answer limit before sign in gets the
`UNAUTHENTICATED` error, and one past the concurrent limit gets HTTP 429. A
signed in caller takes its slot first and sends its body inside it. Each write
of an answer gets the operation deadline, or the stream lifetime for a
subscription, to reach the caller, and one the caller does not read in time
ends the connection.

Every value but the query complexity is the default of a setting the
operator can change, see [Graph limits](/self-hosting/configuration/#graph-limits).

Complexity prices a page as the number of rows asked for times the cost of one
row, so a wide selection over a large page is what trips it. A list read that
names no size is priced at `ALPHONE_GRAPH_PAGE_SIZE` rows. The plugin lists are
priced the same way, such as `whatsAppConversations` and the `rows` and
`contacts` of an import:

```json
{
  "errors": [
    {
      "message": "operation has complexity 2800, which exceeds the limit of 2500",
      "extensions": { "code": "COMPLEXITY_LIMIT_EXCEEDED" }
    }
  ],
  "data": null
}
```

Ask for fewer rows or fewer fields. Over a budget, AlphOne answers HTTP 429
with a `Retry-After` header.

### One name for each field

A query asks for each field under one name. An alias or a fragment can give a
field a second name in the same selection, and a query that asks the same
field with the same arguments under two names is rejected before anything
runs. The error has the code `VALIDATION` and the reason `repeated_field`, and
`meta.field` names the field as `Type.field`:

```graphql
{
  contact(id: "0198c000-0000-7000-8000-000000000001") {
    name
    fullName: name
  }
}
```

```json
{
  "errors": [
    {
      "message": "graph: the field Contact.name is asked under the names name and fullName",
      "extensions": {
        "code": "VALIDATION",
        "reason": "repeated_field",
        "meta": { "field": "Contact.name" }
      }
    }
  ],
  "data": null
}
```

Ask for the field once. Two names are fine when the arguments differ, such as
`first: contact(id: ...)` and `second: contact(id: ...)` with two ids. A
variable counts as the value it holds, so `$id` and the same id written out are
one argument. A single value for a list counts as a list of that one value, and
`null` counts as leaving out an argument that has no default. A UUID counts as
the id it names in any spelling the API accepts, such as upper case or without
hyphens. A number sent as a string counts as that number, and a number sent for
a string counts as its digits. Inside an input object, a member set to `null`
counts as leaving it out, except `dueTime` of `UpdateTaskInput`, where `null`
clears the time. Two uploads count as one value when their name, type and bytes
all match. A field left out with `@skip` or `@include` does not count, and the
same name written twice is one field, since GraphQL merges it.

## Subscriptions

Subscriptions arrive over Server-Sent Events on the same endpoint. Send
`Accept: text/event-stream` and no JSON accept type, or you get a JSON answer
instead of a stream.

```graphql
subscription {
  coreEvent
}
```

`coreEvent` streams the names of events you may see. Task events reach only
their assignee. A stream is closed after 5 minutes, so reconnect and refresh.

## Uploads

A mutation taking a file uses `multipart/form-data` following the GraphQL
multipart request specification, rather than plain JSON. `importUpload` is the
one that ships.

## Introspection

Introspection is on, so any signed-in GraphQL client can read the schema and
give you completion. The interactive query page is off by default and enabled with
`ALPHONE_DEV_GRAPHIQL`, for development only.

```graphql
{
  __schema { queryType { name } }
}
```

The full field list lives in the schema itself rather than on this page, so it
cannot drift. Point a client at the endpoint, or read
`graph/schema.graphql` in the repository.

## What you can ask for

| Area | Reads | Writes |
| ---- | ----- | ------ |
| Session | `me` | `login`, `logout` |
| Locale | `locale`, `supportedLocales` | `setLocale` |
| Users | `users` | `invite`, `resendInvite`, `setUserDisabled`, `setUserRole` |
| Contacts | `contacts`, `contactPage`, `contact` | `createContact`, `renameContact`, `addContactIdentity`, `deleteContactIdentity` |
| Tasks | `tasks`, `task` | `createTask`, `updateTask` |
| Webhooks | `webhooks`, `webhookEvents` | `createWebhook`, `deleteWebhook` |
| Fields | `fields`, `reservedFieldNames`, `Contact.field` | `defineField`, `archiveField`, `orderFields`, `writeContactFields`, `addContactFieldEntry`, `updateContactFieldEntry`, `deleteContactFieldEntry` |
| Imports | `imports`, `importJob`, `importFields` | `importUpload`, `importSetMapping`, `importCommit` |
| WhatsApp | `whatsAppConversations`, `whatsAppConversation`, `whatsAppNumbers` | `whatsAppSendMessage` |
| Email | `emailMailbox`, `emailThreads`, `emailThread`, `emailContactMessages`, `emailUsage` | `emailDeleteMessages`, `emailDeleteFiles` |
| Admin settings | `adminSettings` | |
| Hidden plugins | `hiddenPlugins` | |
| Legal links | `legalLinks` | |
| Version | `version` | |

Subscriptions are `coreEvent`, `whatsAppConversationEvent` and
`whatsAppMessageReceived`.

Plugins add their own fields, so an instance may serve more than this. See
[extending the graph](/extending/graph/).
