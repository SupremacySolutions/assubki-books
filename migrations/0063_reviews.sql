-- Book reviews from customers who bought the book (src/lib/reviews.ts).
--
-- Written from the customer's own order page once the order is finished, so
-- every review is a verified purchase; one per book per order. Nothing shows
-- until the owner publishes it in the portal.
--
-- `order_id` is SET NULL, not CASCADE: completed orders are deleted after two
-- years (order-retention.ts) and a review is the customer's words about a
-- book, which should outlive the paperwork. `verified` keeps the fact after
-- the link is gone. `author_name` is what the page shows ("Aisha K."), chosen
-- by the customer; the order's full name and email never leave the order.

CREATE TABLE reviews (
  id           INTEGER PRIMARY KEY,
  book_id      INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  order_id     INTEGER REFERENCES orders(id) ON DELETE SET NULL,
  rating       INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body         TEXT,
  author_name  TEXT NOT NULL,
  verified     INTEGER NOT NULL DEFAULT 1,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'published', 'hidden')),
  reply        TEXT,
  created_at   INTEGER NOT NULL DEFAULT (unixepoch()),
  published_at INTEGER,
  UNIQUE (order_id, book_id)
);

CREATE INDEX reviews_book ON reviews(book_id, status);
CREATE INDEX reviews_status ON reviews(status, created_at);

-- Book cards show a rating, and catalogue pages are cached under
-- catalogue_version (0051). Only what changes a published rating moves it:
-- a pending review arriving, or a reply being written, does not.
CREATE TRIGGER catalogue_version_reviews_insert AFTER INSERT ON reviews
WHEN NEW.status = 'published'
BEGIN
  UPDATE catalogue_version SET n = n + 1 WHERE id = 1;
END;
CREATE TRIGGER catalogue_version_reviews_update AFTER UPDATE ON reviews
WHEN OLD.status IS NOT NEW.status OR OLD.rating IS NOT NEW.rating
BEGIN
  UPDATE catalogue_version SET n = n + 1 WHERE id = 1;
END;
CREATE TRIGGER catalogue_version_reviews_delete AFTER DELETE ON reviews
WHEN OLD.status = 'published'
BEGIN
  UPDATE catalogue_version SET n = n + 1 WHERE id = 1;
END;

-- When this order's customer was asked to review their books - by the
-- finished-order email, or from the portal's "ask past customers". Asked once,
-- never twice.
ALTER TABLE orders ADD COLUMN review_invited_at INTEGER;
