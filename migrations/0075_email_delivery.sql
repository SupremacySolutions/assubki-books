-- Emails Resend accepted but that never arrived.
--
-- The box of emails that did not go (0074) only caught refusals. On
-- 4 December 2026 a customer typed "hormail.com" for "hotmail.com": Resend
-- took all three of his emails and every one sat at "Delivery Delayed", and
-- nothing in the portal said so. Resend reports what happens after it takes
-- an email to a webhook (/api/email-events), so the shop now keeps a short
-- copy of each customer email about an order, and a bounce or a delay puts that
-- copy in the box beside the refusals, to be sent again once the address is
-- put right.
--
-- Copies hold a customer's address and the email's text, so they go after
-- seven days (pruneSentEmails, run by the sweeper): a bounce or a delay is
-- reported within hours.
CREATE TABLE IF NOT EXISTS email_sent (
  resend_id  TEXT    PRIMARY KEY,
  to_addr    TEXT    NOT NULL,
  subject    TEXT    NOT NULL,
  html       TEXT    NOT NULL,
  body_text  TEXT    NOT NULL,
  reply_to   TEXT,
  order_ref  TEXT,
  sent_at    INTEGER NOT NULL DEFAULT (unixepoch()),
  -- Set by Resend's delivery report. Reports can arrive out of order, so a
  -- delay reported after the delivery must not put it in the box.
  delivered_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_email_sent_at ON email_sent (sent_at);

-- What went wrong: 'refused' by Resend (as before), 'bounced' by the
-- customer's mail server, or 'delayed' - not delivered yet, which a delivery
-- later clears by itself.
ALTER TABLE email_failures ADD COLUMN kind TEXT NOT NULL DEFAULT 'refused';
-- Resend's id for the send that bounced or was delayed, so one email is one row.
ALTER TABLE email_failures ADD COLUMN resend_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_email_failures_resend_id
  ON email_failures (resend_id) WHERE resend_id IS NOT NULL;
