-- A set whose books come in parts.
--
-- "al Arabiyyah Bayna Yadayk" is eight volumes, but nobody calls them that:
-- it is four books of two parts each, and the owner thinks of the third
-- volume as 2:1 - book 2, part 1. The part builder only understood flat
-- volume numbers, so 2:1 typed into its From and To boxes became "from 2 to
-- 1" and was refused, and 1:2 slipped through meaning volumes 1-2.
--
-- How a set is stored does not change. Every part is still a range of
-- volumes (books.set_from / set_to) and the pool is still one row per volume
-- (book_set_stock). This only remembers how the owner numbers them, so the
-- editor of a set that is already selling can keep showing and accepting
-- book:part. NULL is the ordinary flat set, which is every set until now.
ALTER TABLE book_sets ADD COLUMN parts_per_book INTEGER
  CHECK (parts_per_book IS NULL OR parts_per_book >= 2);
