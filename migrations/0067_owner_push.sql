-- Phone notifications for the owner (src/lib/owner-push.ts).
--
-- One row per device the owner turned notifications on for. Unlike a
-- customer's subscription it belongs to no order: it is the portal's. The
-- endpoint identifies the device to its push service; `label` is what the
-- owner sees in Settings ("iPhone", "Chrome on a Mac").
CREATE TABLE owner_push_subscriptions (
  id         INTEGER PRIMARY KEY,
  endpoint   TEXT NOT NULL UNIQUE,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  label      TEXT NOT NULL DEFAULT 'This device',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  last_ok_at INTEGER,
  failures   INTEGER NOT NULL DEFAULT 0
);

-- When the owner was warned a shelf hold has six hours left, so the sweep
-- warns once per hold rather than every quarter of an hour.
ALTER TABLE orders ADD COLUMN hold_warned_at INTEGER;
