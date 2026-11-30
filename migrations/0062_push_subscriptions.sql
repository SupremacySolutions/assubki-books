-- Phone and browser notifications for an order (src/lib/push.ts).
--
-- One row per browser following one order. There are no customer accounts, so
-- a subscription belongs to an order, not a person: the order page's token is
-- what allowed it, and it goes when the order goes.
--
-- `endpoint` is the push service URL the browser chose; `p256dh` and `auth` are
-- the browser's public key and secret, needed to encrypt each message for it.
-- None of them identify the customer or open anything on this site.

CREATE TABLE push_subscriptions (
  id         INTEGER PRIMARY KEY,
  order_id   INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  endpoint   TEXT NOT NULL,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  failures   INTEGER NOT NULL DEFAULT 0,
  UNIQUE (order_id, endpoint)
);
