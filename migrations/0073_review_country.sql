-- The country a review was written from, shown in the corner of the review.
--
-- Taken from the order when the review is saved and kept on the review, so it
-- survives the order being tidied away and public pages need no join. A
-- collection is picked up in the UK. 'OTHER' (a country the checkout did not
-- list) and a missing address leave it empty, and nothing is shown.
--
-- Reviews written before this are left empty on purpose: their writers were
-- not told a country would appear beside them.
ALTER TABLE reviews ADD COLUMN country TEXT;
ALTER TABLE shop_reviews ADD COLUMN country TEXT;

-- An anonymous order review rates its books as 'Verified customer' (see
-- ANONYMOUS_NAME in src/lib/shop-reviews.ts); those carry no country.
CREATE TRIGGER reviews_country AFTER INSERT ON reviews
WHEN NEW.country IS NULL AND NEW.order_id IS NOT NULL AND NEW.author_name <> 'Verified customer'
BEGIN
  UPDATE reviews SET country = (
    SELECT CASE WHEN o.fulfilment = 'collection' THEN 'GB'
                WHEN o.address_country GLOB '[A-Z][A-Z]' THEN o.address_country END
      FROM orders o WHERE o.id = NEW.order_id)
   WHERE id = NEW.id;
END;

CREATE TRIGGER shop_reviews_country AFTER INSERT ON shop_reviews
WHEN NEW.country IS NULL AND NEW.order_id IS NOT NULL
BEGIN
  UPDATE shop_reviews SET country = (
    SELECT CASE WHEN o.fulfilment = 'collection' THEN 'GB'
                WHEN o.address_country GLOB '[A-Z][A-Z]' THEN o.address_country END
      FROM orders o WHERE o.id = NEW.order_id)
   WHERE id = NEW.id;
END;
