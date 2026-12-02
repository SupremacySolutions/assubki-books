-- Reviews of the shop, one per order (src/lib/shop-reviews.ts).
--
-- Replaces asking for a review of every book: a customer with eight books
-- writes one review of how the order went - stars, a few tapped phrases,
-- optional words - and may rate the books with a star each, which are stored
-- in `reviews` (0063) and publish together with this.
--
-- `author_name` is the name they chose to show, kept even when they posted
-- anonymously so the owner can still see who said it; `anonymous` decides
-- what the public sees ("Verified customer"). `books` is how many copies the
-- order had, shown as "3 books" so readers can tell a parent from a madrasah.
-- `order_id` is SET NULL: completed orders are deleted after two years, and
-- the review outlives the paperwork.

CREATE TABLE shop_reviews (
  id           INTEGER PRIMARY KEY,
  order_id     INTEGER UNIQUE REFERENCES orders(id) ON DELETE SET NULL,
  rating       INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  tags         TEXT,
  body         TEXT,
  author_name  TEXT NOT NULL,
  anonymous    INTEGER NOT NULL DEFAULT 0,
  books        INTEGER NOT NULL DEFAULT 0,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'published', 'hidden')),
  reply        TEXT,
  created_at   INTEGER NOT NULL DEFAULT (unixepoch()),
  published_at INTEGER
);

CREATE INDEX shop_reviews_status ON shop_reviews(status, created_at);
