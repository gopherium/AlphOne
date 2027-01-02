---
title: Email
description: Where the Email row shows, how the inbox lists the workspace's mail, and how to read a thread, its files and a contact's mail.
---

Mail reaches a workspace in three ways:

- AlphOne reads a shared mailbox of Microsoft 365 once a minute, see
  [Microsoft 365 mailbox](/email/microsoft-365/).
- `alphone email:ingest` feeds one raw mail from a file, see
  [Commands](/self-hosting/commands/#emailingest).
- `alphone seed -yes` adds a sample mailbox with a few threads to the
  demo data.

AlphOne does not send mail yet. Answer from the program you use for the
mailbox, such as Outlook. AlphOne then shows your answer too, once it
finds it in the Sent Items of the connected mailbox.

[Stored mail](/email/overview/) says what AlphOne keeps of each mail and
how it groups mail into threads. This page shows where you read it.

## The Email row

The **Email** row in the menu opens the inbox. In Spanish the row reads
**Correo electrónico**. It shows only once the workspace holds a
mailbox. A fresh install holds none, so its menu has no Email row.
`email:connect-microsoft` with `-yes` stores the mailbox. So does the
first `email:ingest` run with `-mailbox` and `-yes`, and so does the demo
data. The row stays after `email:disconnect`, because the stored mail
stays too.

The menu checks for a mailbox once as the admin opens and again after
each sign-in. After you connect a mailbox, reload the admin or sign in
again to see the row. Every member of the workspace sees it.

If the check takes too long, the row shows anyway, see
[Plugin hooks](/self-hosting/configuration/#plugin-hooks). The inbox
then says **No mailbox is connected** until a mailbox is stored. The
same words show to anyone who types the inbox's address, `/email`, in a
workspace with no mailbox.

## The inbox

The inbox lists the workspace's threads, the one with the newest mail
first. Under the title it names the mailbox it reads, such as "Read the
mail of `info@example.com` in one place."

Each row is one thread, and it shows its newest mail:

- **From**: the sender's initials, name and address. When the workspace
  sent the newest mail itself, a **Sent** badge follows the name. Click
  the name to open the [thread](#a-thread).
- **Subject**: the thread's subject, and under it the first words of the
  newest mail. An **Encrypted** or **Signed** badge follows the subject
  when the newest mail carries one, and a file icon when the thread holds
  attachments.
- **Messages**: how many mails the thread holds.
- **Date**: when the newest mail arrived.

AlphOne cannot read the text of an encrypted mail, so when the newest
mail is encrypted the row shows **Encrypted message** in place of the
first words. When AlphOne could read only the headers of the newest
mail, the row shows **No text could be read**. A **Signed** badge says
the mail carries a signature. AlphOne does not check it.

The list shows one page at a time. Move between pages at the bottom of
the list, and choose how many threads a page holds under the gear
button. The page stays in the address, so the browser's Back button
brings you back to the same place. The inbox has no search, filter or
sort yet.

New mail does not show by itself while the inbox is open. Reload the page
to see it.

When the list has little room, such as on a phone or beside the menu in
a small window, it keeps the **From** column alone, with the subject and
its badges under the sender's name. A tap on either line opens the
thread.

A workspace that holds a mailbox but no mail yet shows **You're set up.
No mail yet.** When AlphOne cannot read the mail, the inbox shows **Mail
could not be loaded.**

## A thread

A thread's page takes the subject as its title. The line under it says
who started the thread and the days it runs over. The **Email** link
before the title leads back to the inbox.

Each mail is a card, the oldest at the top and the newest at the bottom.
The newest one is open. When more than two mails are in the thread, the
ones between the first and the newest stand behind a button that counts
them, such as **4 older messages**. Press it to show them. In a long
thread **Show older messages** then brings in more of them.

A closed card shows who sent the mail, when it arrived, such as 2 days
ago, and its first words. The **Sent**, **Encrypted** and **Signed**
badges mean what they mean in the inbox. Click a card to open it, and
click its header to close it. With a keyboard, move to the card and press
Enter or Space.

An open card shows:

- who sent the mail, who got it, its subject and the date and time it
  arrived. The sender's address opens a new mail in your own mail
  program, and the button after it copies the address
- the text of the mail, with no formatting. The card loads nothing from
  the web, so opening a mail tells its sender nothing
- its files, under **Attachments**

AlphOne cannot send mail yet, so a thread has no reply button.

An address that leads to no thread shows **This thread could not be
found**. The thread was deleted, or a later mail joined it to another
thread.

### Files

Each file shows its name, its size and its type. The arrow button at the
end of its row downloads it. The name of a JPEG, PNG or WebP picture, of a
sound, or of an MP4 or 3GPP video is a link that opens it in a new tab.
AlphOne does not scan files for viruses, so download only what you
expected to get.

A file that AlphOne does not keep still shows its name, with the reason
and no arrow button:

- **Too large to keep**: the file is over the size limit.
- **Not kept, the workspace was full**: the workspace had no room left
  when the mail arrived.
- **Deleted to free space**: an admin deleted it.

### When part of a mail is missing

A notice in the card says when it does not show the whole mail:

- The mail is encrypted, so AlphOne cannot show its text.
- AlphOne could read only its headers.
- The mail is signed, and AlphOne found no text in it.
- The mail is too long to show in full.
- Some parts of the mail could not be read.

**Download the original** in the notice saves the mail as it arrived, in
a file that a mail program can open. When AlphOne does not keep the
original of a mail, the card says why, even when it shows all of the
text. [Stored mail](/email/overview/#when-a-mail-is-too-large-or-too-broken)
names the size limits, and
[The workspace limit](/email/overview/#the-workspace-limit) says what
happens when a workspace is full.

## A contact's mail

A contact's page lists the mail that names the contact under **Email**,
between the tasks and the custom fields. The newest mail comes first.
Each line shows the subject, who sent the mail and when it arrived, with
a **Sent** badge on mail from the workspace. Click a subject to open its
thread with that mail open. **Load more mail** shows older ones.

In a long thread an older mail may not be loaded yet. The thread then
opens on its newest mail, and the buttons between the cards bring the
older one in.

A contact with no mail shows **No email with this contact yet.** While
the workspace holds no mailbox, the page has no **Email** part.

## In Spanish

A reader who picked Spanish for the interface sees these words in place
of the English ones on this page.

| English | Spanish |
| --- | --- |
| Email | Correo electrónico |
| No mailbox is connected | No hay ningún buzón conectado |
| Read the mail of `info@example.com` in one place. | Lee el correo de `info@example.com` en un solo lugar. |
| From | De |
| Sent | Enviado |
| Subject | Asunto |
| Encrypted | Cifrado |
| Signed | Firmado |
| Messages | Mensajes |
| Date | Fecha |
| Encrypted message | Mensaje cifrado |
| No text could be read | No se ha podido leer el texto |
| You're set up. No mail yet. | Todo listo. Todavía no hay correo. |
| Mail could not be loaded. | No se ha podido cargar el correo. |
| 4 older messages | 4 mensajes anteriores |
| Show older messages | Mostrar mensajes anteriores |
| Attachments | Adjuntos |
| Too large to keep | Demasiado grande para conservarlo |
| Not kept, the workspace was full | No conservado, el espacio de trabajo estaba lleno |
| Deleted to free space | Borrado para liberar espacio |
| Download the original | Descargar el original |
| This thread could not be found | No se ha encontrado este hilo |
| Load more mail | Cargar más correo |
| No email with this contact yet. | Todavía no hay correo con este contacto. |
