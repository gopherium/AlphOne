Feature: Invitations and resends stop at their limits
  Each inviting account and each workspace may send only so many
  invitations and so many resends in one window. Invitations and resends
  are counted apart, and a call past a limit is rejected before anything
  is written or mailed, with the same answer for every address.

  Background:
    Given a running AlphOne holding an admin and a mail relay
    And invitations are limited to 2 per account and 3 per workspace
    And resends are limited to 1 per account and 2 per workspace

  Scenario: An invitation past the account limit is rejected
    Given the admin invited "first@example.com" as "Maria Perez"
    And the admin invited "second@example.com" as "Maria Perez"
    When the admin invites "past-the-limit@example.com" as "Maria Perez"
    Then the call is rejected as past the invitation limit
    And the relay holds 2 mails
    And no account answers to "past-the-limit@example.com"

  Scenario: Resends keep their own count
    Given the admin invited "first@example.com" as "Maria Perez"
    And the admin invited "second@example.com" as "Maria Perez"
    When the admin resends the invitation to "first@example.com"
    Then the resend answers delivered
    And the relay holds 3 mails
    When the admin resends the invitation to "second@example.com"
    Then the call is rejected as past the invitation limit
    And the relay holds 3 mails

  Scenario: A second admin of the same workspace stops at the workspace limit
    Given the admin invited "first@example.com" as "Maria Perez"
    And the admin invited "second@example.com" as "Maria Perez"
    And a second admin stands in the same workspace
    And the second admin invited "third@example.com" as "Maria Perez"
    When the second admin invites "past-the-limit@example.com" as "Maria Perez"
    Then the call is rejected as past the invitation limit
    And the relay holds 3 mails
    And no account answers to "past-the-limit@example.com"

  Scenario Outline: Past the limit every address gets the same rejection
    Given the admin invited "activated@example.com" as "Maria Perez"
    And the invited person activated with the password "correct horse battery"
    And the admin invited "pending@example.com" as "Maria Perez"
    When the admin invites "<address>" as "Maria Perez"
    Then the call is rejected as past the invitation limit
    And the relay holds 2 mails

    Examples:
      | address               |
      | unknown@example.com   |
      | pending@example.com   |
      | activated@example.com |
