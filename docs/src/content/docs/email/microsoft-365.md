---
title: Microsoft 365 mailbox
description: Connect a shared mailbox of Microsoft 365, so AlphOne stores its mail and links it to the contacts it knows.
---

AlphOne reads the mail of a shared mailbox of Microsoft 365 and links it
to the contacts it knows. The [inbox](/guides/email/) lists that mail with
its first words. Read a whole mail in Outlook or
[through the API](/email/overview/#reading-mail-through-the-api). AlphOne
does not send mail yet, so you also answer from Outlook.

A shared mailbox is an address several people read and answer together,
such as `info@example.com`. Each workspace of AlphOne reads one. AlphOne
only reads it. It never moves, marks or deletes anything there.

By the end of this guide AlphOne has imported the last 30 days of that
mailbox and looks for new mail once a minute. Every member of the
workspace then sees that mail in the inbox.

:::note[Plan for some waiting]
Microsoft can take up to 2 hours before a new right works. In an
organization where nobody set up such rights before, it can take some
hours more. You can stop after any step and go on later.
:::

You need:

- a shared mailbox in Exchange Online, the mail service of Microsoft 365.
  To make one, open the
  [Microsoft 365 admin center](https://admin.microsoft.com), then
  **Teams & Groups**, then **Shared mailboxes**, and press
  **Add a shared mailbox**
- a Microsoft account that is a **Global Administrator** of your
  organization. An account with the two roles
  **Cloud Application Administrator** and **Exchange Administrator** works
  too
- a computer with a browser and PowerShell, the command window of
  Microsoft. Windows has it. On macOS and Linux,
  [install PowerShell 7.6 or newer](https://learn.microsoft.com/powershell/scripting/install/installing-powershell)
  first
- a terminal on the server AlphOne runs on, and an AlphOne account that
  is an admin

The server commands below fit the [Install](/self-hosting/install/)
setup, where AlphOne runs with Docker Compose in `/srv/alphone`. When you
run AlphOne another way, read [Without Docker](#without-docker) first.

AlphOne calls Microsoft, never the other way round, so you open no port.
The server must be able to reach `https://login.microsoftonline.com` and
`https://graph.microsoft.com`.

A large mail can take a few hundred megabytes of memory. When the server
has only 1 or 2 GB, first add the line `ALPHONE_MEMORY_LIMIT_MB=512` to
`.env` and run `docker compose up -d`, see
[Processors and memory](/self-hosting/configuration/#processors-and-memory).

## 1. Check the encryption key

AlphOne gets a password from Microsoft in this guide, the client secret.
It saves it encrypted, and for that it needs a key of its own. On the
server, look for the key:

```sh
cd /srv/alphone
grep -c '^ALPHONE_ENCRYPTION_KEY=.' .env
```

When it answers `1`, the key is there. Go on with step 2. When it answers
`0`, make a key and start AlphOne with it:

```sh
printf '\nALPHONE_ENCRYPTION_KEY=%s\n' "$(openssl rand -hex 32)" >> .env
docker compose up -d
```

Docker starts AlphOne again, which takes a few seconds. Now show the new
line:

```sh
tail -n 1 .env
```

Keep a copy of it off the server, for example in a password manager.
Without that key AlphOne cannot read the client secret again, see
[Encryption](/self-hosting/configuration/#encryption).

## 2. Add the email addresses of your contacts

AlphOne imports only mail that names a contact it knows by email address.
It never makes a contact from a mail. So add the addresses before you
connect the mailbox.

For each person:

1. In AlphOne, open **Contacts** and press **Add Contact**.
2. Type the name and press **Create contact**. For a contact you already
   have, click the name in the list instead.
3. On the page of the contact, find **Identities**. Under **Channel**,
   leave **Email**.
4. Type the address under **Value**, such as `maria.perez@example.com`,
   and press **Add identity**.

The contact now shows a line such as `Email: maria.perez@example.com`.

To add many new people at once, open **Import** in the menu and upload a
CSV or an Excel file with a column for the name and one for the email, see
[Fill a field from a spreadsheet](/guides/fields/#fill-a-field-from-a-spreadsheet).
An import changes no contact you already have, so add the address of those
by hand.

## 3. Register an app at Microsoft

Microsoft lets a program in only when it knows it. An app registration is
that entry. It is a name and a few ids, and you install nothing. Each
mailbox you connect needs an app of its own, so register one more app for
a second mailbox. Give that one a name of its own, such as
`AlphOne mail reader 2`, and use that name wherever this guide says
`AlphOne mail reader`.

1. Open [entra.microsoft.com](https://entra.microsoft.com) and sign in as
   the administrator. Microsoft Entra is where Microsoft 365 keeps its
   accounts and its apps.
2. Open **Entra ID**, then **App registrations**, and press
   **New registration**.
3. Under **Name**, type `AlphOne mail reader`.
4. Under **Supported account types**, choose **Single tenant only**, so
   the app works in your organization alone. Microsoft calls an
   organization a tenant.
5. Leave the rest as it is and press **Register**.

The **Overview** page of the app opens. Copy two ids from it into a note:

- **Application (client) ID**
- **Directory (tenant) ID**

The third id is on another page:

1. Open **Entra ID**, then **Enterprise apps**, then
   **All applications**. Search for `AlphOne mail reader` and open it.
2. Copy its **Object ID** into the note.

:::caution[Take the Object ID from Enterprise apps]
The **App registrations** page shows an Object ID too, and it is a
different one. Exchange does not take that one.
:::

:::danger[Give the app no mail permission here]
Under **API permissions**, the app shows `User.Read` alone. That
permission opens no mailbox, so it can stay. Do not add `Mail.Read` or any
other mail permission on this page. It would open **every** mailbox of
your organization to the app. Step 5 opens one mailbox instead.
:::

## 4. Make a client secret

The client secret is the password of the app. Microsoft shows it once.

1. Go back to **App registrations** and open `AlphOne mail reader`. If the
   list does not show it, open **All applications** there.
2. Open **Certificates & secrets**, then **Client secrets**, and press
   **New client secret**.
3. Type a description, such as `AlphOne`, and pick when it ends. Microsoft
   allows at most 24 months and advises less than 12.
4. Press **Add**.
5. Copy the **Value** of the new line at once and save it in a password
   manager. Microsoft never shows it again, and you need it each time you
   connect the mailbox. The **Secret ID** beside it is not the password,
   and you do not need it.
6. Write the day the secret ends into your calendar. After that day
   AlphOne reads no mail until you give it a new secret, see
   [A new client secret](#a-new-client-secret).

You now have four values. The ones in this guide are made up:

| Value | Example |
| --- | --- |
| Directory (tenant) ID | `11111111-2222-4333-8444-555555555555` |
| Application (client) ID | `66666666-7777-4888-9999-000000000000` |
| Object ID, from **Enterprise apps** | `99999999-aaaa-4bbb-8ccc-dddddddddddd` |
| Value of the client secret | a line of letters, digits and signs |

## 5. Let the app read one mailbox

Exchange Online decides which mailboxes the app may read. You tell it in
PowerShell. Run every command of this step in one PowerShell window, on
your own computer and not on the server.

### Open Exchange Online

On Windows, press the Start key, type `PowerShell` and open
**Windows PowerShell**. On macOS and Linux, run `pwsh` in a terminal.

On Windows only, allow PowerShell to run what you install next:

```powershell
Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser
```

Install the commands of Exchange Online:

```powershell
Install-Module -Name ExchangeOnlineManagement -Scope CurrentUser
```

PowerShell can ask before each of the two, and it can ask to install NuGet
and to trust the place the commands come from. Type `Y` and press Enter
each time.

Put your own values into this block, then paste it and press Enter. It is
the only block of this step you change, and its line `$Scope` stays as it
is:

```powershell
$Admin = "admin@example.com"
$Mailbox = "info@example.com"
$OtherMailbox = "maria@example.com"
$ClientId = "66666666-7777-4888-9999-000000000000"
$Scope = "AlphOne " + $ClientId.Substring(0, 8)
$ObjectId = "99999999-aaaa-4bbb-8ccc-dddddddddddd"
```

- `$Admin` is the Microsoft account you sign in with.
- `$Mailbox` is the shared mailbox AlphOne reads.
- `$OtherMailbox` is any mailbox of your organization the app must **not**
  read, such as your own. You use it for a check at the end.
- `$Scope` is the name of the list of mailboxes the app may read. You make
  that list below. The name holds the start of the Application (client)
  ID, so each app gets a list of its own.

PowerShell answers nothing to it. Now sign in:

```powershell
Connect-ExchangeOnline -UserPrincipalName $Admin
```

A window opens and asks for your password. When you see no red text after
it, you are in.

If you close PowerShell before the end of this step, it forgets your
values. Open it again, paste the block with your values, sign in, run the
block under [Find the mailbox](#find-the-mailbox) once more, and go on
where you were.

### Prepare the organization once

Exchange keeps no rights of your own until you switch that on, once for
each organization. Ask whether it still has to be done:

```powershell
(Get-OrganizationConfig).IsDehydrated
```

When it answers `False`, somebody did it before. Go on with the next part.
When it answers `True`, run this once:

```powershell
Enable-OrganizationCustomization
```

Wait until PowerShell takes the next command.

### Find the mailbox

Exchange knows each mailbox by a short name, its alias. The alias is not
an address. This block reads it, then lists every mailbox that has it:

```powershell
$Alias = (Get-Mailbox -Identity $Mailbox).Alias
Get-Mailbox -Filter "Alias -eq '$Alias'" | Format-List DisplayName, PrimarySmtpAddress, UserPrincipalName
```

You must see exactly one mailbox, with the address of yours beside
`PrimarySmtpAddress`. If you see red text, no mailbox, more than one or
another address there, stop here. Correct `$Mailbox`, paste the values
again and repeat this part. The next part uses `$Alias`, so do not go on
without it.

`UserPrincipalName` is the name of the mailbox as an account at Microsoft.
Most often it is the same address. When it is another one, write it down.
[Step 6](#6-connect-the-mailbox) can need it.

### Give the right

Run these three commands, one after the other. The first tells Exchange
about the app. The second makes a scope, the list of mailboxes a right
counts for, and yours holds one mailbox. The third gives the app the right
to read mail in that scope:

```powershell
New-ServicePrincipal -AppId $ClientId -ObjectId $ObjectId -DisplayName "AlphOne mail reader"
```

```powershell
New-ManagementScope -Name $Scope -RecipientRestrictionFilter "Alias -eq '$Alias'"
```

```powershell
New-ManagementRoleAssignment -App $ObjectId -Role "Application Mail.Read" -CustomResourceScope $Scope
```

Each one answers with a small table. When one answers with red text, stop
there and do not run the next one. When it is the first one, compare
`$ClientId` and `$ObjectId` with your note. The Object ID is the one from
**Enterprise apps**. Correct the block with your values, paste it again,
then run the command again.

:::note[When the second or the third command is rejected]
In the first hours after `Enable-OrganizationCustomization`, Exchange can
still ask you to run that command first. It can also answer
`You must be assigned a delegating role assignment to the management role`
although your account has every role it needs. Wait some hours, open a new
PowerShell window, paste the block with your values, sign in, and run the
block under [Find the mailbox](#find-the-mailbox). Then go on with the
command that was rejected. Do not run the ones before it again.
:::

### Check the right

Ask Exchange about your mailbox, then about the other one:

```powershell
Test-ServicePrincipalAuthorization -Identity $ObjectId -Resource $Mailbox | Format-Table
```

```powershell
Test-ServicePrincipalAuthorization -Identity $ObjectId -Resource $OtherMailbox | Format-Table
```

Each one answers with a table such as this one:

```text
RoleName              GrantedPermissions AllowedResourceScope ScopeType            InScope
--------              ------------------ -------------------- ---------            -------
Application Mail.Read Mail.Read          AlphOne 66666666     CustomRecipientScope True
```

`InScope` must say `True` for your mailbox and `False` for the other one.
When it says anything else, the scope holds the wrong mailbox. Repeat
[Find the mailbox](#find-the-mailbox), then correct the scope with the
command under [Another address or mailbox](#another-address-or-mailbox).

This check does not look at the permissions in Microsoft Entra. So go back
to the app under **App registrations** once more, open
**API permissions**, and see that it lists no mail permission.

### Keep a copy of the mail your team sends

When a colleague writes from their own Outlook in the name of the shared
mailbox, the sent mail lands in the Sent Items of that colleague, where
AlphOne does not look. This command keeps a copy in the shared mailbox
too:

```powershell
Set-Mailbox -Identity $Mailbox -MessageCopyForSentAsEnabled $true -MessageCopyForSendOnBehalfEnabled $true
```

It answers nothing. You are done in PowerShell, so sign out:

```powershell
Disconnect-ExchangeOnline -Confirm:$false
```

:::note[A new right takes time]
Microsoft takes from 30 minutes to 2 hours before a new right works. The
check above does not wait for that, so it can say `True` while Microsoft
still keeps AlphOne out. You do not have to wait. Go on with step 6, and
AlphOne tries again by itself until it gets in.
:::

## 6. Connect the mailbox

Go back to the terminal on the server. Put your own values into this
block, then paste it and press Enter. It is the only block of this step
you change:

```sh
cd /srv/alphone
ADMIN_EMAIL=you@example.com
MAILBOX=info@example.com
ALIASES=
TENANT_ID=11111111-2222-4333-8444-555555555555
CLIENT_ID=66666666-7777-4888-9999-000000000000
```

- `ADMIN_EMAIL` is the address you sign in to AlphOne with.
- `MAILBOX` is the address of the shared mailbox.
- `ALIASES` holds the other addresses that reach the same mailbox, with a
  comma and no space between them, such as
  `ALIASES=sales@example.com,orders@example.com`. AlphOne then takes them
  for the mailbox's own and not for a contact's. Leave it empty when there
  are none.
- `TENANT_ID` is the Directory (tenant) ID and `CLIENT_ID` the
  Application (client) ID.

The terminal answers nothing, and it forgets the values when you close it.

Next comes the client secret. Run this line on its own:

```sh
read -rs CLIENT_SECRET
```

The terminal now waits. Paste the **Value** of the client secret and press
Enter. Nothing shows while you paste, so nobody can read it from your
screen. If the terminal answers `Illegal option -s`, run `bash`, paste the
block with your values again, and repeat the line.

Now ask AlphOne what it would do. This is a preview and saves nothing:

```sh
printf '%s\n' "$CLIENT_SECRET" | docker compose exec -T alphone /alphone \
  email:connect-microsoft 00000000-0000-7000-8000-000000000001 \
  -as "$ADMIN_EMAIL" -mailbox "$MAILBOX" -alias "$ALIASES" \
  -tenant-id "$TENANT_ID" -client-id "$CLIENT_ID"
```

```text
Client secret: would connect info@example.com, its inbox and its sent mail can be read
aliases: none
would import the mail of known contacts received since 2026-11-30
alphone: dry run, nothing changed, pass -yes to apply
```

`Client secret:` is the question the command asks, and the block you
pasted already answers it. The rest is what AlphOne would do.

The long id names the default workspace, the only one on an install with
one workspace. With more than one, put the id of the workspace in its
place, here and in every command below.

AlphOne already asked Microsoft for this preview, so a wrong value shows
here. Soon after step 5 it can also print a line that starts with
`warning: Microsoft does not let the app read info@example.com`. That is
the wait described above, and you can go on. When you see another answer,
look it up under
[When the command answers something else](#when-the-command-answers-something-else).

When the preview is right, run the same command with `-yes` at its end:

```sh
printf '%s\n' "$CLIENT_SECRET" | docker compose exec -T alphone /alphone \
  email:connect-microsoft 00000000-0000-7000-8000-000000000001 \
  -as "$ADMIN_EMAIL" -mailbox "$MAILBOX" -alias "$ALIASES" \
  -tenant-id "$TENANT_ID" -client-id "$CLIENT_ID" -yes
```

```text
Client secret: connected info@example.com, its inbox and its sent mail can be read
aliases: none
AlphOne imports the mail of known contacts received since 2026-11-30, email:status says how far it is
```

The mailbox is connected. Make the terminal forget the secret:

```sh
unset CLIENT_SECRET
```

### Without Docker

When you run the `alphone` binary itself, three things differ from the
commands on this page:

- Go to the directory that holds the `.env` of AlphOne, in place of
  `/srv/alphone`.
- Where the page says `docker compose up -d`, restart AlphOne the way you
  start it.
- Write `alphone` in place of `docker compose exec -T alphone /alphone`
  and of `docker compose exec alphone /alphone`.

## 7. See the mail arrive

Ask AlphOne how far it is:

```sh
docker compose exec alphone /alphone email:status \
  00000000-0000-7000-8000-000000000001
```

```text
mailbox         info@example.com
aliases         none
provider        microsoft
state           connected
last good read  2026-12-30T17:20:04Z
next read       2026-12-30T17:21:04Z
listed          214 mails, 37 name a known contact
set aside       0 mails
```

- `state` says `importing` until the first import is over, then
  `connected`. Right after you connect, the last good read is `never`, the
  next read is `now` and 0 mails are listed. Run the command again after
  some minutes to see it change. While the right is still too new it says
  `waiting`, and AlphOne tries again by itself. Every other state is
  explained under
  [When the state is not connected](#when-the-state-is-not-connected).
- `listed` counts the mails AlphOne looked at, and how many of them name
  a contact you have. The first number grows while the import runs. When
  one folder holds more than 5,000 mails, some of them count twice or more.
- `to try again` shows only when some mail failed, and counts the mails
  AlphOne tries again by itself. A mail that stays there for hours can be
  too large for the time its download gets. Then add the lines
  `ALPHONE_EMAIL_DOWNLOAD_TIMEOUT=5m`, `ALPHONE_EMAIL_POLL_BUDGET=11m` and
  `ALPHONE_EMAIL_POLL_LEASE=12m` to `.env` and run `docker compose up -d`.
  AlphOne does not start with the first one alone, see
  [Connected mailboxes](/self-hosting/configuration/#connected-mailboxes).
- `set aside` counts the mails AlphOne could not store and no longer
  tries, see [Mail set aside](#mail-set-aside).

The times end in `Z`, which means they are in UTC and not in your own time
zone.

Now reload AlphOne in the browser. The menu shows an **Email** row that
opens the inbox, see [Email](/guides/email/).

Last, try it once the state is `connected`. Add yourself as a contact with
your private address, as in
[step 2](#2-add-the-email-addresses-of-your-contacts). Write a mail from
that address to the shared mailbox. After a minute or two, reload the
inbox. The mail is there.

## What arrives and what does not

These arrive:

- The mail of the last 30 days when you connect, the newest first, and
  every new mail after it. When you set
  [`ALPHONE_EMAIL_SYNC_WINDOW`](/self-hosting/configuration/#email-plugin)
  to another time, read that time wherever this guide says 30 days.
- The mail in the inbox, and the mail in Sent Items, which AlphOne shows
  as sent.
- Only mail that names a contact you have, in From, Reply-To, To or Cc,
  and on a sent mail in Bcc too. AlphOne does not store any other mail,
  see [What is stored](/email/overview/#what-is-stored).

These do not:

- Mail in any other folder, a folder inside the inbox included. So a rule
  in Outlook that moves new mail out of the inbox keeps it from AlphOne.
- Junk mail and drafts.
- Mail that arrived before you added its sender as a contact, see below.

AlphOne keeps its copy when somebody moves or deletes the mail in Outlook
later. An admin can delete a stored mail through the API once it is older
than 30 days, see
[Mail a mailbox sync brought in](/email/overview/#mail-a-mailbox-sync-brought-in).

A webhook on `email.message.received` hears about new mail only, never
about the mail the first import brings in, see
[The event](/email/overview/#the-event).

### A contact you add later

AlphOne reads on from where it stopped. So a contact you add today gets
the mail that arrives from now on, and not the older mail.

Added a contact later? Disconnect and connect again to import the last 30
days again. [Disconnecting](#disconnecting) shows the first command and
[step 6](#6-connect-the-mailbox) the second. AlphOne finds the mail it
already has and stores no second copy. Mail that arrives between the two
commands is stored too, but no webhook hears about it.

### When AlphOne was off

AlphOne goes on where it stopped, so it brings in what arrived while the
server was off. It reads at most 30 days back, so after a longer stop some
days are left out. `email:status` then names them:

```text
not read        mail received between 2026-11-20 and 2026-11-30, bring one in with email:ingest
```

[Bring in a mail from Outlook](/self-hosting/commands/#bring-in-a-mail-from-outlook)
shows how to add one of them by hand. The line stays after that, until you
disconnect.

## When the command answers something else

A line that starts with `warning:` stops nothing. With `-yes` the mailbox
is connected all the same.

| The answer says | What to do |
| --- | --- |
| `warning: Microsoft does not let the app read info@example.com` | Most often the right is still too new. Connect with `-yes` and leave it, and AlphOne tries again at most 30 minutes apart. When it still says so after 2 hours, compare the address, then check the right in [step 5](#check-the-right) again. |
| `warning: no contact has an email address yet` | Do [step 2](#2-add-the-email-addresses-of-your-contacts) first. When you already connected, add the contacts, disconnect, then connect again. |
| `warning: hello@example.com replaces info@example.com` | The workspace had another mailbox. See [Another address or mailbox](#another-address-or-mailbox). |

A line that starts with `alphone: email:connect-microsoft:` is an error,
and nothing was saved. The help of the command can follow it. Most errors
name the wrong value or say what to do. These need a word more:

| The error says | What to do |
| --- | --- |
| `Microsoft rejects the client secret` | You copied the Secret ID, a part of the Value is missing, or the secret has ended. Run `read -rs CLIENT_SECRET` again and paste the **Value**. If you no longer have it, make a new one as in [step 4](#4-make-a-client-secret). |
| `Microsoft rejects the app` | One of the two ids is wrong. The error names both. Compare them with the **Overview** page of the app. |
| `Microsoft knows no mailbox info@example.com` | The address is misspelt, or the mailbox does not exist. When the address is right, look at the `UserPrincipalName` under [Find the mailbox](#find-the-mailbox). When that is another address, put that one into `MAILBOX`, add `info@example.com` to `ALIASES` and run the command again. |
| `Microsoft does not answer now, try again` | Wait some minutes and run it again. When it stays, check that the server reaches `https://login.microsoftonline.com` and `https://graph.microsoft.com`. The end of the error can name the cause, such as `no such host` or `connection refused`. |
| `AlphOne has no key to encrypt the client secret with` | Do [step 1](#1-check-the-encryption-key). When `.env` already holds the key, run `docker compose up -d`, so AlphOne reads it. |
| `another workspace already holds info@example.com` | One mailbox belongs to one workspace. Disconnect it there first. |
| `no client secret on the input` | The terminal forgot the secret. Run `read -rs CLIENT_SECRET` again. |

An error about the account after `-as`, such as
`lacks email.manage_mailbox`, means that this account is no admin. Put the
address of an admin into `ADMIN_EMAIL`.

`alphone: unknown command "email:connect-microsoft"` means that your
AlphOne is older than this guide. Update it first, see
[Updating by hand](/self-hosting/updates-and-backups/#updating-by-hand).

## When the state is not connected

The line `state` of `email:status` says how the mailbox does:

| State | What it means |
| --- | --- |
| `importing` | The first import runs. |
| `connected` | All is well. |
| `waiting` | Something went wrong and AlphOne tries again by itself, first after a minute or two, then less often, at most 30 minutes apart. When Microsoft names a time to wait, AlphOne waits that long. |
| `needs attention` | AlphOne cannot mend this alone, so you have to. |
| `workspace closed` | Somebody deactivated the workspace, and the [time it keeps taking mail](/self-hosting/configuration/#workspaces) has passed. AlphOne reads the mailbox again once the workspace is open again. |
| `not connected` | The workspace has no connected mailbox. |

No mail gets lost while a mailbox waits or needs attention. It stays in
Outlook, and AlphOne brings it in once it reads again, up to 30 days back.

With `waiting` and `needs attention`, a line `problem` says what is wrong:

| The problem says | What to do |
| --- | --- |
| `Microsoft asks for a pause`, `Microsoft does not answer` or `Microsoft lost the place AlphOne had read up to` | Nothing. AlphOne goes on by itself. |
| `Microsoft does not let the app read the mailbox yet` | Wait up to 2 hours after step 5. |
| `Microsoft no longer lets the app read the mailbox` | It worked before, so somebody changed the right, the scope or the app. Repeat the check in [step 5](#check-the-right). Once the right is back, connect again. |
| `Microsoft rejects the client secret or the app` | Most often the secret has ended or was deleted. See [A new client secret](#a-new-client-secret). When it is still good, check that nobody deleted the app. |
| `Microsoft knows no mailbox at this address` | Somebody deleted the mailbox or changed its address. Connect again with the right address. |
| `AlphOne cannot read the client secret it saved` | `ALPHONE_ENCRYPTION_KEY` changed. Put the old key back into `.env` and run `docker compose up -d`, or connect again. |
| `An answer of Microsoft points to another server` | Remove `ALPHONE_EMAIL_MICROSOFT_GRAPH_URL` from `.env`, unless you set it on purpose, and run `docker compose up -d`. |
| `AlphOne could not use its database or its file store` | Check that PostgreSQL runs and that the disk has room, and look at the log. |
| `AlphOne read nothing for a while` | `docker compose ps` says whether AlphOne runs. `docker compose logs --tail 100 alphone` shows the end of its log. |

To connect again, set the values and the secret as in
[step 6](#6-connect-the-mailbox) and run the command with `-yes`. For the
same mailbox AlphOne then goes on where it stopped and answers
`AlphOne goes on where the last read stopped, and tries the mail that failed again`.

## Mail set aside

One mail that fails does not hold up the others, and AlphOne tries it
again by itself. When that does not help, AlphOne sets the mail aside,
which means that it stops trying. `email:status` then lists it by the time
it arrived, with a [reason](/self-hosting/commands/#mail-set-aside).

To try such mail again, connect the same mailbox again as in
[step 6](#6-connect-the-mailbox). AlphOne then takes each failed mail of
the last 30 days once more. Bring an older one in by hand, see
[Bring in a mail from Outlook](/self-hosting/commands/#bring-in-a-mail-from-outlook).
`email:status` still lists it after that, until you disconnect.

## Changing the connection

Each command here acts at once with `-yes`. Leave `-yes` out to see first
what it would do.

### A new client secret

Do this before the old secret ends, and no mail comes late:

1. Make a new secret as in [step 4](#4-make-a-client-secret).
2. Connect again as in [step 6](#6-connect-the-mailbox), with the same
   mailbox, the same `ALIASES` and the new secret. AlphOne goes on where
   it stopped.
3. Delete the old secret under **Certificates & secrets**.

When the old secret ended first, do the same. AlphOne brings in the mail
it missed, and your webhooks hear about it.

### Another address or mailbox

When the same mailbox only got a new address, connect again as in
[step 6](#6-connect-the-mailbox) with the new address in `MAILBOX`. When
mail still comes in at the old address, put that one into `ALIASES`.

For another mailbox, let the app read it first. Open PowerShell, paste the
block with your values from [step 5](#open-exchange-online) with the new
address in `$Mailbox`, and sign in. Run the block under
[Find the mailbox](#find-the-mailbox), then point the scope to the mailbox
it shows:

```powershell
Set-ManagementScope -Identity $Scope -RecipientRestrictionFilter "Alias -eq '$Alias'"
```

Repeat [Check the right](#check-the-right) and
[Keep a copy of the mail your team sends](#keep-a-copy-of-the-mail-your-team-sends),
because Microsoft keeps that setting for each mailbox. Then connect with
the new address as in [step 6](#6-connect-the-mailbox). Within 2 hours the
app can read the new mailbox and no longer the old one.

In both cases AlphOne keeps the mail it stored, forgets the old aliases
and imports the last 30 days of the new address.

### Disconnecting

Put the address of an AlphOne admin after `-as`:

```sh
cd /srv/alphone
docker compose exec alphone /alphone email:disconnect \
  00000000-0000-7000-8000-000000000001 -as you@example.com -yes
```

```text
disconnected info@example.com, the mail stored so far stays
```

AlphOne stops reading the mailbox and deletes the client secret it saved.
The stored mail and the **Email** row stay.

When you do not want to connect again, also delete the app. In
[entra.microsoft.com](https://entra.microsoft.com), open **Entra ID**,
then **App registrations**, then the app, and press **Delete** on its
**Overview** page. Its right on the mailbox and its client secrets go with
it. The scope stays in Exchange and gives nobody a right. To remove it too,
paste the block with your values and sign in as in
[step 5](#open-exchange-online), then run this. It asks first, so type
`Y`:

```powershell
Remove-ManagementScope -Identity $Scope
```
