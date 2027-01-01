-- SPDX-License-Identifier: Elastic-2.0

-- +goose Up
CREATE TABLE plugin_email.mailbox_connections (
    mailbox_id uuid PRIMARY KEY REFERENCES plugin_email.mailboxes (id),
    tenant_id uuid NOT NULL REFERENCES core.tenants (id),
    provider text NOT NULL CHECK (provider IN ('microsoft')),
    address text NOT NULL,
    provider_config jsonb NOT NULL,
    provider_secret bytea,
    sync_cursor text NOT NULL DEFAULT '',
    skipped_refs text[] NOT NULL DEFAULT '{}',
    restarted_rounds integer NOT NULL DEFAULT 0,
    listed_mails integer NOT NULL DEFAULT 0,
    matched_mails integer NOT NULL DEFAULT 0,
    backfill_before timestamptz NOT NULL,
    next_poll_at timestamptz NOT NULL,
    leased_until timestamptz,
    lease_token uuid,
    round_started_at timestamptz,
    last_polled_at timestamptz,
    last_progress_at timestamptz NOT NULL,
    gap_start timestamptz,
    gap_end timestamptz,
    last_error text NOT NULL DEFAULT '',
    failed_polls integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX mailbox_connections_address_idx
    ON plugin_email.mailbox_connections (provider, (provider_config ->> 'tenant_id'), address);
CREATE INDEX mailbox_connections_next_poll_at_idx ON plugin_email.mailbox_connections (next_poll_at, mailbox_id);

ALTER TABLE plugin_email.failed_mail DROP CONSTRAINT failed_mail_reason_check;
ALTER TABLE plugin_email.failed_mail ADD CONSTRAINT failed_mail_reason_check
    CHECK (reason IN (
        'permanent_database_error', 'temporary_database_error', 'file_store_error',
        'provider_error', 'not_found', 'interrupted', 'too_slow', 'panic'
    ));
ALTER TABLE plugin_email.failed_mail
    ADD COLUMN received_at timestamptz,
    ADD COLUMN sent_copy boolean NOT NULL DEFAULT false,
    ADD COLUMN backfill boolean NOT NULL DEFAULT false,
    ADD COLUMN provider_thread_id text NOT NULL DEFAULT '',
    ADD COLUMN unfinished_attempts integer NOT NULL DEFAULT 0,
    ADD COLUMN next_attempt_at timestamptz;
CREATE INDEX failed_mail_next_attempt_at_idx
    ON plugin_email.failed_mail (tenant_id, mailbox_id, next_attempt_at)
    WHERE next_attempt_at IS NOT NULL;

-- +goose Down
DELETE FROM plugin_email.failed_mail
    WHERE reason IN ('provider_error', 'not_found', 'interrupted', 'too_slow', 'panic');
DROP INDEX plugin_email.failed_mail_next_attempt_at_idx;
ALTER TABLE plugin_email.failed_mail
    DROP COLUMN next_attempt_at,
    DROP COLUMN unfinished_attempts,
    DROP COLUMN provider_thread_id,
    DROP COLUMN backfill,
    DROP COLUMN sent_copy,
    DROP COLUMN received_at;
ALTER TABLE plugin_email.failed_mail DROP CONSTRAINT failed_mail_reason_check;
ALTER TABLE plugin_email.failed_mail ADD CONSTRAINT failed_mail_reason_check
    CHECK (reason IN ('permanent_database_error', 'temporary_database_error', 'file_store_error'));
DROP TABLE plugin_email.mailbox_connections;
