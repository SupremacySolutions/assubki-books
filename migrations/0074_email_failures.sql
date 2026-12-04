-- Emails Resend refused (or that could not be sent at all), kept whole so the
-- owner can see what each was and send it again from the portal.
--
-- Before this the shop kept only the last error and a count: an order
-- confirmation refused for being over the free plan's 100 a day was simply
-- lost, and nobody could say which customers had not heard. Emails that
-- already retry by themselves (arrival notices, pre-order mailings, stock
-- alerts, book requests, review invites, payment reminders) are not kept here.
--
-- Rows hold a customer's address and the email's text, so they go after
-- thirty days (email.ts prunes as it adds).
CREATE TABLE IF NOT EXISTS email_failures (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  to_addr      TEXT    NOT NULL,
  subject      TEXT    NOT NULL,
  html         TEXT    NOT NULL,
  body_text    TEXT    NOT NULL,
  reply_to     TEXT,
  -- ASB-XXXX taken from the subject, to show the order beside it.
  order_ref    TEXT,
  reason       TEXT    NOT NULL,
  -- 1 when Resend refused it for being over the daily or monthly limit.
  over_limit   INTEGER NOT NULL DEFAULT 0,
  failed_at    INTEGER NOT NULL DEFAULT (unixepoch()),
  attempts     INTEGER NOT NULL DEFAULT 1,
  last_try_at  INTEGER NOT NULL DEFAULT (unixepoch()),
  -- Set when it finally went, or when the owner dismissed it. Claimed by
  -- setting resent_at first, so a double press cannot send it twice.
  resent_at    INTEGER,
  dismissed_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_email_failures_waiting
  ON email_failures (failed_at) WHERE resent_at IS NULL AND dismissed_at IS NULL;
