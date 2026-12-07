Feature: Seeding is rejected while a mail relay is set
  The demo logins share one public password, and a mail relay can reach
  real inboxes. So while ALPHONE_SMTP_HOST holds a value, seed and its
  preview exit 1 before they write anything, unless the operator passes
  -allow-mail-relay.

  Background:
    Given the settings point at an empty database

  Scenario: Seeding and its preview are rejected while a mail relay is set
    Given the setting "ALPHONE_SMTP_HOST" holds "smtp.example.com"
    When the operator runs "seed"
    Then the command exits with code 1
    And the error says "alphone: seed: ALPHONE_SMTP_HOST is set, pass -allow-mail-relay to store the demo data anyway"
    And the database holds no schema
    When the operator runs "seed -yes"
    Then the command exits with code 1
    And the error says "alphone: seed: ALPHONE_SMTP_HOST is set, pass -allow-mail-relay to store the demo data anyway"
    And the database holds no schema

  Scenario: Seeding with -allow-mail-relay stores the demo data while a mail relay is set
    Given the setting "ALPHONE_SMTP_HOST" holds "smtp.example.com"
    And the setting "ALPHONE_SMTP_FROM" holds "crm@example.com"
    And the setting "ALPHONE_PUBLIC_URL" holds "https://crm.example.com"
    When the operator runs "seed -yes -allow-mail-relay"
    Then the command succeeds
    And the database holds the demo data

  Scenario: A mail relay of only spaces counts as unset
    Given the setting "ALPHONE_SMTP_HOST" holds "   "
    When the operator runs "seed -yes"
    Then the command succeeds
    And the database holds the demo data
