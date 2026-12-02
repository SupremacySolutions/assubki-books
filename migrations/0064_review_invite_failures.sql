-- How many times a review request to this order's customer could not be
-- delivered (src/lib/reviews.ts). Twice, and the order is set aside and
-- reported in the portal instead of being retried for ever - a bounced
-- address must not keep taking a place in every batch of "Ask past
-- customers".
ALTER TABLE orders ADD COLUMN review_invite_failures INTEGER NOT NULL DEFAULT 0;
