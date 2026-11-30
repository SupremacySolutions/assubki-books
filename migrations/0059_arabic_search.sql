-- Arabic titles the search can find however they are spelled.
--
-- On the live site in November 2026 "أصول الشاشي" found nothing while "اصول
-- الشاشي" found three books, "الأدب المفرد" found nothing while "الادب المفرد"
-- found three, and "هداية" found two of the eight that "الهداية" did. Three
-- things in the index caused it:
--
-- - unicode61's remove_diacritics folds Latin accents only. To it أ إ آ and ا
--   are four different letters, as are ة/ه and ى/ي. Most of the catalogue was
--   entered without hamzas and most people type them, so each side missed the
--   other.
-- - Vowel marks and tatweel are not letters to the tokenizer, so it splits a
--   word at each one: "كِتَابُ" was indexed as "ك", "ت" and "اب".
-- - FTS matches the start of a word, so "هداية" can never reach "الهداية".
--
-- So the index stops reading the Arabic and Urdu titles as typed and reads
-- `native_search` instead: the titles, and the new Arabic author, folded by
-- the table in src/lib/arabic.ts (the expression below is generated from it,
-- and scripts/test-arabic-search.mjs checks the two still agree), written
-- twice - once as it is, and once with the article taken off each word. The
-- query side folds the same way (`ftsQuery` in db.ts), so "الهداية",
-- "الهدايه" and "هداية" all find the book.
--
-- Both new columns are VIRTUAL: computed when FTS reads them, on rebuild and in
-- the triggers, and never stored. They cost no rows.
--
-- Rebuilt rather than altered for the reason 0031 and 0046 give: fts5 has no
-- ADD COLUMN, and the index is external content, so 'rebuild' regenerates it
-- from `books`. The update trigger's column list carries the warning from
-- 0038: miss a column there and edits to it silently stop reaching the index.
-- `author_ar` is in it.

-- The author's name in Arabic, entered in the portal. Arabic searches name
-- the author as often as the title, in Arabic script: "الطحاوي", not "Imam
-- Tahawi".
ALTER TABLE books ADD COLUMN author_ar TEXT;

-- Two titles that stored their own breakage. Tatweel is decoration (one live
-- title was "كـشـف الـظـنـون"), and a vowel mark at the very start of a title
-- is a slip of the keyboard ("ٍقطف الازهار"). The portal cleans both on save
-- from now on - `cleanArabicField` in src/lib/arabic.ts.
UPDATE books SET title_ar = trim(replace(title_ar, char(1600), ''))
 WHERE instr(title_ar, char(1600)) > 0;
UPDATE books SET title_ur = trim(replace(title_ur, char(1600), ''))
 WHERE instr(title_ur, char(1600)) > 0;
UPDATE books SET title_ar = ltrim(title_ar, char(1611,1612,1613,1614,1615,1616,1617,1618,1619,1620,1621,1622,1623,1624,1625,1626,1627,1628,1629,1630,1631,1648))
 WHERE unicode(title_ar) BETWEEN 1611 AND 1631 OR unicode(title_ar) = 1648;

ALTER TABLE books ADD COLUMN native_folded TEXT GENERATED ALWAYS AS (
  replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace((coalesce(title_ar,'') || ' ' || coalesce(title_ur,'') || ' ' || coalesce(author_ar,'')),char(1611),''),char(1612),''),char(1613),''),char(1614),''),char(1615),''),char(1616),''),char(1617),''),char(1618),''),char(1619),''),char(1620),''),char(1621),''),char(1622),''),char(1623),''),char(1624),''),char(1625),''),char(1626),''),char(1627),''),char(1628),''),char(1629),''),char(1630),''),char(1631),''),char(1648),''),char(1750),''),char(1751),''),char(1752),''),char(1753),''),char(1754),''),char(1755),''),char(1756),''),char(1757),''),char(1758),''),char(1759),''),char(1760),''),char(1761),''),char(1762),''),char(1763),''),char(1764),''),char(1765),''),char(1766),''),char(1767),''),char(1768),''),char(1769),''),char(1770),''),char(1771),''),char(1772),''),char(1773),''),char(1600),''),char(1571),char(1575)),char(1573),char(1575)),char(1570),char(1575)),char(1649),char(1575)),char(1577),char(1607)),char(1731),char(1607)),char(1729),char(1607)),char(1726),char(1607)),char(1609),char(1610)),char(1740),char(1610)),char(1746),char(1610)),char(1574),char(1610)),char(1705),char(1603)),char(1572),char(1608))
) VIRTUAL;

ALTER TABLE books ADD COLUMN native_search TEXT GENERATED ALWAYS AS (
  native_folded || ' ' || replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(' ' || native_folded || ' ','(',' '),')',' '),'[',' '),']',' '),'،',' '),'-',' '),'/',' '),':',' '),'.',' '),' وال',' '),' بال',' '),' فال',' '),' كال',' '),' لل',' '),' ال',' ')
) VIRTUAL;

DROP TRIGGER IF EXISTS books_fts_insert;
DROP TRIGGER IF EXISTS books_fts_delete;
DROP TRIGGER IF EXISTS books_fts_update;
DROP TABLE IF EXISTS books_fts;

CREATE VIRTUAL TABLE books_fts USING fts5(
  title,
  native_search,
  author,
  publisher,
  description_html,
  content = 'books',
  content_rowid = 'id',
  tokenize = 'unicode61 remove_diacritics 2'
);

INSERT INTO books_fts(books_fts) VALUES ('rebuild');

CREATE TRIGGER books_fts_insert AFTER INSERT ON books BEGIN
  INSERT INTO books_fts(rowid, title, native_search, author, publisher, description_html)
  VALUES (new.id, new.title, new.native_search, new.author, new.publisher, new.description_html);
END;

CREATE TRIGGER books_fts_delete AFTER DELETE ON books BEGIN
  INSERT INTO books_fts(books_fts, rowid, title, native_search, author, publisher, description_html)
  VALUES ('delete', old.id, old.title, old.native_search, old.author, old.publisher, old.description_html);
END;

CREATE TRIGGER books_fts_update
AFTER UPDATE OF title, title_ar, title_ur, author_ar, author, publisher, description_html ON books BEGIN
  INSERT INTO books_fts(books_fts, rowid, title, native_search, author, publisher, description_html)
  VALUES ('delete', old.id, old.title, old.native_search, old.author, old.publisher, old.description_html);
  INSERT INTO books_fts(rowid, title, native_search, author, publisher, description_html)
  VALUES (new.id, new.title, new.native_search, new.author, new.publisher, new.description_html);
END;

-- Searches answered from the old index are cached against the catalogue
-- version; moving it on makes them ask again.
UPDATE catalogue_version SET n = n + 1 WHERE id = 1;
