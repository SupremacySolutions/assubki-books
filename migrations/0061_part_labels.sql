-- Set parts the builder made get their names back - this time all of them.
--
-- 0060 gave a builder-made part its picker label and a title that says which
-- book it belongs to ("Arabi ka Muallim - Volume 2" rather than "Volume 2", the
-- whole of what an order line used to say). It recognised those parts by having
-- no description *and no photos*, and in production every one of them has a
-- photo: the owner added a cover to each part from its own page. So it reached
-- none of them.
--
-- The description alone is the signal. The builder never writes one, and the
-- listings adopted into a set - the Tantawi books, the Hidayah halves - were
-- listings in their own right with descriptions and full titles of their own,
-- which they keep.
--
-- Only rows still without a label, so running this after 0060 changes nothing
-- 0060 already did, and a database where the builder has since named its parts
-- is left as it is.
UPDATE books
   SET choice_label = title,
       title = (SELECT w.title FROM books w
                 WHERE w.set_id = books.set_id AND w.set_part = 0 AND w.deleted_at IS NULL
                 ORDER BY w.id LIMIT 1) || ' - ' || title
 WHERE set_id IS NOT NULL AND set_part = 1 AND choice_label IS NULL
   AND (description_html IS NULL OR TRIM(description_html) = '')
   AND EXISTS (SELECT 1 FROM books w
                WHERE w.set_id = books.set_id AND w.set_part = 0 AND w.deleted_at IS NULL);
