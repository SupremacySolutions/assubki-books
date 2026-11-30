-- Choices: one listing sold in colours, sizes, bindings or editions.
--
-- Until now the shop knew two ways to sell a listing: as one thing, or as a set
-- of volumes bought whole or in parts. A Qur'an printed in four colours is
-- neither, and the only tool that offered "pick one of these" was the set
-- builder - so the 13-line Mushaf went up as a "4 volume set" whose "complete
-- set" was all four colours for the price of one, whose parts the shop called
-- "Volume 1" to "Volume 4" whatever the owner had named them, and whose colours
-- could not be counted separately because a set's shelf is one count per volume
-- restocked all at once.
--
-- A choice is the third way. The listing customers browse is the **parent**: it
-- has the title, photos, description, shelves, multi-buy offers and channel
-- post, and it says what the choice is ("Colour"). Each choice is an ordinary
-- `books` row pointing at it, for the same reason set parts are: holds, the
-- ledger, cancellation, the expiry sweep, the basket and stock alerts keep
-- working without learning anything new. A choice has its own stock and price;
-- nothing is pooled.
--
-- Choice rows carry set_part = 1. That column now means "sold only through
-- another listing's picker" rather than strictly "part of a set", which is what
-- every NOT_A_PART filter in src/lib/db.ts was actually protecting: the
-- catalogue, search, the sitemap, the feed and the owner's list all hide a
-- choice with no further change.

-- On the parent: what the choices are called ("Colour", "Size", "Binding").
-- Non-null is what makes a listing a choice listing.
ALTER TABLE books ADD COLUMN choice_name TEXT;

-- On a choice: the listing it is a choice of.
ALTER TABLE books ADD COLUMN choice_of INTEGER REFERENCES books(id);

-- The short name in the picker - "Green", "Hardback". Also used by set parts,
-- whose picker used to ignore the name the owner typed and print "Volume 2".
ALTER TABLE books ADD COLUMN choice_label TEXT;

-- Where a choice sits in the picker.
ALTER TABLE books ADD COLUMN choice_sort INTEGER NOT NULL DEFAULT 0;

-- Which of the parent's photos shows this choice. Optional; the parent's cover
-- is shown otherwise.
ALTER TABLE books ADD COLUMN choice_image_id INTEGER REFERENCES book_images(id) ON DELETE SET NULL;

-- On the parent, kept by the triggers below: how many choices are on offer and
-- the cheapest and dearest of them, so a card can say "4 colours" and "from
-- £7" without reading the choices. The read budget is why this is stored: a
-- correlated subquery per card is the shape of thing that once spent 95% of it.
ALTER TABLE books ADD COLUMN choice_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE books ADD COLUMN choice_min_pence INTEGER;
ALTER TABLE books ADD COLUMN choice_max_pence INTEGER;

-- Other editions of the same book, kept as separate listings and linked: the
-- A4 and the A5 Mushaf. `edition_group` is shared by every listing in the
-- group (the id of the one that started it); `edition_name` is what differs
-- ("Size") and `edition_label` is this listing's value of it ("A4").
ALTER TABLE books ADD COLUMN edition_group INTEGER;
ALTER TABLE books ADD COLUMN edition_name TEXT;
ALTER TABLE books ADD COLUMN edition_label TEXT;

CREATE INDEX idx_books_choice_of ON books(choice_of);
CREATE INDEX idx_books_edition_group ON books(edition_group);

-- ---------------------------------------------------------------------------
-- The parent's own stock is what its choices can sell.
--
-- The parent is never sold itself - checkout refuses it - so its `stock` would
-- otherwise be a meaningless zero, and everything in the shop that reads
-- `stock - reserved` would call a listing with three colours on the shelf out
-- of stock: the card, "in stock only", the sort that sinks sold-out titles, the
-- shelf counts, the channel post. Rather than teach each of them about
-- choices, the parent's stock is kept equal to the sum of what its choices have
-- free, by trigger, so every one of those reads is already right.
--
-- `reserved` on the parent stays zero. Nothing ever holds the parent, and the
-- suite's invariant - `reserved` equals its ledger - holds on it trivially.
--
-- Removed choices are archived, and a choice in the bin is not on offer; both
-- are left out. Draft choices count: they follow the parent's own status, and a
-- draft parent is not in the shop anyway.
-- ---------------------------------------------------------------------------

CREATE TRIGGER books_choice_summary_insert AFTER INSERT ON books
WHEN NEW.choice_of IS NOT NULL
BEGIN
  UPDATE books SET
    stock = COALESCE((SELECT SUM(c.stock - c.reserved) FROM books c
                       WHERE c.choice_of = NEW.choice_of AND c.status <> 'archived'
                         AND c.deleted_at IS NULL), 0),
    choice_count = (SELECT COUNT(*) FROM books c
                     WHERE c.choice_of = NEW.choice_of AND c.status <> 'archived'
                       AND c.deleted_at IS NULL),
    choice_min_pence = (SELECT MIN(c.price_pence) FROM books c
                         WHERE c.choice_of = NEW.choice_of AND c.status <> 'archived'
                           AND c.deleted_at IS NULL),
    choice_max_pence = (SELECT MAX(c.price_pence) FROM books c
                         WHERE c.choice_of = NEW.choice_of AND c.status <> 'archived'
                           AND c.deleted_at IS NULL)
  WHERE id = NEW.choice_of;
END;

CREATE TRIGGER books_choice_summary_update
AFTER UPDATE OF stock, reserved, status, deleted_at, price_pence, choice_of ON books
WHEN NEW.choice_of IS NOT NULL OR OLD.choice_of IS NOT NULL
BEGIN
  UPDATE books SET
    stock = COALESCE((SELECT SUM(c.stock - c.reserved) FROM books c
                       WHERE c.choice_of = books.id AND c.status <> 'archived'
                         AND c.deleted_at IS NULL), 0),
    choice_count = (SELECT COUNT(*) FROM books c
                     WHERE c.choice_of = books.id AND c.status <> 'archived'
                       AND c.deleted_at IS NULL),
    choice_min_pence = (SELECT MIN(c.price_pence) FROM books c
                         WHERE c.choice_of = books.id AND c.status <> 'archived'
                           AND c.deleted_at IS NULL),
    choice_max_pence = (SELECT MAX(c.price_pence) FROM books c
                         WHERE c.choice_of = books.id AND c.status <> 'archived'
                           AND c.deleted_at IS NULL)
  WHERE id IN (NEW.choice_of, OLD.choice_of);
END;

CREATE TRIGGER books_choice_summary_delete AFTER DELETE ON books
WHEN OLD.choice_of IS NOT NULL
BEGIN
  UPDATE books SET
    stock = COALESCE((SELECT SUM(c.stock - c.reserved) FROM books c
                       WHERE c.choice_of = OLD.choice_of AND c.status <> 'archived'
                         AND c.deleted_at IS NULL), 0),
    choice_count = (SELECT COUNT(*) FROM books c
                     WHERE c.choice_of = OLD.choice_of AND c.status <> 'archived'
                       AND c.deleted_at IS NULL),
    choice_min_pence = (SELECT MIN(c.price_pence) FROM books c
                         WHERE c.choice_of = OLD.choice_of AND c.status <> 'archived'
                           AND c.deleted_at IS NULL),
    choice_max_pence = (SELECT MAX(c.price_pence) FROM books c
                         WHERE c.choice_of = OLD.choice_of AND c.status <> 'archived'
                           AND c.deleted_at IS NULL)
  WHERE id = OLD.choice_of;
END;

-- The parent is never held. Checkout already refuses it (`sellable` leaves it
-- out); this covers every other writer, the way the set-pool guard does.
CREATE TRIGGER books_choice_parent_not_held
BEFORE UPDATE OF reserved, reserved_incoming ON books
WHEN NEW.choice_name IS NOT NULL
 AND (NEW.reserved > OLD.reserved OR NEW.reserved_incoming > OLD.reserved_incoming)
BEGIN
  SELECT RAISE(ABORT, 'choice listing held directly');
END;

-- A listing is sold one way. A set member that was also a choice, or a choice
-- listing that was also a set, would have two answers to "how many can be had"
-- and the pool trigger and the summary trigger would each believe theirs.
CREATE TRIGGER books_one_way_to_sell
BEFORE UPDATE OF set_id, choice_name, choice_of ON books
WHEN NEW.set_id IS NOT NULL AND (NEW.choice_name IS NOT NULL OR NEW.choice_of IS NOT NULL)
BEGIN
  SELECT RAISE(ABORT, 'a listing is a set or has choices, not both');
END;

-- ---------------------------------------------------------------------------
-- Set parts get their names back.
--
-- The builder stored the name the owner typed as the part's whole title -
-- "Brown", "Volume 2" - and the shop then ignored it and printed the volume
-- range. From here the name is the part's picker label, and its title is the
-- listing's title with the name after it, which is what an order line, an
-- invoice and the basket need: "Green" alone tells the owner nothing about
-- which book was bought.
--
-- Only parts the builder made: no description and no photos. A listing adopted
-- into a set already has a full title of its own and keeps it; its label stays
-- empty and the picker shows its volume range, as it always has.
-- ---------------------------------------------------------------------------
UPDATE books
   SET choice_label = title,
       title = (SELECT w.title FROM books w
                 WHERE w.set_id = books.set_id AND w.set_part = 0 AND w.deleted_at IS NULL
                 ORDER BY w.id LIMIT 1) || ' - ' || title
 WHERE set_id IS NOT NULL AND set_part = 1
   AND (description_html IS NULL OR TRIM(description_html) = '')
   AND NOT EXISTS (SELECT 1 FROM book_images i WHERE i.book_id = books.id)
   AND EXISTS (SELECT 1 FROM books w
                WHERE w.set_id = books.set_id AND w.set_part = 0 AND w.deleted_at IS NULL);
