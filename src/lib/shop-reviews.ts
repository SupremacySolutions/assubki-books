/**
 * Reviews of the shop, one per order.
 *
 * Simple on purpose: stars, a few phrases tapped from a short list, optional
 * words, and whether to show a name. Most customers will not write a
 * paragraph, but they will tap two phrases - and the phrases add up into
 * "what customers mention most" on the reviews page.
 *
 * Optional book stars ride along in the same form and are stored as book
 * reviews (lib/reviews.ts), because those are what a book page can show as
 * stars in Google. Publishing a shop review publishes its book stars too.
 *
 * Verified by construction: written only from a finished order's own page.
 * Nothing is public until the owner publishes it.
 */

import { env } from 'cloudflare:workers';
import { currentMonth, monthBounds } from './invoice-month';

/** Phrases for a good order (4-5 stars). Keys are stored; labels are shown. */
export const GOOD_TAGS = [
  ['packed', 'Carefully packed'],
  ['fast', 'Fast delivery'],
  ['described', 'Books as described'],
  ['prices', 'Good prices'],
  ['replies', 'Helpful replies'],
  ['easy', 'Easy to order'],
] as const;

/** Phrases for an order that could have gone better (1-3 stars). */
export const BETTER_TAGS = [
  ['slow', 'Delivery was slow'],
  ['packaging', 'Packaging could be better'],
  ['slow-replies', 'Slow replies'],
  ['not-described', 'Not as described'],
  ['pricey', 'Pricier than expected'],
] as const;

const LABELS: Record<string, string> = Object.fromEntries([...GOOD_TAGS, ...BETTER_TAGS]);
export const tagLabel = (key: string): string => LABELS[key] ?? key;

export const RATING_WORDS = ['', 'Poor', 'Not great', 'Okay', 'Good', 'Excellent'] as const;

export const BODY_MAX = 1500;
export const NAME_MAX = 40;
export const REPLY_MAX = 1000;
export const ANONYMOUS_NAME = 'Verified customer';

export interface ShopReview {
  id: number;
  order_id: number | null;
  rating: number;
  tags: string | null;
  body: string | null;
  author_name: string;
  anonymous: number;
  books: number;
  status: 'pending' | 'published' | 'hidden';
  reply: string | null;
  created_at: number;
  published_at: number | null;
  /** Two-letter code of where it was written from; null for older reviews. */
  country: string | null;
}

/** The name the public sees. */
export const shownName = (r: Pick<ShopReview, 'anonymous' | 'author_name'>): string =>
  r.anonymous ? ANONYMOUS_NAME : r.author_name;

/** Only the phrases that belong to the band the rating falls in. */
export function cleanTags(raw: string[], rating: number): string[] {
  const allowed = new Set<string>((rating >= 4 ? GOOD_TAGS : BETTER_TAGS).map(([k]) => k));
  return [...new Set(raw)].filter((k) => allowed.has(k)).slice(0, 6);
}

export const tagsOf = (r: Pick<ShopReview, 'tags'>): string[] => (r.tags ? r.tags.split(',').filter(Boolean) : []);

const db = () => env.DB;

export async function shopReviewFor(orderId: number): Promise<ShopReview | null> {
  return db().prepare('SELECT * FROM shop_reviews WHERE order_id = ?').bind(orderId).first<ShopReview>();
}

/**
 * Saves the order's review and any book stars, in one batch.
 * 'duplicate' when this order already has one.
 */
export async function submitShopReview(input: {
  orderId: number;
  rating: number;
  tags: string[];
  body: string;
  name: string;
  anonymous: boolean;
  books: number;
  bookRatings: { bookId: number; rating: number }[];
}): Promise<'saved' | 'duplicate'> {
  if (await shopReviewFor(input.orderId)) return 'duplicate';
  const shown = input.anonymous ? ANONYMOUS_NAME : input.name;
  const statements = [
    db()
      .prepare(
        `INSERT INTO shop_reviews (order_id, rating, tags, body, author_name, anonymous, books)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (order_id) DO NOTHING`,
      )
      .bind(input.orderId, input.rating, input.tags.join(',') || null, input.body || null, input.name, input.anonymous ? 1 : 0, input.books),
    ...input.bookRatings.map((b) =>
      db()
        .prepare(
          `INSERT INTO reviews (book_id, order_id, rating, author_name)
           SELECT ?, ?, ?, ?
            WHERE EXISTS (SELECT 1 FROM order_items WHERE order_id = ? AND book_id = ?)
           ON CONFLICT (order_id, book_id) DO NOTHING`,
        )
        .bind(b.bookId, input.orderId, b.rating, shown, input.orderId, b.bookId),
    ),
  ];
  const [first] = await db().batch(statements);
  return (first.meta.changes ?? 0) > 0 ? 'saved' : 'duplicate';
}

export interface ShopSummary {
  count: number;
  average: number | null;
  stars: [number, number, number, number, number];
  /** Good phrases, most mentioned first. */
  mentions: { key: string; label: string; n: number }[];
}

export async function shopSummary(): Promise<ShopSummary> {
  const { results } = await db()
    .prepare(`SELECT rating, tags FROM shop_reviews WHERE status = 'published'`)
    .all<{ rating: number; tags: string | null }>();
  const stars: ShopSummary['stars'] = [0, 0, 0, 0, 0];
  const counts = new Map<string, number>();
  let total = 0;
  for (const r of results) {
    stars[5 - r.rating]++;
    total += r.rating;
    for (const t of (r.tags ?? '').split(',').filter(Boolean)) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  const mentions = GOOD_TAGS.map(([key, label]) => ({ key, label, n: counts.get(key) ?? 0 }))
    .filter((m) => m.n > 0)
    .sort((a, b) => b.n - a.n);
  return {
    count: results.length,
    average: results.length ? Math.round((total / results.length) * 10) / 10 : null,
    stars,
    mentions,
  };
}

export type ShopFilter = { tag?: string; comments?: boolean; stars?: number };

export async function publishedShopReviews(limit: number, offset: number, filter: ShopFilter = {}): Promise<ShopReview[]> {
  const where = [`status = 'published'`];
  const args: unknown[] = [];
  if (filter.tag) {
    where.push(`(',' || COALESCE(tags, '') || ',') LIKE ?`);
    args.push(`%,${filter.tag},%`);
  }
  if (filter.comments) where.push(`body IS NOT NULL AND body != ''`);
  if (filter.stars) {
    where.push('rating = ?');
    args.push(filter.stars);
  }
  const { results } = await db()
    .prepare(
      `SELECT * FROM shop_reviews WHERE ${where.join(' AND ')}
        ORDER BY COALESCE(published_at, created_at) DESC LIMIT ? OFFSET ?`,
    )
    .bind(...args, limit, offset)
    .all<ShopReview>();
  return results;
}

// --- the portal -------------------------------------------------------------

export interface AdminShopReview extends ShopReview {
  order_ref: string | null;
  customer_name: string | null;
  rated_books: number;
}

export async function adminShopReviews(status: ShopReview['status'] | 'all' = 'all', limit = 200): Promise<AdminShopReview[]> {
  const { results } = await db()
    .prepare(
      `SELECT s.*, o.ref AS order_ref, o.customer_name,
              (SELECT COUNT(*) FROM reviews r WHERE r.order_id = s.order_id AND s.order_id IS NOT NULL) AS rated_books
         FROM shop_reviews s LEFT JOIN orders o ON o.id = s.order_id
        WHERE (?1 = 'all' OR s.status = ?1)
        ORDER BY CASE s.status WHEN 'pending' THEN 0 ELSE 1 END, s.created_at DESC
        LIMIT ?2`,
    )
    .bind(status, limit)
    .all<AdminShopReview>();
  return results;
}

export async function shopPendingCount(): Promise<number> {
  const row = await db()
    .prepare(`SELECT COUNT(*) AS n FROM shop_reviews WHERE status = 'pending'`)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export async function reviewSummary() {
  const { start, end } = monthBounds(currentMonth())!;
  const [summaryResult, invitedResult] = await db().batch([
    db().prepare(
      `SELECT AVG(CASE WHEN status = 'published' THEN rating END) AS average,
              COUNT(CASE WHEN status = 'published' THEN 1 END) AS published,
              COUNT(CASE WHEN status = 'pending' THEN 1 END) AS waiting,
              COUNT(CASE WHEN status = 'hidden' THEN 1 END) AS hidden,
              COUNT(CASE WHEN created_at >= ?1 AND created_at < ?2 THEN 1 END) AS thisMonth
         FROM shop_reviews`,
    ).bind(start, end),
    db().prepare(
      `SELECT COUNT(*) AS asked,
              COUNT(CASE WHEN s.id IS NOT NULL OR EXISTS (SELECT 1 FROM reviews r WHERE r.order_id = o.id) THEN 1 END) AS reviewed
         FROM orders o LEFT JOIN shop_reviews s ON s.order_id = o.id
        WHERE o.review_invited_at IS NOT NULL`,
    ),
  ]);
  const summary = summaryResult.results[0] as {
    average: number | null; published: number; waiting: number; hidden: number; thisMonth: number;
  };
  const { asked, reviewed } = invitedResult.results[0] as { asked: number; reviewed: number };
  return { ...summary, askRate: asked ? reviewed / asked : null };
}

/**
 * Publish, hide or delete a shop review - and its book stars with it, so one
 * decision covers everything the customer sent.
 */
export async function setShopReviewStatus(id: number, status: ShopReview['status'], reply?: string): Promise<void> {
  await db().batch([
    db()
      .prepare(
        `UPDATE reviews SET status = ?2,
                published_at = CASE WHEN ?2 = 'published' THEN COALESCE(published_at, unixepoch()) ELSE published_at END
          WHERE order_id = (SELECT order_id FROM shop_reviews WHERE id = ?1) AND order_id IS NOT NULL`,
      )
      .bind(id, status),
    db()
      .prepare(
        `UPDATE shop_reviews SET status = ?2,
                reply = CASE WHEN ?3 IS NULL THEN reply ELSE NULLIF(?3, '') END,
                published_at = CASE WHEN ?2 = 'published' THEN COALESCE(published_at, unixepoch()) ELSE published_at END
          WHERE id = ?1`,
      )
      .bind(id, status, reply ?? null),
  ]);
}

export async function setShopReviewReply(id: number, reply: string): Promise<void> {
  await db().prepare('UPDATE shop_reviews SET reply = ? WHERE id = ?').bind(reply || null, id).run();
}

export async function deleteShopReview(id: number): Promise<void> {
  await db().batch([
    db()
      .prepare('DELETE FROM reviews WHERE order_id = (SELECT order_id FROM shop_reviews WHERE id = ?) AND order_id IS NOT NULL')
      .bind(id),
    db().prepare('DELETE FROM shop_reviews WHERE id = ?').bind(id),
  ]);
}
