-- A customer message clears this when it lands, even in the same second.
ALTER TABLE orders ADD COLUMN owner_dismissed_at INTEGER;
