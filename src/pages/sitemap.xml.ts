import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { imageUrl } from '../lib/format';

/**
 * Generated from the database rather than at build time - the admin publishes
 * books without a rebuild, so a static sitemap would go stale the moment the
 * owner adds a title.
 */
/** `imageUrl` carries `&` between its parameters, which XML will not take bare. */
const xml = (value: string) => value.replace(/&/g, '&amp;');

/**
 * When the book page itself last changed, for every book at once.
 *
 * `lastmod` follows a listing's own edits, but a change to the page template
 * changes every page without touching a row - and Google re-reads a page
 * sooner when its sitemap says it changed. Bump this when a release changes
 * what every book page says to a search engine. It is not `updated_at`
 * because that also orders the portal's "recently edited" list and decides
 * whether a channel post is out of date (admin/books/[id].astro).
 *
 * 2026-11-30: the Arabic title moved into the page heading and the cover's
 * description, and the Arabic author joined the title tag.
 */
const BOOK_PAGE_REVISION = Date.UTC(2026, 10, 30) / 1000;

export const GET: APIRoute = async ({ site, url }) => {
  const origin = (site ?? new URL(url.origin)).origin;

  const [books, categories, shipments, preorders, reviewed] = await Promise.all([
    // A part of a set shares its parent's page through a picker, so listing its
    // own address here would offer Google several URLs for one thing to buy.
    // With the cover, for Google Images: a cover is how people recognise the
    // edition they were told to buy, and an image search is a way in. One
    // indexed lookup per book, on a page fetched a few times a day.
    //
    // A newly published book rating changes the page - and the stars Google
    // shows under the result - without touching the book's row, so it counts
    // as a change here too.
    env.DB.prepare(`SELECT b.slug, b.updated_at,
               (SELECT i.image_key FROM book_images i WHERE i.book_id = b.id
                 ORDER BY i.sort, i.id LIMIT 1) AS image_key,
               (SELECT MAX(COALESCE(r.published_at, r.created_at)) FROM reviews r
                 WHERE r.book_id = b.id AND r.status = 'published') AS reviewed_at
          FROM books b
         WHERE b.status = 'live' AND b.deleted_at IS NULL AND b.set_part = 0
         ORDER BY b.slug`).all<{
      slug: string;
      updated_at: number;
      image_key: string | null;
      reviewed_at: number | null;
    }>(),
    env.DB.prepare('SELECT path FROM categories ORDER BY path').all<{ path: string }>(),
    // Shipments and pre-orders have their own addresses now, and those are the
    // pages people search for by name ("Pakistan shipment November"). Only
    // ones that have been given an address; the rest arrive by their number,
    // which redirects.
    env.DB.prepare(`SELECT slug, updated_at FROM shipments
         WHERE status IN ('open','arrived') AND slug IS NOT NULL ORDER BY created_at DESC`)
      .all<{ slug: string; updated_at: number }>(),
    env.DB.prepare(`SELECT slug, updated_at, image_key FROM preorders
         WHERE status = 'open' AND slug IS NOT NULL ORDER BY created_at DESC`)
      .all<{ slug: string; updated_at: number; image_key: string | null }>(),
    // /reviews is noindex until a shop review is published on it (reviews.astro
    // uses shopSummary); listing a noindex page here is reported in Search
    // Console as an error.
    env.DB.prepare(`SELECT MAX(COALESCE(published_at, created_at)) AS at FROM shop_reviews WHERE status = 'published'`)
      .first<{ at: number | null }>(),
  ]);

  /*
   * No `priority`. Google has ignored it for many years, and a number nobody
   * reads invites the belief that the shop is steering something.
   *
   * `lastmod` is read, so everything carries one. The static pages take the
   * newest book's date: they list the catalogue, so they genuinely change when
   * it does.
   */
  const newest = Math.max(BOOK_PAGE_REVISION, ...books.results.map((b) => b.updated_at));
  const day = (at: number) => new Date(at * 1000).toISOString().slice(0, 10);

  const entry = (loc: string, lastmod: number, image?: string | null) =>
    `  <url><loc>${origin}${loc}</loc><lastmod>${day(lastmod)}</lastmod>` +
    (image ? `<image:image><image:loc>${xml(origin + image)}</image:loc></image:image>` : '') +
    `</url>`;

  const body = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">',
    entry('/', newest),
    entry('/catalogue', newest),
    entry('/about', newest),
    // What customers said, with a link to each book: fresh words, and a path
    // from one page to every reviewed book. Only once there is something on it.
    ...(reviewed?.at ? [entry('/reviews', reviewed.at)] : []),
    entry('/shipments', newest),
    entry('/preorders', newest),
    entry('/contact', newest),
    // The policy pages were reachable only from the footer. They are what a
    // buyer - and Google's shopping checks - look for before trusting a shop.
    entry('/delivery', newest),
    entry('/returns', newest),
    entry('/terms', newest),
    entry('/privacy', newest),
    ...categories.results.map((c) => entry(`/catalogue/${c.path}`, newest)),
    ...shipments.results.map((s) => entry(`/shipments/${s.slug}`, s.updated_at)),
    ...preorders.results.map((p) =>
      entry(`/preorders/${p.slug}`, p.updated_at, imageUrl(p.image_key, 'detail')),
    ),
    ...books.results.map((b) =>
      entry(
        `/book/${b.slug}`,
        Math.max(b.updated_at, BOOK_PAGE_REVISION, b.reviewed_at ?? 0),
        imageUrl(b.image_key, 'detail'),
      ),
    ),
    '</urlset>',
  ].join('\n');

  return new Response(body, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
};
