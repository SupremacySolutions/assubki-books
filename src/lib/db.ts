/**
 * Catalogue queries.
 *
 * Everything the public site reads goes through here so the availability rule
 * (`stock - reserved`) is expressed in exactly one place. A page that computed
 * its own availability would eventually disagree with checkout.
 */

import { env } from 'cloudflare:workers';
import { byShelfKind } from './classmarks';
import { tidyPublisher } from './publishers';
import { catalogueDb, catalogueVersion, forgetCatalogueVersion } from './read-cache';
import { parseLayout, type HomeSection } from './home-layout';
import { closest, foldKey, foldWords, type Folded } from './fuzzy';
import { foldArabic } from './arabic.ts';
import { ftsQuery } from './search-query.ts';

export interface Category {
  id: number;
  slug: string;
  name: string;
  parent_id: number | null;
  path: string;
  sort: number;
  /** Only read by `categoryByPath`, for the shelf page itself. */
  blurb?: string | null;
}

export interface CategoryNode extends Category {
  children: CategoryNode[];
  count: number;
}

export interface BookRow {
  publisher?: string | null;
  /*
   * Only with `withDetails`, like the publisher beside it.
   *
   * It was missing from that projection, so anything built from `listBooks`
   * had no author at all - including the product feed, which is what a
   * catalogue site reads when it lists the shop. Author is one of the three
   * things people search those sites by, and the shop was publishing a blank.
   */
  author?: string | null;
  description_html?: string | null;
  id: number;
  slug: string;
  title: string;
  title_ar: string | null;
  title_ur: string | null;
  /** 'arabic' | 'urdu' | 'english', worked out by the database from the two. */
  language: BookLanguage;
  /** Set when this book is on a shipment rather than on the shelf. */
  shipment_id: number | null;
  price_pence: number;
  stock: number;
  reserved: number;
  available: number;
  image_key: string | null;
  width: number | null;
  height: number | null;
  /** Only set when the listing is a set, so the card can say "4 volumes". */
  volumes: number | null;
  /**
   * The edition's ISBN, where somebody has confirmed which edition it is.
   *
   * Null far more often than not, and deliberately so - see
   * `src/lib/isbn-search.ts`. The feed omits the field rather than guessing.
   */
  isbn: string | null;
  /** Set only for a listing that is one option of a splittable set. */
  set_id: number | null;
  set_from: number | null;
  set_to: number | null;
  /**
   * What this listing's choices are called ("Colour"), when it is sold in
   * choices. Its `stock` is then what its choices have free, kept by trigger
   * (migration 0060), so availability reads the same as any other listing's.
   */
  choice_name: string | null;
  /** On a choice: the listing it is a choice of. */
  choice_of: number | null;
  /** The short name in a picker: "Green", "Hardback", or a set part's name. */
  choice_label: string | null;
  choice_sort: number;
  choice_image_id: number | null;
  /** On a choice listing: how many choices, and the cheapest and dearest. */
  choice_count: number;
  choice_min_pence: number | null;
  choice_max_pence: number | null;
  /** For a choice: its listing's offers and price - see `offersForLine`. */
  listing_multibuy: string | null;
  listing_price_pence: number | null;
  /** Other editions of the same book, linked: the A4 and the A5. */
  edition_group: number | null;
  edition_name: string | null;
  edition_label: string | null;
  /** Copies on their way to the shop, and how many are already claimed. */
  incoming: number;
  reserved_incoming: number;
  /** Free to claim now: `incoming - reserved_incoming`, never negative. */
  reservable: number;
  /** Percent off while a sale is running, or null. Never zero - a book with
      no reduction has no row in sale_items at all. */
  sale_percent: number | null;
  /** Multi-buy offers as stored JSON, or null. Read with `parseOffers`. */
  multibuy: string | null;
  /** How the arrival is described: a vagueness word and a month, never a date. */
  incoming_vague: string | null;
  incoming_month: string | null;
  cat_slugs: string | null;
  /** The card's shelf marks, encoded by the query (see BookCard). */
  cat_marks: string | null;
  /** Published reviews: the average to one place, and how many. */
  rating_avg: number | null;
  rating_count: number;
}

export interface BookDetail extends BookRow {
  legacy_slug: string | null;
  author: string | null;
  /** The author's name in Arabic script. Migration 0059. */
  author_ar: string | null;
  publisher: string | null;
  description_html: string | null;
  images: { id: number; image_key: string; alt: string | null; width: number | null; height: number | null }[];
  categories: Category[];
}

/*
 * Every read in this file goes through the catalogue cache.
 *
 * It answers from a cache keyed by the catalogue's version - one row, bumped by
 * a trigger on every write to every table read here - so a page view costs that
 * row instead of the thousands a listing or a shelf roll-up reads. The SQL below
 * is unchanged and is still the only statement of what the catalogue is; the
 * cache stores its answers and nothing else. See read-cache.ts.
 *
 * This file only reads. That is what makes it safe to route through a cache.
 */
const db = () => catalogueDb(env.DB);

/**
 * A listing in the bin is not in the shop.
 *
 * Deleting a listing puts it aside for thirty days before anything irreversible
 * happens to it (see `lib/book-deletion.ts` and migration 0042), which means
 * every query that lists books has to say so. There is no status value doing
 * this quietly in the background: `books.status` is fenced by a CHECK constraint
 * from 0001 that SQLite cannot alter without rebuilding a table eight other
 * tables point at, so a sentinel status was rejected and this clause is the
 * whole of the defence.
 *
 * Which is why it is a named constant rather than six characters typed out at
 * each site: `npm run test:e2e -- --only=listings` reads the source of every
 * query against `books` and fails the build if one neither mentions this nor
 * appears on the allowlist there with a reason. Adding a books query without
 * thinking about the bin is meant to be difficult.
 *
 * Prefixed for the `b` alias that BOOK_SELECT establishes; `NOT_DELETED_BARE`
 * is the same rule for the handful of queries with no alias.
 */
export const NOT_DELETED = 'b.deleted_at IS NULL';
export const NOT_DELETED_BARE = 'deleted_at IS NULL';

/**
 * A part of a set is not a listing, and must not be browsed as one.
 *
 * Parts are ordinary `books` rows - deliberately, so that holds, the ledger,
 * cancellation and the expiry sweep never had to learn what a set is. The cost
 * was that a four-volume work split three ways became four entries in the
 * catalogue, four in search and four in the owner's list, while the book page
 * already offered every one of them behind a single picker.
 *
 * So the rule is the same shape as the bin's: every query that *lists* books
 * says this itself, and the suite refuses a new one that forgets. Three kinds of
 * query are exempt, and each for a reason worth knowing:
 *
 *   - `setOptions`, which exists to read the parts;
 *   - `booksByIds`, which is handed explicit ids by the basket and an order, and
 *     must go on selling a part to somebody who picked one;
 *   - `bookBySlug`, so a part's own address keeps working rather than 404ing
 *     somebody who bookmarked or was sent it.
 */
export const NOT_A_PART = 'b.set_part = 0';
export const NOT_A_PART_BARE = 'set_part = 0';

const BOOK_SELECT = `
  SELECT b.id, b.slug, b.title, b.title_ar, b.title_ur, b.language, b.shipment_id,
         b.price_pence, b.stock, b.reserved, b.volumes, b.multibuy,
         b.set_id, b.set_from, b.set_to, b.isbn,
         b.choice_name, b.choice_of, b.choice_label, b.choice_sort, b.choice_image_id,
         b.choice_count, b.choice_min_pence, b.choice_max_pence,
         b.edition_group, b.edition_name, b.edition_label,
         lp.multibuy AS listing_multibuy, lp.price_pence AS listing_price_pence,
         b.incoming, b.reserved_incoming, b.incoming_vague, b.incoming_month,
         (b.stock - b.reserved) AS available,
         /* Free to claim from a delivery. Deliberately a separate number from
            available: one is a copy you can have now, the other is a promise
            about one that is not here yet, and a card that added them together
            would be telling the customer something untrue. */
         MAX(0, b.incoming - b.reserved_incoming) AS reservable,
         /*
          * The sale percentage, if this book is in the sale that is running.
          *
          * The sale id is a scalar subquery with no reference to the outer
          * row, so SQLite works it out once rather than per book - and the
          * partial unique index on status='live' makes it an index probe.
          * A correlated subquery here is exactly what once cost this project
          * most of its daily read budget.
          */
         si.percent_off AS sale_percent,
         i.image_key, i.width, i.height,
         (SELECT group_concat(c2.slug) FROM book_categories bc2
            JOIN categories c2 ON c2.id = bc2.category_id
           WHERE bc2.book_id = b.id) AS cat_slugs,
         /*
          * The card's shelf marks, each one a link to its shelf: slug, path
          * and name, most specific first (Hanafi before Fiqh), with the
          * umbrella shelves that say which course or country a book belongs
          * to rather than what it is about kept to the end. Unit and record
          * separators, because names are free text.
          */
         (SELECT group_concat(v, char(30)) FROM (
            SELECT c3.slug || char(31) || c3.path || char(31) || c3.name AS v
              FROM book_categories bc3
              JOIN categories c3 ON c3.id = bc3.category_id
             WHERE bc3.book_id = b.id
             ORDER BY (c3.slug IN ('syllabus', 'uncategorised') OR c3.slug LIKE '%-books'),
                      (length(c3.path) - length(replace(c3.path, '/', ''))) DESC, c3.sort
          )) AS cat_marks,
         -- Published reviews only, for the stars on the card.
         (SELECT ROUND(AVG(rv.rating), 1) FROM reviews rv WHERE rv.book_id = b.id AND rv.status = 'published') AS rating_avg,
         (SELECT COUNT(*) FROM reviews rv WHERE rv.book_id = b.id AND rv.status = 'published') AS rating_count
    FROM books b
    /*
     * A choice shows its own photo - the green one - when the owner picked one,
     * and its listing's cover otherwise. Only a row with no photo of its own
     * reaches the later arguments, so an ordinary book costs what it always did.
     */
    LEFT JOIN book_images i ON i.id = COALESCE(
      b.choice_image_id,
      (SELECT first_image.id FROM book_images first_image
        WHERE first_image.book_id = b.id ORDER BY first_image.sort, first_image.id LIMIT 1),
      (SELECT parent_image.id FROM book_images parent_image
        WHERE parent_image.book_id = b.choice_of ORDER BY parent_image.sort, parent_image.id LIMIT 1)
    )
    LEFT JOIN books lp ON lp.id = b.choice_of
    /* A choice is in the sale its listing is in. */
    LEFT JOIN sale_items si ON si.book_id = COALESCE(b.choice_of, b.id)
         AND si.sale_id = (SELECT id FROM sales WHERE status = 'live')
`;

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

async function readCategories(): Promise<Category[]> {
  const { results } = await db()
    .prepare('SELECT id, slug, name, parent_id, path, sort FROM categories ORDER BY sort')
    .all<Category>();
  return results;
}

/*
 * Remembered against the catalogue's version rather than for a minute.
 *
 * It used to be a minute in memory and a minute in the data centre's cache, and
 * the minute was the cost: the read ran about once a minute all day - 1,416
 * times on 12 October - because a minute was how long an edit took to reach
 * everybody. The version moves the instant anything changes, so this is reused
 * exactly as long as it is still true.
 */
let categoriesCache: { version: number; value: Category[] } | null = null;

/**
 * The shelves themselves, cached like the counts of what is on them.
 *
 * Thirty-odd rows, but read on the home page, every shelf page, every book page
 * and the breadcrumbs on all of them - about 2,400 rows an hour before this,
 * for a list that changes when the owner adds a shelf. Dirtied by the same edits
 * as the counts, so a new shelf appears at once.
 */
export async function allCategories(): Promise<Category[]> {
  const version = await catalogueVersion();
  if (categoriesCache?.version === version) return categoriesCache.value;
  const value = await readCategories();
  categoriesCache = { version, value };
  return value;
}

/**
 * Live book count per category, counting descendants into their parent.
 *
 * **This was 95% of the database's entire read budget.** It used to roll the
 * descendants up in SQL:
 *
 *     JOIN categories d ON d.path = c.path OR d.path LIKE c.path || '/%'
 *
 * An `OR` with a `LIKE` in a join condition cannot use an index, so SQLite
 * nested-loops categories against categories against every book link - about
 * 34,700 rows read *per call*, on the home page and on every catalogue page.
 * At 164 calls a day that was 5.7 million rows against an allowance of five.
 *
 * The same answer comes from reading the 441 links once and rolling them up
 * here, where a string prefix costs nothing. Distinct book ids per ancestor,
 * so a book filed under two children of one parent still counts once.
 */
async function readCategoryCounts(): Promise<ShelfCounts> {
  const [cats, links] = await Promise.all([
    allCategories(),
    db()
      .prepare(
        `SELECT c.path AS path, bc.book_id AS bookId, b.language AS language
           FROM book_categories bc
           JOIN categories c ON c.id = bc.category_id
           JOIN books b ON b.id = bc.book_id AND b.status = 'live'
                            AND b.deleted_at IS NULL AND b.set_part = 0`,
      )
      .all<{ path: string; bookId: number; language: BookLanguage }>(),
  ]);

  /*
   * Every shelf counted four ways in the one pass: as it stands, and as it
   * stands in each language.
   *
   * The language could not be a second query. The note above is the whole
   * reason this function exists - counting shelves the obvious way cost 5.7
   * million rows a day against an allowance of five - and asking it again per
   * language would have undone that four times over. The rows are already
   * here and the language came with them, so the extra counts cost one more
   * column on a query that was being made anyway.
   */
  const counts: ShelfCounts = {
    any: new Map(),
    english: new Map(),
    arabic: new Map(),
    urdu: new Map(),
  };

  for (const cat of cats) {
    const seen: Record<keyof ShelfCounts, Set<number>> = {
      any: new Set(),
      english: new Set(),
      arabic: new Set(),
      urdu: new Set(),
    };
    for (const link of links.results) {
      if (link.path !== cat.path && !link.path.startsWith(`${cat.path}/`)) continue;
      seen.any.add(link.bookId);
      // A row whose language is somehow none of the three still counts in
      // `any`, so a shelf can never total less than the sum of its parts.
      seen[link.language]?.add(link.bookId);
    }
    for (const key of Object.keys(counts) as (keyof ShelfCounts)[]) {
      counts[key].set(cat.id, seen[key].size);
    }
  }
  return counts;
}

/**
 * Cached for a minute, like the contact handle.
 *
 * The shelves and what is on them change when the owner edits a listing, which
 * is a few times a day; this is read on the two busiest pages of the site. A
 * minute of staleness in a book count is worth nothing to anyone and saves
 * almost every call.
 */
/** A shelf's book count, as it stands and as it stands in each language. */
export interface ShelfCounts {
  any: Map<number, number>;
  english: Map<number, number>;
  arabic: Map<number, number>;
  urdu: Map<number, number>;
}

let countsCache: { version: number; value: ShelfCounts } | null = null;

/*
 * The shelf roll-up is remembered against the catalogue's version.
 *
 * It was a minute in memory and a minute in the data centre's cache, and the
 * minute was chosen for freshness - an edit could not reach other data centres
 * faster than an entry expired. That minute was also a floor: 728 runs on 12
 * October at 2,014 rows each, 1.47M rows, about once a minute however few
 * people were looking. The version moves the instant a book or a shelf changes,
 * so the roll-up is now reused precisely as long as it is still true and
 * recomputed only when it is not.
 */


/**
 * A shelf's book count.
 *
 * Three layers, cheapest first: this isolate's memory, then the data centre's
 * cache, then the database. `fresh` skips both caches and is what the portal
 * passes - the owner moves a book between shelves and must see the new number,
 * not a number from up to five minutes ago that happens to be shared with
 * every customer in the same data centre.
 */
export async function categoryCounts(fresh = false): Promise<ShelfCounts> {
  const version = await catalogueVersion();
  if (!fresh && countsCache?.version === version) return countsCache.value;
  const value = await readCategoryCounts();
  countsCache = { version, value };
  return value;
}

/**
 * Called after a listing changes, so the owner sees their own edit at once.
 *
 * Memory clears outright. The data centre's cache is dropped too, but only the
 * one this runs in - the Cache API does not replicate, so the others wait out
 * the TTL. That is the reason the TTL is five minutes and not an hour, and the
 * reason the portal reads past it entirely.
 */
export function forgetCategoryCounts(): void {
  countsCache = null;
  publishersCache = null;
  categoriesCache = null;
  // The trigger has already moved the version; this instance must not reuse the
  // one it read a moment before the edit.
  forgetCatalogueVersion();
}

// ---------------------------------------------------------------------------
// Publishers
// ---------------------------------------------------------------------------

export interface PublisherCount {
  name: string;
  count: number;
}

/** A live book with a publisher: what it is filed under, and in what language. */
interface PublishedBook {
  /** The publisher folded to lower case - the key the list is grouped on. */
  key: string;
  language: BookLanguage;
  paths: string[];
}

interface PublisherIndex {
  books: PublishedBook[];
  /** For each key, the spelling most of its listings use. */
  spelling: Map<string, string>;
}

/**
 * Every live book that has a publisher, with its shelves and language.
 *
 * Read once and counted here rather than asked of the database per page, the
 * lesson `readCategoryCounts` records: a shelf and a language are two string
 * comparisons in memory, and a GROUP BY per shelf per language per request
 * would be the read bill that function exists to avoid. A few hundred rows,
 * cached for a minute and forgotten with the shelf counts.
 *
 * The publisher is free text the owner types per listing, so "Zam Zam" and
 * "zam zam " must not become two entries in the customer's list. Keyed on the
 * trimmed name without regard to case - the same comparison `listBooks`
 * filters with, so a count can never promise books the filter then fails to
 * find. The spelling shown is the one most of its listings use.
 */
async function readPublisherIndex(): Promise<PublisherIndex> {
  const { results } = await db()
    .prepare(
      `SELECT b.id AS id, TRIM(b.publisher) AS name, b.language AS language, c.path AS path
         FROM books b
         LEFT JOIN book_categories bc ON bc.book_id = b.id
         LEFT JOIN categories c ON c.id = bc.category_id
        WHERE b.status = 'live' AND ${NOT_DELETED} AND ${NOT_A_PART}
          AND TRIM(COALESCE(b.publisher, '')) != ''`,
    )
    .all<{ id: number; name: string; language: BookLanguage; path: string | null }>();

  const byId = new Map<number, PublishedBook & { name: string }>();
  for (const row of results) {
    const book = byId.get(row.id) ??
      { key: row.name.toLowerCase(), name: row.name, language: row.language, paths: [] };
    if (row.path) book.paths.push(row.path);
    byId.set(row.id, book);
  }

  const usage = new Map<string, number>();
  for (const b of byId.values()) usage.set(b.name, (usage.get(b.name) ?? 0) + 1);
  const spelling = new Map<string, string>();
  for (const [name, n] of usage) {
    const key = name.toLowerCase();
    const best = spelling.get(key);
    if (!best || n > usage.get(best)!) spelling.set(key, name);
  }
  return { books: [...byId.values()], spelling };
}

/**
 * Every publisher name in use, for the portal's suggestions, most used first.
 *
 * Drafts and hidden listings count here, unlike the catalogue's list: the
 * owner is choosing what to call a book, and a name he typed on a draft
 * yesterday is exactly the one to offer today. Only the bin is left out.
 * Exact spellings, not folded - the portal is where two spellings of one
 * publisher get noticed, so it has to see both.
 */
export async function publisherSpellings(): Promise<PublisherCount[]> {
  const { results } = await db()
    .prepare(
      `SELECT TRIM(publisher) AS name, COUNT(*) AS count
         FROM books
        WHERE ${NOT_DELETED_BARE} AND ${NOT_A_PART_BARE}
          AND TRIM(COALESCE(publisher, '')) != ''
        GROUP BY TRIM(publisher)
        ORDER BY count DESC, name COLLATE NOCASE`,
    )
    .all<PublisherCount>();
  return results;
}

/**
 * The spelling to store for a publisher the owner has just typed.
 *
 * If another listing already uses this name in different capitals, the new one
 * takes that listing's spelling, so "zam zam" typed in a hurry joins "Zam Zam"
 * rather than starting a second entry in the customer's list. Only case and
 * spacing are folded - anything more is a question for the owner, which the
 * portal asks before saving (see `lib/publishers.ts`).
 */
export async function canonicalPublisher(typed: string | null, bookId: number | null): Promise<string | null> {
  const name = typed ? tidyPublisher(typed) : '';
  if (!name) return null;
  const existing = await db()
    .prepare(
      `SELECT TRIM(publisher) AS name, COUNT(*) AS n
         FROM books
        WHERE ${NOT_DELETED_BARE} AND ${NOT_A_PART_BARE} AND id != ?
          AND TRIM(publisher) = ? COLLATE NOCASE
        GROUP BY TRIM(publisher)
        ORDER BY n DESC
        LIMIT 1`,
    )
    .bind(bookId ?? 0, name)
    .first<{ name: string }>();
  return existing?.name ?? name;
}

/** Remembered against the catalogue's version, like the shelf counts. */
let publishersCache: { version: number; value: PublisherIndex } | null = null;

/**
 * The publishers worth offering where the customer is standing, A-Z.
 *
 * Narrowed by the shelf and the language being browsed, so the Syllabus shelf
 * offers the Syllabus shelf's publishers and each count is the number of books
 * choosing it will actually show. A parent shelf includes what sits beneath
 * it, as it does in the grid. Search and the tick-boxes are not applied: the
 * list would then be answering a different question on every keystroke, and
 * stock moves too often for a cached count to follow.
 */
export async function publisherCounts(
  language: BookLanguage | null = null,
  categoryPath: string | null = null,
): Promise<PublisherCount[]> {
  const version = await catalogueVersion();
  if (publishersCache?.version !== version) {
    publishersCache = { version, value: await readPublisherIndex() };
  }
  const { books, spelling } = publishersCache.value;
  const tally = new Map<string, number>();
  for (const b of books) {
    if (language && b.language !== language) continue;
    if (categoryPath && !b.paths.some((p) => p === categoryPath || p.startsWith(`${categoryPath}/`))) continue;
    tally.set(b.key, (tally.get(b.key) ?? 0) + 1);
  }
  return [...tally]
    .map(([key, count]) => ({ name: spelling.get(key)!, count }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
}

/**
 * The shelves, counted in whatever language is being browsed.
 *
 * Passing the language matters as much as filtering the grid did: a shelf
 * offering "Hadith (38)" that turns out to hold four Arabic books is a wrong
 * answer, and a shelf with none of them at all should not be on the page
 * while that language is chosen. Both fall out of counting the right column.
 */
export async function categoryTree(language: BookLanguage | null = null): Promise<CategoryNode[]> {
  const [cats, counts] = await Promise.all([allCategories(), categoryCounts()]);
  const scoped = counts[language ?? 'any'];
  const nodes = new Map<number, CategoryNode>(
    cats.map((c) => [c.id, { ...c, children: [], count: scoped.get(c.id) ?? 0 }]),
  );
  const roots: CategoryNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.parent_id ? nodes.get(node.parent_id) : null;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  // Empty categories are noise in a browse sidebar.
  const prune = (list: CategoryNode[]): CategoryNode[] =>
    list.filter((n) => n.count > 0).map((n) => ({ ...n, children: prune(n.children) }));
  return prune(roots).sort(byShelfKind);
}

export async function categoryByPath(path: string): Promise<Category | null> {
  return db()
    .prepare('SELECT id, slug, name, parent_id, path, sort, blurb FROM categories WHERE path = ?')
    .bind(path)
    .first<Category>();
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

/* `ftsQuery` lives in search-query.ts, free of the Worker runtime, so the
   Arabic search tests can run it under plain Node. Re-exported for its
   callers here and in the portal. */
export { ftsQuery } from './search-query.ts';

interface TitleRow {
  id: number;
  slug: string;
  title: string;
  title_ar: string | null;
  title_ur: string | null;
  author: string | null;
  author_ar: string | null;
  publisher: string | null;
  volumes: number | null;
}

/** A live listing that shares its title with another, for `sharedTitles`. */
export interface SharedTitle {
  id: number;
  slug: string;
  title: string;
  native: string | null;
  publisher: string | null;
  volumes: number | null;
}

interface TitleIndex {
  folded: Folded[];
  /** Book id to every live listing in its group of shared titles, itself included. */
  shared: Map<number, SharedTitle[]>;
}

let titleCache: { version: number; value: TitleIndex } | null = null;

/**
 * Every live title, read once per catalogue version, and the two things made
 * from it: the folded words `closest` searches (see `lib/fuzzy`), and which
 * listings share a title.
 *
 * Titles in every script and the author, in both scripts, because a search is
 * as often for "Ibn Abidin" as for "Radd al-Muhtar". Not the description: it
 * is most of the bytes, and a loose match against prose finds everything.
 * Through the versioned cache like the rest of the catalogue, so neither the
 * close-spelling fallback nor a book page asking about its namesakes costs a
 * read of its own.
 */
async function titleIndex(): Promise<TitleIndex> {
  const version = await catalogueVersion();
  if (titleCache?.version === version) return titleCache.value;
  const { results } = await db()
    .prepare(
      `SELECT b.id, b.slug, b.title, b.title_ar, b.title_ur, b.author, b.author_ar,
              b.publisher, b.volumes
         FROM books b
        WHERE b.status = 'live' AND ${NOT_DELETED} AND ${NOT_A_PART}`,
    )
    .all<TitleRow>();
  const folded = results.map((r) => ({
    id: r.id,
    words: foldWords(
      [r.title, r.title_ar, r.title_ur, r.author, r.author_ar].filter(Boolean).join(' '),
    ),
  }));
  const value = { folded, shared: groupSharedTitles(results) };
  titleCache = { version, value };
  return value;
}

/**
 * Listings that a search engine - or a customer reading a list of results -
 * cannot tell apart by their title.
 *
 * Two pages with one title compete for the same search and split what Google
 * knows between them: the shop had nineteen Arabic titles on two listings
 * each, some the same book twice ("Al Adab al Mufrad" and "al Adab al
 * Mufrad"), some different editions of one ("Tafsir al Jalalayn" and its
 * two-volume commentary). Matched on the English title's sound - so a
 * difference of capitals or transliteration is still the same title - and on
 * the Arabic or Urdu title, folded.
 */
function groupSharedTitles(rows: TitleRow[]): Map<number, SharedTitle[]> {
  const groups = new Map<string, TitleRow[]>();
  const add = (key: string, row: TitleRow) => {
    if (!key.replace(/\s/g, '')) return;
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  };
  for (const r of rows) {
    add(`en:${foldKey(r.title)}`, r);
    const native = r.title_ar ?? r.title_ur;
    if (native) add(`ar:${foldArabic(native).replace(/\s+/g, ' ').trim()}`, r);
  }
  const shared = new Map<number, SharedTitle[]>();
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    for (const r of list) {
      const seen = new Map((shared.get(r.id) ?? []).map((s) => [s.id, s]));
      for (const other of list) {
        seen.set(other.id, {
          id: other.id,
          slug: other.slug,
          title: other.title,
          native: other.title_ar ?? other.title_ur,
          publisher: other.publisher?.trim() || null,
          volumes: other.volumes,
        });
      }
      shared.set(r.id, [...seen.values()]);
    }
  }
  return shared;
}

/**
 * The other live listings with this book's title, or an empty list.
 *
 * For the book page, which names what tells them apart in its title tag, and
 * for the portal's list of namesakes to merge or rename.
 */
export async function namesakes(bookId: number): Promise<SharedTitle[]> {
  const group = (await titleIndex()).shared.get(bookId) ?? [];
  return group.filter((b) => b.id !== bookId);
}

/** Every group of live listings that share a title, largest first, for the portal. */
export async function sharedTitleGroups(): Promise<SharedTitle[][]> {
  const { shared } = await titleIndex();
  const seen = new Set<string>();
  const groups: SharedTitle[][] = [];
  for (const group of shared.values()) {
    const key = group.map((b) => b.id).sort((a, b) => a - b).join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    groups.push([...group].sort((a, b) => a.title.localeCompare(b.title)));
  }
  return groups.sort((a, b) => b.length - a.length || a[0].title.localeCompare(b[0].title));
}

/** The live books a search most probably meant, best first. See `lib/fuzzy`. */
export async function closeMatches(q: string, limit = 48): Promise<number[]> {
  return closest(q, (await titleIndex()).folded, limit);
}

// ---------------------------------------------------------------------------
// Listing
// ---------------------------------------------------------------------------

export type Sort = 'relevance' | 'title' | 'price-asc' | 'price-desc' | 'newest' | 'saving';

/**
 * The three languages the shop sells in.
 *
 * Not a column the owner sets. It follows from the titles a book carries -
 * `migrations/0031` computes it - so there is nothing to keep in step and no
 * way for a book to be filed under one language while reading as another.
 */
export type BookLanguage = 'arabic' | 'urdu' | 'english';

export const BOOK_LANGUAGES: BookLanguage[] = ['english', 'arabic', 'urdu'];

/** A language from a query string, or null for anything else. */
export function asLanguage(value: string | null | undefined): BookLanguage | null {
  return value && (BOOK_LANGUAGES as string[]).includes(value)
    ? (value as BookLanguage)
    : null;
}

/**
 * What a book actually costs today, as the card renders it.
 *
 * The same rounding as `salePrice` in lib/sales.ts and as BookCard: whole
 * pence, rounded, so the order on screen and the order in the query cannot
 * disagree by a penny at the boundary.
 */
const SALE_PRICE =
  `CASE WHEN si.percent_off IS NULL THEN b.price_pence
        ELSE CAST(ROUND(b.price_pence * (100 - si.percent_off) / 100.0) AS INTEGER) END`;

export interface ListOptions {
  categoryPath?: string | null;
  q?: string | null;
  language?: BookLanguage | null;
  /** One publisher, matched as `publisherCounts` groups them: trimmed, any case. */
  publisher?: string | null;
  inStockOnly?: boolean;
  /** Only books in the sale that is running. */
  onSale?: boolean;
  /** Only books with a delivery on its way. */
  arriving?: boolean;
  /**
   * Whether to count the whole match as well as reading a page of it.
   *
   * On by default, because the catalogue needs it for "42 titles - 38 in
   * stock" and for the pager. A caller that already knows the number - the
   * home rows take theirs from the cached category rollup - passes false and
   * saves a second scan of about a thousand rows per row of covers.
   *
   * `total` and `pages` are zero when it is off. They are not "unknown"; they
   * were not asked for.
   */
  withTotal?: boolean;
  withDetails?: boolean;
  sort?: Sort;
  page?: number;
  perPage?: number;
  /**
   * Only these books, best first - the close-spelling matches a search fell
   * back to. Not for callers: `listBooks` fills it in itself.
   */
  ids?: number[];
}

export interface ListResult {
  books: BookRow[];
  total: number;
  /** How many of the matched titles are on the shelf, for "42 titles - 38 in stock". */
  inStock: number;
  page: number;
  pages: number;
  perPage: number;
  /**
   * The search found nothing as typed, and these are its closest spellings
   * instead - so the page can say so rather than pretend they matched.
   */
  closeMatch?: boolean;
}

export async function listBooks(opts: ListOptions = {}): Promise<ListResult> {
  const perPage = opts.perPage ?? 24;
  const page = Math.max(1, opts.page ?? 1);
  const where: string[] = [`b.status = 'live'`, NOT_DELETED, NOT_A_PART];
  const binds: unknown[] = [];
  let from = opts.withDetails
    ? BOOK_SELECT.replace('SELECT b.id,', 'SELECT b.publisher, b.author, b.description_html, b.id,')
    : BOOK_SELECT;

  const match = opts.q ? ftsQuery(opts.q) : null;
  if (match) {
    from += ' JOIN books_fts f ON f.rowid = b.id';
    where.push('books_fts MATCH ?');
    binds.push(match);
  }

  const chosen = opts.ids?.length ? JSON.stringify(opts.ids) : null;
  if (chosen) {
    where.push('b.id IN (SELECT value FROM json_each(?))');
    binds.push(chosen);
  }

  if (opts.categoryPath) {
    // A parent shows everything beneath it: /catalogue/syllabus includes
    // Dars Nizami and Maktab.
    /*
     * Categories first, and `CROSS JOIN` is what says so.
     *
     * Written as a plain JOIN, SQLite chose to read every row of
     * `book_categories` and look up each one's shelf to see whether it matched
     * - the whole table, every time, to list one shelf. That was 1,650-1,950
     * rows per listing in production, and with the count and the filtered
     * counts beside it, the largest share of the day the shop went offline.
     *
     * The index to do better already existed (`idx_bookcats_category`); the
     * planner just would not start from the shelves without statistics to tell
     * it to, and D1 has none. In SQLite `CROSS JOIN` fixes the order to the one
     * written - the thirty-odd shelves, then only the matching shelf's links by
     * that index - which it keeps whether or not anybody runs ANALYZE. Same
     * rows, same order: 313-700 rows instead, measured against the live data.
     *
     * Do not tidy it back to JOIN. The listings suite checks the plan.
     */
    where.push(
      `b.id IN (SELECT bc.book_id FROM categories c
                  CROSS JOIN book_categories bc ON bc.category_id = c.id
                 WHERE c.path = ? OR c.path LIKE ? || '/%')`,
    );
    binds.push(opts.categoryPath, opts.categoryPath);
  }

  /*
   * Straight equality on a generated column, which `idx_books_language` covers
   * together with the status every one of these queries already carries. The
   * planner answers it as `SEARCH books USING INDEX idx_books_language`, so
   * narrowing to one language reads that language rather than the catalogue.
   */
  if (opts.language) {
    where.push('b.language = ?');
    binds.push(opts.language);
  }

  if (opts.publisher) {
    where.push('TRIM(b.publisher) = ? COLLATE NOCASE');
    binds.push(opts.publisher.trim());
  }

  if (opts.inStockOnly) where.push('(b.stock - b.reserved) > 0');
  if (opts.onSale) where.push('si.percent_off IS NOT NULL');
  /*
   * On `books` itself, so unlike `onSale` it needs no join and the count query
   * inherits it from the shared WHERE. That is the whole difference: the sale
   * filter once narrowed the list and then counted the entire shop, because the
   * count was not reaching `sale_items`.
   */
  if (opts.arriving) where.push('b.incoming > 0');

  const whereSql = ` WHERE ${where.join(' AND ')}`;

  const sort = opts.sort ?? (match || chosen ? 'relevance' : 'title');
  // Close matches arrive already ranked; their order is their position.
  const orderBinds: unknown[] = [];
  if (sort === 'relevance' && !match && chosen) orderBinds.push(chosen);
  const orderBy = {
    relevance: match
      ? 'f.rank'
      : chosen
        ? '(SELECT j.key FROM json_each(?) j WHERE j.value = b.id)'
        : 'b.title COLLATE NOCASE',
    title: 'b.title COLLATE NOCASE',
    /*
     * The price on the card, not the price on the row.
     *
     * During a sale the card shows the reduced price and these sorted by the
     * full one, so "price, low to high" could put a £9 book above a £5.50 one
     * on the same screen. `si.percent_off` is already joined for the sale
     * badge, so this costs nothing extra.
     */
    'price-asc': `${SALE_PRICE} ASC, b.title COLLATE NOCASE`,
    'price-desc': `${SALE_PRICE} DESC, b.title COLLATE NOCASE`,
    newest: 'b.created_at DESC, b.id DESC',
    // Biggest reduction first, in money rather than percent: 20% off a £35
    // book is a better offer than 25% off a £3 one, and the customer is
    // choosing between books, not between percentages.
    saving: 'COALESCE(b.price_pence * si.percent_off, 0) DESC, b.title COLLATE NOCASE',
  }[sort];

  /*
   * Whether choosing the page needs the sale join at all.
   *
   * Three of the sorts read `si.percent_off` - the two price orders sort by
   * what the card actually shows, and `saving` by the money taken off - and
   * `onSale` filters on it. Everything else can pick its twenty-four ids from
   * `books` alone. Worked out here rather than guessed at below, because a
   * missing join does not fail loudly: it silently sorts by nothing.
   */
  const needsSale =
    Boolean(opts.onSale) || sort === 'saving' || sort === 'price-asc' || sort === 'price-desc';
  const saleJoin = ` LEFT JOIN sale_items si ON si.book_id = b.id
             AND si.sale_id = (SELECT id FROM sales WHERE status = 'live')`;

  // Out-of-stock titles stay browsable but sink to the bottom of every sort;
  // a shop whose first row is unavailable reads as abandoned.
  const order = ` ORDER BY (b.stock - b.reserved) > 0 DESC, ${orderBy}`;

  /*
   * How many are in stock comes off the same scan as how many there are, so
   * "42 titles · 38 in stock" costs nothing beyond the count we already ran.
   */
  const countSql =
    `SELECT COUNT(DISTINCT b.id) AS n,
            COUNT(DISTINCT CASE WHEN (b.stock - b.reserved) > 0 THEN b.id END) AS inStock
       FROM books b` +
    (match ? ' JOIN books_fts f ON f.rowid = b.id' : '') +
    // The count has to reach the same tables the filter mentions, or "on sale"
    // narrows the list and then counts every book in the shop.
    (opts.onSale
      ? ` LEFT JOIN sale_items si ON si.book_id = b.id
             AND si.sale_id = (SELECT id FROM sales WHERE status = 'live')`
      : '') +
    whereSql;

  /*
   * Which titles, then what they look like - two statements, not one.
   *
   * The projection carries a correlated subquery for a book's shelves, a join
   * to its cover and another to the live sale. None of that can be worked out
   * before the row is chosen, and the ORDER BY sorts on `(stock - reserved) > 0`,
   * which no index covers - so SQLite had to build every one of those columns
   * for every live book in the shop and then throw away all but the
   * twenty-four on the page. On a catalogue of 229 titles that read about
   * 1,325 rows a request, and the catalogue projections together were two
   * thirds of the database's daily reads.
   *
   * Choosing the ids first is one scan of `books` and nothing else. The second
   * statement does the expensive work for the page that was actually asked
   * for. The comment on `BOOK_SELECT` warns that a correlated subquery here
   * once cost this project most of its read budget; this is the same lesson,
   * applied to when the subquery runs rather than whether it exists.
   */
  const wantsTotal = opts.withTotal !== false;
  const [countRow, pageIds] = await Promise.all([
    wantsTotal
      ? db().prepare(countSql).bind(...binds).first<{ n: number; inStock: number }>()
      : Promise.resolve(null),
    db()
      .prepare(
        `SELECT b.id FROM books b` +
          (match ? ' JOIN books_fts f ON f.rowid = b.id' : '') +
          (needsSale ? saleJoin : '') +
          `${whereSql}${order} LIMIT ? OFFSET ?`,
      )
      .bind(...binds, ...orderBinds, perPage, (page - 1) * perPage)
      .all<{ id: number }>(),
  ]);

  const ids = pageIds.results.map((r) => r.id);

  /*
   * Nothing as typed: try the spellings.
   *
   * Only once the exact search has come back empty, so a precise answer is
   * never crowded out by a loose one, and with every other filter kept - a
   * close match for "kuduri" on the Fiqh shelf is still on the Fiqh shelf.
   */
  const empty = wantsTotal ? (countRow?.n ?? 0) === 0 : !ids.length && page === 1;
  if (match && empty && opts.q) {
    const near = await closeMatches(opts.q);
    if (near.length) {
      return { ...(await listBooks({ ...opts, q: null, ids: near })), closeMatch: true };
    }
  }

  let rows: BookRow[] = [];
  if (ids.length) {
    const { results } = await db()
      .prepare(`${from} WHERE b.id IN (SELECT value FROM json_each(?))`)
      .bind(JSON.stringify(ids))
      .all<BookRow>();
    /* The second statement has no ORDER BY of its own - re-ordering here keeps
       the page in the order the first one chose, whatever the sort was. */
    const byId = new Map(results.map((r) => [r.id, r]));
    rows = ids.map((id) => byId.get(id)).filter((r): r is BookRow => Boolean(r));
  }

  const total = countRow?.n ?? 0;
  return {
    books: await applySetAvailability(rows),
    total,
    inStock: countRow?.inStock ?? 0,
    page,
    pages: Math.max(1, Math.ceil(total / perPage)),
    perPage,
  };
}

// ---------------------------------------------------------------------------
// Single book
// ---------------------------------------------------------------------------

export async function bookBySlug(slug: string): Promise<BookDetail | null> {
  const book = await db()
    .prepare(
      `SELECT b.*, (b.stock - b.reserved) AS available,
              MAX(0, b.incoming - b.reserved_incoming) AS reservable,
              (SELECT percent_off FROM sale_items
                WHERE book_id = b.id
                  AND sale_id = (SELECT id FROM sales WHERE status = 'live')) AS sale_percent,
              NULL AS image_key, NULL AS width, NULL AS height, NULL AS cat_slugs, NULL AS cat_marks, NULL AS rating_avg, 0 AS rating_count
         FROM books b
         WHERE b.slug = ? AND b.status != 'archived' AND ${NOT_DELETED}
           /*
            * A shipment's book has no page of its own.
            *
            * Draft listings are reachable here on purpose, so the owner can
            * look at one before it goes live. A shipment row is a different
            * kind of draft: it has no cover, no description, an Arabic-only
            * title and an address like sh12-4, and it is meant to be read on
            * its shipment's page among the rest of the box. Serving it here
            * would publish forty of those the moment a list was pasted.
            */
           AND b.shipment_id IS NULL`,
    )
    .bind(slug)
    .first<BookDetail>();
  if (!book) return null;

  // A listing that is one option of a set has no stock of its own worth
  // reading; what it can sell depends on the volumes and on what the other
  // options have taken.
  if (book.set_id) await applySetAvailability([book]);

  const [images, cats] = await Promise.all([
    db()
      .prepare('SELECT id, image_key, alt, width, height FROM book_images WHERE book_id = ? ORDER BY sort, id')
      .bind(book.id)
      .all<BookDetail['images'][number]>(),
    db()
      .prepare(
        `SELECT c.id, c.slug, c.name, c.parent_id, c.path, c.sort
           FROM categories c JOIN book_categories bc ON bc.category_id = c.id
          WHERE bc.book_id = ? ORDER BY c.path`,
      )
      .bind(book.id)
      .all<Category>(),
  ]);

  return { ...book, images: images.results, categories: cats.results };
}

/**
 * For 301ing the old WooCommerce /product/<slug>/ URLs.
 *
 * Compared case-insensitively because the two sides disagree on the case of
 * percent-escapes: WordPress stored `%d8%a7`, but the URL parser normalises the
 * incoming path to `%D8%A7`. An exact match silently sends every Arabic-slugged
 * legacy link - which is most of them - to the catalogue instead of the book.
 * LOWER() is ASCII-only in SQLite, which is exactly the range hex escapes use.
 */
export async function slugForLegacy(legacySlug: string): Promise<string | null> {
  const row = await db()
    .prepare(`SELECT slug FROM books WHERE LOWER(legacy_slug) = LOWER(?) AND ${NOT_DELETED_BARE}`)
    .bind(legacySlug)
    .first<{ slug: string }>();
  return row?.slug ?? null;
}

export async function relatedBooks(bookId: number, limit = 6): Promise<BookRow[]> {
  const { results } = await db()
    .prepare(
      `${BOOK_SELECT}
        WHERE b.status = 'live' AND ${NOT_DELETED} AND ${NOT_A_PART} AND b.id != ?1
          AND b.id IN (SELECT bc.book_id FROM book_categories bc
                        WHERE bc.category_id IN
                          (SELECT category_id FROM book_categories WHERE book_id = ?1))
        ORDER BY (b.stock - b.reserved) > 0 DESC, RANDOM() LIMIT ?2`,
    )
    .bind(bookId, limit)
    .all<BookRow>();
  return applySetAvailability(results);
}

/**
 * Books for the home shelf - in stock, with a cover, most recent first.
 *
 * Deliberately not filtered by cover shape, even though the drifting strip
 * needs upright ones: these same rows are the "recently added" grid, which
 * sizes to whatever shape a cover is and shows a wide one perfectly well.
 * Narrowing the query would have quietly dropped books from that grid too.
 * The strip does its own filtering.
 */
export async function shelfBooks(limit = 18): Promise<BookRow[]> {
  const { results } = await db()
    .prepare(
      `${BOOK_SELECT}
        WHERE b.status = 'live' AND ${NOT_DELETED} AND ${NOT_A_PART}
          AND (b.stock - b.reserved) > 0 AND i.image_key IS NOT NULL
        ORDER BY b.created_at DESC, b.id DESC LIMIT ?`,
    )
    .bind(limit)
    .all<BookRow>();
  return applySetAvailability(results);
}

/**
 * The books in the sale that is running, biggest reduction first.
 *
 * Out-of-stock members are kept: they are still in the sale and still show
 * their reduced price, and hiding them would make the count on the owner's
 * screen disagree with the row on the page.
 */
/**
 * How many live books the running sale actually holds.
 *
 * Separate from the preview row, which draws ten. The home page labelled its
 * link "All {onSale.length}" from the preview, so a sale of forty titles
 * advertised itself as "All 10" - understating the offer and implying that was
 * the whole of it.
 */
export async function saleBookCount(): Promise<number> {
  const row = await db()
    .prepare(
      `SELECT COUNT(*) AS n
         FROM books b
         JOIN sale_items si ON si.book_id = b.id
              AND si.sale_id = (SELECT id FROM sales WHERE status = 'live')
        WHERE b.status = 'live' AND ${NOT_DELETED} AND ${NOT_A_PART}`,
    )
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export async function saleBooks(limit = 10): Promise<BookRow[]> {
  const { results } = await db()
    .prepare(
      `${BOOK_SELECT}
        WHERE b.status = 'live' AND ${NOT_DELETED} AND ${NOT_A_PART}
          AND si.percent_off IS NOT NULL
        ORDER BY si.percent_off DESC, b.title COLLATE NOCASE
        LIMIT ?`,
    )
    .bind(limit)
    .all<BookRow>();
  return applySetAvailability(results);
}

/**
 * Books with a delivery on its way, soonest first.
 *
 * Reservable copies lead, because a shipment nobody can claim is something to
 * look forward to rather than something to do. Fully-reserved deliveries are
 * still listed: the books are still arriving, and the card says plainly that
 * every copy is spoken for.
 *
 * `incoming_month` is 'YYYY-MM' text, so ascending is chronological. Nulls sort
 * first in SQLite, which would put "no month given" ahead of a dated delivery,
 * so they are pushed to the back explicitly.
 *
 * Reads through `idx_books_incoming`, a partial index added with the
 * reservations work and until now used by nothing at all.
 */
export async function arrivingBooks(limit = 10): Promise<BookRow[]> {
  const { results } = await db()
    .prepare(
      `${BOOK_SELECT}
        WHERE b.status = 'live' AND b.incoming > 0
        ORDER BY (b.incoming - b.reserved_incoming) > 0 DESC,
                 b.incoming_month IS NULL,
                 b.incoming_month ASC,
                 b.title COLLATE NOCASE
        LIMIT ?`,
    )
    .bind(limit)
    .all<BookRow>();
  return applySetAvailability(results);
}

/**
 * The books in one particular sale, whether or not it is the live one.
 *
 * `saleBooks` reads whatever is running, which is right for the shop and wrong
 * for a preview: the whole point of previewing a draft is seeing it before it
 * runs. The percentage is taken from the named sale rather than the live join,
 * so a draft shows its own numbers.
 */
export async function saleBooksFor(saleId: number, limit = 10): Promise<BookRow[]> {
  const { results } = await db()
    .prepare(
      `${BOOK_SELECT.replace(
        "AND si.sale_id = (SELECT id FROM sales WHERE status = 'live')",
        'AND si.sale_id = ?1',
      )}
        WHERE b.status = 'live' AND ${NOT_DELETED} AND ${NOT_A_PART}
          AND si.percent_off IS NOT NULL
        ORDER BY si.percent_off * b.price_pence DESC, b.title COLLATE NOCASE
        LIMIT ?2`,
    )
    .bind(saleId, limit)
    .all<BookRow>();
  return applySetAvailability(results);
}

/**
 * What the front page shows under the hero, in the owner's order.
 *
 * Read through the versioned cache like the rest of the page: the busiest page
 * on the site should not pay a database read to learn its own shape. The
 * triggers in migration 0053 move the version when this one setting changes, so
 * a reorder shows on the next page view everywhere.
 */
export async function homeLayout(): Promise<HomeSection[]> {
  const [row, cats] = await Promise.all([
    db()
      .prepare(`SELECT value FROM settings WHERE key = 'home_layout'`)
      .first<{ value: string }>(),
    allCategories(),
  ]);
  return parseLayout(row?.value, cats);
}

export interface HomeRow {
  id: number;
  path: string;
  title: string;
  books: BookRow[];
  total: number;
}

let homeRowsCache: { version: number; key: string; value: HomeRow[] } | null = null;

/**
 * The shelf rows the front page shows, and how many each holds.
 *
 * Which shelves, and in what order, is the owner's choice (`homeLayout`). It
 * was a fixed syllabus, hadith and fiqh until the owner wanted new releases in
 * front of them, and a list in the code was the wrong place for a decision about
 * what the shop is showing this month.
 *
 * Cached like everything else the busiest page hits on every load. Each shelf is
 * a `listBooks` call, and this is the page where the read budget was lost once
 * already.
 */
export async function homeRows(shelfIds: number[], perRow = 10): Promise<HomeRow[]> {
  /*
   * Reused for as long as the catalogue has not changed rather than for five
   * minutes. The version removes the need to choose between the read bill and
   * the owner's new book not appearing.
   */
  const version = await catalogueVersion();
  const key = shelfIds.join(',');
  if (homeRowsCache?.version === version && homeRowsCache.key === key) return homeRowsCache.value;

  /*
   * The totals come from the counts the page has already paid for.
   *
   * `listBooks` runs its own COUNT beside the list, which is right on the
   * catalogue - it powers "42 titles - 38 in stock" and the pager. Here it was
   * an extra count of about a thousand rows per shelf for numbers that
   * `categoryCounts()` has already worked out and cached, and which the shelves
   * index on the same page is reading anyway.
   */
  const counts = await categoryCounts();
  const cats = await allCategories();
  const byId = new Map(cats.map((c) => [c.id, c]));

  const value = (
    await Promise.all(
      shelfIds.map(async (id) => {
        const cat = byId.get(id);
        if (!cat) return null;
        const { books } = await listBooks({
          categoryPath: cat.path,
          perPage: perRow,
          withTotal: false,
        });
        return {
          id,
          path: cat.path,
          title: cat.name,
          books,
          // The home page is not language-filtered, so it wants the plain count.
          total: counts.any.get(cat.id) ?? 0,
        };
      }),
    )
  ).filter((row): row is HomeRow => row !== null);

  homeRowsCache = { version, key, value };
  return value;
}

/** Called after a listing changes, so the owner sees their own edit at once. */
export function forgetHomeRows(): void {
  homeRowsCache = null;
  forgetCatalogueVersion();
}

/**
 * Multi-volume sets in stock.
 *
 * The thing this shop is actually known for, and the reason people travel to
 * it - a syllabus set is a decision, not an impulse, so it earns a row of its
 * own rather than being scattered through "recently added".
 *
 * `volumes > 1` rather than a join on the sets tables: a set that is sold only
 * as a whole never gets a `set_id`, and it is still a set to the customer.
 */
export async function setBooks(limit = 10): Promise<BookRow[]> {
  const { results } = await db()
    .prepare(
      `${BOOK_SELECT}
        WHERE b.status = 'live' AND ${NOT_A_PART} AND (b.stock - b.reserved) > 0
          AND b.volumes > 1 AND i.image_key IS NOT NULL
        ORDER BY b.volumes DESC, b.created_at DESC LIMIT ?`,
    )
    .bind(limit)
    .all<BookRow>();
  return applySetAvailability(results);
}

/**
 * Titles that have recently come back onto the shelf.
 *
 * Read from the ledger rather than a new column, because the ledger already
 * records every movement with a reason and a time - a book coming back is a
 * positive `stock` delta, and that is a fact the shop already stores rather
 * than one it has to start keeping.
 *
 * A listing being created is not a restock, and neither is a stocktake: both
 * move many books at once and would drown the row in titles that never went
 * anywhere. What is left is a book that genuinely came back.
 *
 * Cached like the shelf counts. This is a public page, and a join across the
 * ledger on every home view is exactly the shape of thing that once ate most
 * of the daily read budget.
 */
let restockedCache: { at: number; value: BookRow[] } | null = null;

export async function backInStock(limit = 10): Promise<BookRow[]> {
  const now = Date.now();
  if (restockedCache && now - restockedCache.at < 60_000) return restockedCache.value;

  const since = Math.floor(now / 1000) - 60 * 60 * 24 * 30;
  const { results } = await db()
    .prepare(
      `${BOOK_SELECT}
         JOIN (SELECT book_id, MAX(at) AS back
                 FROM stock_ledger
                WHERE field = 'stock' AND delta > 0
                  AND reason NOT IN ('listing created', 'stocktake')
                  AND at > ?
                GROUP BY book_id) r ON r.book_id = b.id
        WHERE b.status = 'live' AND ${NOT_DELETED} AND ${NOT_A_PART}
          AND (b.stock - b.reserved) > 0 AND i.image_key IS NOT NULL
        ORDER BY r.back DESC LIMIT ?`,
    )
    .bind(since, limit)
    .all<BookRow>();

  const value = await applySetAvailability(results);
  restockedCache = { at: now, value };
  return value;
}

/**
 * Fills in `available` for any listing that is part of a set.
 *
 * An ordinary listing keeps `stock - reserved`, which is what the select
 * already returned. A listing in a set has no stock of its own worth reading:
 * what it can sell is decided by the volumes it covers and by what everyone
 * else has taken.
 *
 *     available = min over the volumes it covers of
 *                   (how many of that volume are on the shelf
 *                    − how many are held by *any* option covering it)
 *
 * The sibling part is the point. Somebody holding volumes 1-2 has spoken for
 * one set's first half, so the complete set can no longer be sold that many
 * times either - which is exactly the behaviour the owner described.
 *
 * Deliberately a second query rather than a subquery inside `BOOK_SELECT`:
 * that select runs on every catalogue page, and a correlated join in it is
 * precisely what cost this database 95% of its read budget once already. Sets
 * are rare, so this runs only when one is actually on the page.
 */
async function applySetAvailability<T extends BookRow>(books: T[]): Promise<T[]> {
  const inSets = books.filter((b) => b.set_id);
  if (inSets.length === 0) return books;

  const ids = [...new Set(inSets.map((b) => b.set_id))];
  const { results } = await db()
    .prepare(
      /*
       * Both halves say `deleted_at IS NULL`, and only one of them has to.
       *
       * The outer one does real work: an option in the bin is not a way to buy
       * the set and must not be offered as one. The inner subtraction cannot
       * change either way, because a listing holding copies for an open order
       * cannot be deleted at all - `softDelete` refuses on `reserved > 0` - so
       * a deleted option always contributes zero to that SUM. It is written
       * anyway so that both mentions of `books` here read the same, and so
       * that the invariant is stated where somebody would otherwise have to
       * rediscover it.
       */
      `SELECT m.id AS bookId,
              MIN(v.have - COALESCE((
                SELECT SUM(o.reserved) FROM books o
                 WHERE o.set_id = m.set_id
                   AND o.deleted_at IS NULL
                   AND v.volume BETWEEN o.set_from AND o.set_to
              ), 0)) AS available
         FROM books m
         JOIN book_set_stock v
           ON v.set_id = m.set_id AND v.volume BETWEEN m.set_from AND m.set_to
        WHERE m.set_id IN (${ids.map(() => '?').join(',')})
          AND m.deleted_at IS NULL
        GROUP BY m.id`,
    )
    .bind(...ids)
    .all<{ bookId: number; available: number }>();

  const byId = new Map(results.map((r) => [r.bookId, r.available]));
  for (const book of books) {
    if (!book.set_id) continue;
    // Never negative: an owner who lowers the shelf count below what is
    // already held should read as "none left", not as a negative number.
    book.available = Math.max(0, byId.get(book.id) ?? 0);
  }
  return books;
}

/**
 * The other ways this set can be bought.
 *
 * Every option is an ordinary listing, so this is just its siblings, ordered
 * widest first - the complete set reads as the headline and the parts as ways
 * of breaking it up, which is how the owner thinks of them.
 */
/**
 * The same, for the portal, where a draft counts.
 *
 * `setOptions` is what the shop front reads and so is filtered to live
 * listings. The owner splitting a draft set needs to see the parts they just
 * made, and filtering them out left the page still offering to build them - a
 * second set, on top of the one that already existed.
 */
export async function setOptionsForOwner(setId: number): Promise<BookRow[]> {
  const { results } = await db()
    .prepare(
      `${BOOK_SELECT}
        WHERE b.set_id = ? AND b.status <> 'archived' AND ${NOT_DELETED}
        ORDER BY (b.set_to - b.set_from) DESC, b.set_from`,
    )
    .bind(setId)
    .all<BookRow>();
  return applySetAvailability(results);
}

export async function setOptions(setId: number): Promise<BookRow[]> {
  const { results } = await db()
    .prepare(
      `${BOOK_SELECT}
        WHERE b.set_id = ? AND b.status = 'live' AND ${NOT_DELETED}
        ORDER BY (b.set_to - b.set_from) DESC, b.set_from`,
    )
    .bind(setId)
    .all<BookRow>();
  return applySetAvailability(results);
}

export async function catalogueStats(): Promise<{ titles: number; inStock: number }> {
  const row = await db()
    .prepare(
      `SELECT COUNT(*) AS titles,
              SUM(CASE WHEN (stock - reserved) > 0 THEN 1 ELSE 0 END) AS inStock
         FROM books WHERE status = 'live' AND ${NOT_DELETED_BARE}
                             AND ${NOT_A_PART_BARE}`,
    )
    .first<{ titles: number; inStock: number }>();
  return { titles: row?.titles ?? 0, inStock: row?.inStock ?? 0 };
}

/** Resolves a list of basket ids to current price and availability. */
export async function booksByIds(ids: number[]): Promise<BookRow[]> {
  if (!ids.length) return [];
  const placeholders = ids.map(() => '?').join(',');
  const { results } = await db()
    /*
     * Live books, plus anything on a shipment that is open for reservations.
     *
     * This is what the shop basket and a group basket read, and a reservation
     * now goes through both: a customer adds a book they can have today and a
     * book still at sea the same way, and the shop works out which is which.
     *
     * Checkout separates shelf stock and each incoming shipment into orders,
     * with a 48-hour hold only for the shelf order.
     *
     * The condition is written out rather than loosened. A draft with no
     * shipment stays unbuyable, and so does one whose shipment has arrived or
     * been put away - which is also what shuts reservations off at arrival,
     * with no separate flag to keep in step.
     */
    .prepare(
      /*
       * Never a choice listing itself: the colour is what goes in the box, and
       * the listing is only the page it is chosen on. An id for one - a basket
       * from before it was split into colours - reads as no longer available,
       * which is the truth.
       */
      `${BOOK_SELECT} WHERE b.id IN (${placeholders}) AND ${NOT_DELETED}
         AND b.choice_name IS NULL AND (
         (b.status = 'live' AND b.shipment_id IS NULL)
         OR EXISTS (SELECT 1 FROM shipments s
                     WHERE s.id = b.shipment_id AND s.status = 'open')
       )`,
    )
    .bind(...ids)
    .all<BookRow>();
  return applySetAvailability(results);
}

// ---------------------------------------------------------------------------
// Choices and editions
// ---------------------------------------------------------------------------

/**
 * The choices a listing is sold in, in the owner's order.
 *
 * Exempt from `NOT_A_PART` for the reason `setOptions` is: reading the
 * choices is the whole point. The shop reads live ones; the portal passes
 * `forOwner` and sees drafts too, because a draft listing's choices are
 * drafts with it.
 */
export async function choicesFor(parentId: number, forOwner = false): Promise<BookRow[]> {
  const { results } = await db()
    .prepare(
      `${BOOK_SELECT}
        WHERE b.choice_of = ? AND ${NOT_DELETED}
          AND ${forOwner ? "b.status <> 'archived'" : "b.status = 'live'"}
        ORDER BY b.choice_sort, b.id`,
    )
    .bind(parentId)
    .all<BookRow>();
  return results;
}

/**
 * Where a choice's own address should send somebody.
 *
 * A choice has a slug because every `books` row does, and set parts that
 * became choices have had addresses customers were sent. None of them is a
 * page: the listing is, with that choice picked.
 */
export async function choiceAddress(choiceOf: number, slug: string): Promise<string | null> {
  const parent = await db()
    .prepare(`SELECT slug FROM books WHERE id = ? AND ${NOT_DELETED_BARE} AND status != 'archived'`)
    .bind(choiceOf)
    .first<{ slug: string }>();
  return parent ? `/book/${parent.slug}?choice=${encodeURIComponent(slug)}` : null;
}

export interface Edition {
  id: number;
  slug: string;
  edition_label: string | null;
  price_pence: number;
  available: number;
  status: string;
}

/**
 * The other editions linked to a listing: the A5 beside the A4.
 *
 * Separate listings with their own pages, shown on each other's as one more
 * row of the picker so a customer sees "Size: A4 · A5" without the shop
 * pretending the two are one thing with one stock.
 */
export async function editionsOf(group: number, forOwner = false): Promise<Edition[]> {
  const { results } = await db()
    .prepare(
      `SELECT b.id, b.slug, b.edition_label, b.price_pence, b.status,
              MAX(0, b.stock - b.reserved) AS available
         FROM books b
        WHERE b.edition_group = ? AND ${NOT_DELETED} AND ${NOT_A_PART}
          AND ${forOwner ? "b.status <> 'archived'" : "b.status = 'live'"}
        ORDER BY b.edition_label COLLATE NOCASE, b.id`,
    )
    .bind(group)
    .all<Edition>();
  return results;
}
