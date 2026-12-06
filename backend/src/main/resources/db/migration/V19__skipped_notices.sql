-- SKIPPED notices (ADR-0034). SKIPPED: the notice was not sent because SMS is explicitly disabled
-- (skip_reason 'SMS_DISABLED'). It is final, like SENT, FAILED and EXPIRED, and it is never sent
-- later, whatever the SMS setting becomes. No backfill: existing notices keep their status.
ALTER TYPE notification_status ADD VALUE 'SKIPPED';

-- Statuses are compared as text below: PostgreSQL does not let the transaction that adds an enum
-- value use it. ck_notification_final (V14) already makes every status but PENDING final.
ALTER TABLE notifications
 ADD COLUMN skipped_at TIMESTAMPTZ,
 ADD COLUMN skip_reason VARCHAR(40),
 ADD CONSTRAINT ck_notification_skipped CHECK (
   (status::text = 'SKIPPED') = (skipped_at IS NOT NULL)
   AND (status::text = 'SKIPPED') = (skip_reason IS NOT NULL)),
 ADD CONSTRAINT ck_notification_skip_reason CHECK (skip_reason IS NULL OR skip_reason IN ('SMS_DISABLED')),
 -- A skipped notice was never handed to a provider and never failed.
 ADD CONSTRAINT ck_notification_skipped_unsent CHECK (
   status::text <> 'SKIPPED'
   OR (sent_at IS NULL AND provider IS NULL AND provider_message_id IS NULL
       AND failed_at IS NULL AND failure_code IS NULL));
