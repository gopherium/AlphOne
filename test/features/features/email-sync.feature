Feature: AlphOne fetches the mail of a Microsoft 365 shared mailbox
  A workspace reads one shared mailbox of Microsoft 365. Support connects it
  with email:connect-microsoft, which checks the values at Microsoft first and
  keeps the client secret encrypted. AlphOne then looks for new mail every
  minute, in the inbox and in the sent mail. The first round brings in the last
  30 days. Only mail that names a known contact is downloaded and stored.
  AlphOne only reads. It never moves, marks or deletes anything in the mailbox.
  A mailbox that cannot be read is tried again later, and email:status says why.

  Background:
    Given the database is migrated
    And the administrator "admin@example.com"
    And the workspace "Acme" exists
    And the workspace "Acme" knows "Maria Perez" at "maria.perez@example.com"
    And Microsoft 365 holds the shared mailbox "info@example.com"

  Scenario: Connecting only previews until it is confirmed
    When the administrator previews connecting "info@example.com" to "Acme"
    Then the answer says "would connect info@example.com"
    And the answer says nothing changed until it is confirmed with "-yes"
    And the mailbox of "Acme" is "not connected"

  Scenario: The preview warns when no contact has an email address
    Given the workspace "Globex" exists
    When the administrator previews connecting "info@example.com" to "Globex"
    Then the command warns about "no contact has an email address yet"

  Scenario: A wrong client secret saves nothing
    When the administrator connects "info@example.com" to "Acme" with the client secret "not-the-secret"
    Then the command exits with code 1
    And the error says "Microsoft rejects the client secret"
    And the mailbox of "Acme" is "not connected"

  Scenario: Connecting needs the encryption key
    Given the setting "ALPHONE_ENCRYPTION_KEY" holds ""
    When the administrator connects "info@example.com" to "Acme"
    Then the command exits with code 1
    And the error says "Set ALPHONE_ENCRYPTION_KEY, restart AlphOne, then run this command again"
    And Microsoft 365 was asked nothing

  Scenario: A member cannot connect a mailbox
    Given the member "member@example.com"
    When the member "member@example.com" connects "info@example.com" to "Acme"
    Then the command exits with code 1
    And the error says "lacks email.manage_mailbox"
    And the mailbox of "Acme" is "not connected"

  Scenario: Two workspaces cannot read one mailbox
    Given the workspace "Globex" exists
    And the administrator connected "info@example.com" to "Acme"
    When the administrator connects "Info@Example.com" to "Globex"
    Then the command exits with code 1
    And the error says "another workspace already holds info@example.com"
    And the mailbox of "Globex" is "not connected"

  Scenario: The first round brings in the mail of the last 30 days
    Given "maria.perez@example.com" wrote "Quote for the new lamp" to "info@example.com" 2 days ago
    And "maria.perez@example.com" wrote "Opening hours" to "info@example.com" 29 days ago
    And "maria.perez@example.com" wrote "An old question" to "info@example.com" 31 days ago
    When the administrator connects "info@example.com" to "Acme"
    And AlphOne serves
    Then the workspace "Acme" soon holds 2 mails
    And the contact "Maria Perez" in "Acme" holds the mail "Quote for the new lamp"
    And the contact "Maria Perez" in "Acme" holds the mail "Opening hours"
    And the mailbox of "Acme" is soon "connected"

  Scenario: A new mail arrives by itself
    Given the administrator connected "info@example.com" to "Acme"
    And AlphOne serves and finished its first round
    When "maria.perez@example.com" writes "Is the lamp in stock?" to "info@example.com"
    Then the workspace "Acme" soon holds 1 mail
    And the mail "Is the lamp in stock?" is inbound

  Scenario: A mail sent from the shared mailbox is stored as sent
    Given the administrator connected "info@example.com" to "Acme"
    And AlphOne serves and finished its first round
    When the shared mailbox "info@example.com" sends "Your quote" to "maria.perez@example.com"
    Then the workspace "Acme" soon holds 1 mail
    And the mail "Your quote" is outbound

  Scenario: Mail that names no known contact is never downloaded, and the status says so
    Given "stranger@example.com" wrote "A special offer" to "info@example.com" 1 day ago
    And the administrator connected "info@example.com" to "Acme"
    When AlphOne serves and finishes its first round
    Then the workspace "Acme" keeps no mail and no file
    And Microsoft 365 was asked for 0 raw mails
    And the status of "Acme" says "none names a known contact"

  Scenario: Connecting again brings the older mail of a contact added since
    Given "new.client@example.com" wrote "A first question" to "info@example.com" 3 days ago
    And the administrator connected "info@example.com" to "Acme"
    And AlphOne serves and finished its first round
    And the workspace "Acme" knows "New Client" at "new.client@example.com"
    When the administrator disconnects the mailbox of "Acme"
    And the administrator connects "info@example.com" to "Acme"
    Then the contact "New Client" in "Acme" soon holds the mail "A first question"

  Scenario: A draft is left out
    Given the shared mailbox "info@example.com" holds the draft "Not finished" to "maria.perez@example.com"
    And the administrator connected "info@example.com" to "Acme"
    When AlphOne serves and finishes its first round
    Then the workspace "Acme" keeps no mail and no file

  Scenario: Old mail tells no webhook and new mail does
    Given a webhook of "Acme" listens for "email.message.received"
    And "maria.perez@example.com" wrote "Opening hours" to "info@example.com" 5 days ago
    And the administrator connected "info@example.com" to "Acme"
    And AlphOne serves and finished its first round
    And no "email.message.received" event is queued
    When "maria.perez@example.com" writes "Is the lamp in stock?" to "info@example.com"
    Then the event "email.message.received" soon carries the mail "Is the lamp in stock?"

  Scenario: A mail that somebody moves out of the inbox stays in AlphOne
    Given "maria.perez@example.com" wrote "Quote for the new lamp" to "info@example.com" 2 days ago
    And the administrator connected "info@example.com" to "Acme"
    And AlphOne serves and finished its first round
    When somebody moves "Quote for the new lamp" out of the inbox and back
    And AlphOne finishes another round
    Then the workspace "Acme" holds 1 mail
    And Microsoft 365 was asked for 1 raw mail

  Scenario: A server that starts again goes on where it stopped
    Given "maria.perez@example.com" wrote "Quote for the new lamp" to "info@example.com" 2 days ago
    And the administrator connected "info@example.com" to "Acme"
    And AlphOne serves and finished its first round
    When AlphOne stops
    And "maria.perez@example.com" writes "Is the lamp in stock?" to "info@example.com"
    And AlphOne serves
    Then the workspace "Acme" soon holds 2 mails
    And Microsoft 365 was asked for 2 raw mails

  Scenario: A place in the listing that Microsoft forgot starts a new round
    Given "maria.perez@example.com" wrote "Quote for the new lamp" to "info@example.com" 2 days ago
    And the administrator connected "info@example.com" to "Acme"
    And AlphOne serves and finished its first round
    When Microsoft 365 forgets every place in its listings
    And "maria.perez@example.com" writes "Is the lamp in stock?" to "info@example.com"
    Then the workspace "Acme" soon holds 2 mails
    And Microsoft 365 was asked for 2 raw mails
    And the mailbox of "Acme" is soon "connected"

  Scenario: One mail that cannot be downloaded does not hold up the others
    Given "maria.perez@example.com" wrote "Quote for the new lamp" to "info@example.com" 2 days ago
    And "maria.perez@example.com" wrote "Opening hours" to "info@example.com" 3 days ago
    And Microsoft 365 fails the next 2 downloads of "Quote for the new lamp"
    And the administrator connected "info@example.com" to "Acme"
    When AlphOne serves
    Then the contact "Maria Perez" in "Acme" soon holds the mail "Opening hours"
    And the contact "Maria Perez" in "Acme" soon holds the mail "Quote for the new lamp"

  Scenario: A download that never ends does not hold up the others
    Given "maria.perez@example.com" wrote "Quote for the new lamp" to "info@example.com" 2 days ago
    And "maria.perez@example.com" wrote "Opening hours" to "info@example.com" 3 days ago
    And Microsoft 365 never ends a download of "Quote for the new lamp"
    And the administrator connected "info@example.com" to "Acme"
    When AlphOne serves
    Then the contact "Maria Perez" in "Acme" soon holds the mail "Opening hours"
    And the mailbox of "Acme" is soon "connected"
    And the status of "Acme" says "to try again"

  Scenario: AlphOne waits as long as Microsoft asks
    Given the administrator connected "info@example.com" to "Acme"
    And AlphOne serves and finished its first round
    When Microsoft 365 asks for a pause of 1 hour
    Then the mailbox of "Acme" is soon "waiting"
    And the next read of "Acme" is at least 59 minutes away

  Scenario: A client secret that ends shows, and a new one brings the missed mail
    Given a webhook of "Acme" listens for "email.message.received"
    And the administrator connected "info@example.com" to "Acme"
    And AlphOne serves and finished its first round
    When the client secret of "info@example.com" ends
    And "maria.perez@example.com" writes "Is the lamp in stock?" to "info@example.com"
    Then the mailbox of "Acme" is soon "needs attention"
    And the status of "Acme" says "Microsoft rejects the client secret"
    When the administrator connects "info@example.com" to "Acme" with a new client secret
    Then the workspace "Acme" soon holds 1 mail
    And the event "email.message.received" soon carries the mail "Is the lamp in stock?"
    And the mailbox of "Acme" is soon "connected"

  Scenario: A mailbox the app may not read yet is saved and waits
    Given Microsoft 365 does not let the app read "info@example.com"
    And "maria.perez@example.com" wrote "Quote for the new lamp" to "info@example.com" 2 days ago
    When the administrator connects "info@example.com" to "Acme"
    Then the command warns about "New rights can take up to 2 hours"
    And the mailbox of "Acme" is "waiting"
    When Microsoft 365 lets the app read "info@example.com"
    And AlphOne serves
    Then the workspace "Acme" soon holds 1 mail

  Scenario: A right taken away later needs attention
    Given the administrator connected "info@example.com" to "Acme"
    And AlphOne serves and finished its first round
    When Microsoft 365 does not let the app read "info@example.com"
    Then the mailbox of "Acme" is soon "needs attention"

  Scenario: Each workspace keeps the mail of its own mailbox
    Given the workspace "Globex" exists
    And the workspace "Globex" knows "Maria Perez" at "maria.perez@example.com"
    And Microsoft 365 holds the shared mailbox "hello@example.com"
    And "maria.perez@example.com" wrote "Quote for the new lamp" to "info@example.com" 2 days ago
    And "maria.perez@example.com" wrote "Opening hours" to "hello@example.com" 2 days ago
    And the administrator connected "info@example.com" to "Acme"
    And the administrator connected "hello@example.com" to "Globex"
    When AlphOne serves
    Then the contact "Maria Perez" in "Acme" soon holds the mail "Quote for the new lamp"
    And the contact "Maria Perez" in "Globex" soon holds the mail "Opening hours"
    And the workspace "Acme" holds 1 mail
    And the workspace "Globex" holds 1 mail

  Scenario: Connecting another address keeps the mail of the first one
    Given Microsoft 365 holds the shared mailbox "hello@example.com"
    And this mail reached "Acme":
      """
      From: Maria Perez <maria.perez@example.com>
      To: info@example.com
      Subject: A sample
      Date: Mon, 02 Nov 2026 09:00:00 +0000
      Message-ID: <a-sample@example.com>
      Content-Type: text/plain

      Hello
      """
    And "maria.perez@example.com" wrote "Quote for the new lamp" to "hello@example.com" 2 days ago
    When the administrator connects "hello@example.com" to "Acme"
    Then the command warns about "replaces info@example.com"
    When AlphOne serves
    Then the workspace "Acme" soon holds 2 mails
    And the status of "Acme" says "hello@example.com"

  Scenario: A deactivated workspace is not read
    Given the setting "ALPHONE_TENANT_MACHINE_GRACE" holds "0s"
    And the administrator connected "info@example.com" to "Acme"
    And the workspace "Acme" was deactivated a day ago
    And "maria.perez@example.com" wrote "Quote for the new lamp" to "info@example.com" 2 days ago
    When AlphOne serves for 3 poll intervals
    Then the workspace "Acme" keeps no mail and no file
    And the mailbox of "Acme" is "workspace closed"

  Scenario: Two servers fetch each mail once
    Given Microsoft 365 holds 40 mails from "maria.perez@example.com" to "info@example.com"
    And the administrator connected "info@example.com" to "Acme"
    When two AlphOne servers serve over one database
    Then the workspace "Acme" soon holds 40 mails
    And Microsoft 365 was asked for 40 raw mails

  Scenario: Disconnecting stops the reading and keeps the mail
    Given "maria.perez@example.com" wrote "Quote for the new lamp" to "info@example.com" 2 days ago
    And the administrator connected "info@example.com" to "Acme"
    And AlphOne serves and finished its first round
    When the administrator disconnects the mailbox of "Acme"
    And "maria.perez@example.com" writes "Is the lamp in stock?" to "info@example.com"
    And AlphOne serves for 3 poll intervals
    Then the workspace "Acme" holds 1 mail
    And the mailbox of "Acme" is "not connected"
