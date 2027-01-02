---
title: Contacts
description: How AlphOne creates contacts from conversations, and how to search, rename, and add them.
---

Contacts are the people behind your conversations. AlphOne keeps one
contact per person, no matter how many channels they reach you on, and
the **Contacts** entry in the menu is where you manage them.

## Where contacts come from

Most contacts create themselves. The first time someone messages your
WhatsApp number, AlphOne creates a contact named after their WhatsApp
profile name and links their phone number to it as an identity. A person
who uses a WhatsApp username may hide their phone number. AlphOne then
links the user ID Meta sends, such as `US.184467235`, in its place.

When a person hides their profile name, the contact is named after the
raw phone number or user ID instead. Those number-named contacts are
expected, and fixing them is the point of the next section.

If someone wrote by phone and later writes with only a user ID, or first
writes to a second WhatsApp number with only a user ID, AlphOne shows a
second contact. Contacts cannot be merged yet.

You can also add a contact by hand with the **Add Contact** button, for
people you want in the CRM before they ever message you.

## The contact list

The list shows one row per contact: its initials, its name with its first
identity under it, a badge for every channel it can be reached on, and the
date it was created. Click a name to open the contact. On a phone the rows
stack instead, and a tap on a row opens it.

The list opens with the newest contacts first. To sort another way, open
the menu on the **Name** or **Created** column heading and pick an order,
or choose **Sort by** under the gear button.

The list shows one page at a time. Move between pages at the bottom of the
list, and choose how many contacts a page holds under the gear button.
The search, the filters, the sort and the page stay in the address, so the
browser's Back button brings you back to the same place.

## Renaming

Open the actions menu at the end of a contact's row and choose
**Rename**. Type the new name and press **Save**. You can also open the
contact, edit the name field there and press **Save changes** at the top of
the screen.
The new name applies everywhere immediately, including past conversations
in the WhatsApp inbox, because conversations reference the contact rather
than copying its name.

The rename dialog stays open while it saves. **Save** stays on, and a
blank name is rejected before anything is sent. When the rename fails, the
dialog says why and keeps what you typed, so you can try again.

Renaming is how you clean up number-named contacts: search for the
number, then rename the contact to the person's real name.

## Adding a task

**Add task** shows at the end of a contact's row when you point at it, and
the same actions menu offers it too. It opens the Add Task form with
the contact already linked, so the task shows on the contact's page once
you create it.

## Searching and filtering

The search box on the contact list matches three things:

- the contact's **name**, by any part of it, ignoring case
- the **profile name** a channel reported for them
- their **phone number**, by any fragment, regardless of how you type
  it: searching `+34 612 34` finds a number stored as `34612…`

The filter button beside the search box narrows the list to the contacts
reached on the channels you pick, such as Email or WhatsApp.

## Identities

A contact's detail page lists its identities: the per-channel handles
that link conversations to the contact, such as a WhatsApp phone number.
WhatsApp adds its own. An email address is one you add yourself, here or
with an import, and AlphOne stores only [mail](/guides/email/) that names
an address it knows.

To add an identity, pick the **Channel** under the list, type the handle
under **Value**, such as `maria@example.com` for **Email**, and press
**Add identity**. **Label** can stay empty. What you type there shows in
brackets after the handle. An identity belongs to one contact, so AlphOne
rejects one that another contact already has.

Each line shows the channel and then the handle, such as
`Email: maria@example.com`. An identity cannot be edited, so to correct
one, remove it and add it again. To remove it, click the trash icon
at the end of its line, then **Remove** in the question that opens. A
removal cannot be undone, so **Cancel** keeps the identity.

## The contact page

A contact's page has two columns. The wide one holds the tasks and the
custom fields, which is where the work happens. Once the workspace holds
a mailbox, it also lists the contact's mail between them, see
[A contact's mail](/guides/email/#a-contacts-mail). The narrow one holds
the name, the identities and the date the contact was created. On a
narrow screen that column moves under the custom fields.

The name field is required. **Save changes** turns on once you change the
name. If you press it with the name empty, the page says **A contact needs
a name.** under the field and saves nothing. You can keep typing while the
name saves. What you type meanwhile stays unsaved, so **Save changes** turns
on again for it. If the save fails, a notice above the tasks says so, with
the server's reason if it gave one, and a **Try again** button that sends
the name again. When the server rejects the name itself, the reason shows
under the name field instead.

If you leave the page before you save a new name, the page asks you first,
with **Keep editing** and **Discard**. If you leave while the name is
saving, the page waits for the save and asks only if something is still
unsaved. A reload or a closed tab shows the browser's own question instead.
It asks only about the name, not about a custom field or a form you have
not saved.

The tasks have their own **Add task** form. Type a title, pick the
**Due date**, a **Time** if the task has one and the **Priority**, then
press **Add task**. Leave the time empty for a task that only has to happen
some time that day. Each task shows its time before the title and the date
it is due after it. See [Tasks](/guides/tasks/) for how the list is ordered.

## Storing more about a contact

A contact holds only a name and its identities out of the box. To store an
address, a birth date, or anything else your business needs, create your own
fields. See [Fields](/guides/fields/).

## Deleting

Contacts cannot be deleted yet. A contact anchors its whole conversation
history, so deletion needs more care than a button. It is planned
deliberately rather than omitted.
