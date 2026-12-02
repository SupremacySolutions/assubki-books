/**
 * Book reviews.
 *
 * Verified buyers only: a review is written from the customer's own order page
 * (the order token is the authority, as for the message box), for a book on
 * that order, once the order is finished. One per book per order. Nothing is
 * public until the owner publishes it from the portal.
 *
 * That is also what lets a book page tell search engines its rating. Google
 * shows review stars for products only when the reviews come from customers
 * and are visible on the page - both true here by construction.
 */

import { env } from 'cloudflare:workers';

export const BODY_MAX = 2000;
export const NAME_MAX = 40;
export const REPLY_MAX = 1000;

export interface Review {
  id: number;
  book_id: number;
  rating: number;
  body: string | null;
  author_name: string;
  verified: number;
  status: 'pending' | 'published' | 'hidden';
  reply: string | null;
  created_at: number;
  published_at: number | null;
}

export interface RatingSummary {
  count: number;
  /** One decimal place, or null when there are none. */
  average: number | null;
  /** How many of each star, 5 down to 1. */
  stars: [number, number, number, number, number];
}

const db = () => env.DB;

/**
 * Whether an order has reached the point where its books can be reviewed:
 * delivered, or collected. Not "ready to collect" - nobody has the books yet.
 */
export function reviewableOrder(status: string, _fulfilment?: string): boolean {
  return status === 'completed';
}

/**
 * "Aisha Khan" -> "Aisha K." - a default the customer can change. A first
 * name and an initial is how reviews are usually signed, and nobody's full
 * name ends up on a public page without them typing it there.
 */
export function suggestedName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '';
  const first = parts[0];
  const last = parts.length > 1 ? ` ${parts[parts.length - 1][0].toUpperCase()}.` : '';
  return `${first}${last}`.slice(0, NAME_MAX);
}

/** Text as the customer typed it, tidied: no control characters, sane spacing. */
export function cleanText(raw: unknown, max: number): string {
  return String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max);
}

/** The books on an order that can be reviewed, with any review already written. */
export async function reviewLines(orderId: number): Promise<
  { book_id: number; title: string; slug: string; review: Review | null }[]
> {
  const { results } = await db()
    .prepare(
      `SELECT oi.book_id, b.title, b.slug
         FROM order_items oi JOIN books b ON b.id = oi.book_id
        WHERE oi.order_id = ? AND b.deleted_at IS NULL AND b.status != 'archived'
        GROUP BY oi.book_id
        ORDER BY MIN(oi.id)`,
    )
    .bind(orderId)
    .all<{ book_id: number; title: string; slug: string }>();
  if (!results.length) return [];
  const { results: written } = await db()
    .prepare('SELECT * FROM reviews WHERE order_id = ?')
    .bind(orderId)
    .all<Review>();
  return results.map((r) => ({ ...r, review: written.find((w) => w.book_id === r.book_id) ?? null }));
}

export type SubmitResult = 'saved' | 'duplicate' | 'not-on-order';

export async function submitReview(input: {
  orderId: number;
  bookId: number;
  rating: number;
  body: string;
  name: string;
}): Promise<SubmitResult> {
  const onOrder = await db()
    .prepare('SELECT 1 FROM order_items WHERE order_id = ? AND book_id = ? LIMIT 1')
    .bind(input.orderId, input.bookId)
    .first();
  if (!onOrder) return 'not-on-order';
  const res = await db()
    .prepare(
      `INSERT INTO reviews (book_id, order_id, rating, body, author_name)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (order_id, book_id) DO NOTHING`,
    )
    .bind(input.bookId, input.orderId, input.rating, input.body || null, input.name)
    .run();
  return (res.meta.changes ?? 0) > 0 ? 'saved' : 'duplicate';
}

export async function ratingSummary(bookId: number): Promise<RatingSummary> {
  const { results } = await db()
    .prepare(`SELECT rating, COUNT(*) AS n FROM reviews WHERE book_id = ? AND status = 'published' GROUP BY rating`)
    .bind(bookId)
    .all<{ rating: number; n: number }>();
  const stars: RatingSummary['stars'] = [0, 0, 0, 0, 0];
  let count = 0;
  let total = 0;
  for (const r of results) {
    stars[5 - r.rating] = r.n;
    count += r.n;
    total += r.rating * r.n;
  }
  return { count, average: count ? Math.round((total / count) * 10) / 10 : null, stars };
}

export async function publishedReviews(bookId: number, limit = 30): Promise<Review[]> {
  const { results } = await db()
    .prepare(
      `SELECT * FROM reviews WHERE book_id = ? AND status = 'published'
        ORDER BY COALESCE(published_at, created_at) DESC LIMIT ?`,
    )
    .bind(bookId, limit)
    .all<Review>();
  return results;
}

export interface ReviewWithBook extends Review {
  title: string;
  slug: string;
  image_key: string | null;
}

/** The newest published reviews across the shop, with their books. */
export async function recentReviews(limit = 60, offset = 0): Promise<ReviewWithBook[]> {
  const { results } = await db()
    .prepare(
      `SELECT r.*, b.title, b.slug,
              (SELECT i.image_key FROM book_images i WHERE i.book_id = b.id ORDER BY i.sort, i.id LIMIT 1) AS image_key
         FROM reviews r JOIN books b ON b.id = r.book_id
        WHERE r.status = 'published' AND b.deleted_at IS NULL
        ORDER BY COALESCE(r.published_at, r.created_at) DESC
        LIMIT ? OFFSET ?`,
    )
    .bind(limit, offset)
    .all<ReviewWithBook>();
  return results;
}

/** The shop-wide figure for the reviews page. */
export async function shopSummary(): Promise<{ count: number; average: number | null; books: number }> {
  const row = await db()
    .prepare(
      `SELECT COUNT(*) AS n, AVG(rating) AS avg, COUNT(DISTINCT book_id) AS books
         FROM reviews WHERE status = 'published'`,
    )
    .first<{ n: number; avg: number | null; books: number }>();
  return {
    count: row?.n ?? 0,
    average: row?.avg ? Math.round(row.avg * 10) / 10 : null,
    books: row?.books ?? 0,
  };
}

// --- the portal -------------------------------------------------------------

export interface AdminReview extends ReviewWithBook {
  order_ref: string | null;
}

export async function adminReviews(status: Review['status'] | 'all' = 'all', limit = 200): Promise<AdminReview[]> {
  const { results } = await db()
    .prepare(
      `SELECT r.*, b.title, b.slug, NULL AS image_key, o.ref AS order_ref
         FROM reviews r JOIN books b ON b.id = r.book_id
         LEFT JOIN orders o ON o.id = r.order_id
        WHERE (?1 = 'all' OR r.status = ?1) AND b.deleted_at IS NULL
        ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END, r.created_at DESC
        LIMIT ?2`,
    )
    .bind(status, limit)
    .all<AdminReview>();
  return results;
}

export async function pendingCount(): Promise<number> {
  const row = await db()
    .prepare(`SELECT COUNT(*) AS n FROM reviews WHERE status = 'pending'`)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export async function setReviewStatus(id: number, status: Review['status']): Promise<void> {
  await db()
    .prepare(
      `UPDATE reviews
          SET status = ?2,
              published_at = CASE WHEN ?2 = 'published' THEN COALESCE(published_at, unixepoch()) ELSE published_at END
        WHERE id = ?1`,
    )
    .bind(id, status)
    .run();
}

export async function setReviewReply(id: number, reply: string): Promise<void> {
  await db().prepare('UPDATE reviews SET reply = ? WHERE id = ?').bind(reply || null, id).run();
}

export async function deleteReview(id: number): Promise<void> {
  await db().prepare('DELETE FROM reviews WHERE id = ?').bind(id).run();
}

// --- asking past customers ----------------------------------------------------

/** How many orders a press of "Ask" covers. Kept small for the email allowance. */
export const INVITE_BATCH = 20;

const NOT_ASKED = `
  o.status = 'completed' AND o.review_invited_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.order_id = o.id)
  AND EXISTS (SELECT 1 FROM order_items oi JOIN books b ON b.id = oi.book_id
               WHERE oi.order_id = o.id AND b.deleted_at IS NULL AND b.status != 'archived')`;

/** Finished orders whose customers were never asked, and have reviewed nothing. */
export async function ordersNotAsked(): Promise<number> {
  const row = await db()
    .prepare(`SELECT COUNT(*) AS n FROM orders o WHERE ${NOT_ASKED}`)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export async function nextToAsk(limit = INVITE_BATCH): Promise<
  { id: number; ref: string; access_token: string; customer_name: string; email: string; telegram_chat_id: string | null; titles: string }[]
> {
  const { results } = await db()
    .prepare(
      `SELECT o.id, o.ref, o.access_token, o.customer_name, o.email, o.telegram_chat_id,
              (SELECT group_concat(title, char(30)) FROM (
                 SELECT DISTINCT b.title FROM order_items oi JOIN books b ON b.id = oi.book_id
                  WHERE oi.order_id = o.id AND b.deleted_at IS NULL AND b.status != 'archived')) AS titles
         FROM orders o
        WHERE ${NOT_ASKED}
        ORDER BY COALESCE(o.completed_at, o.created_at) DESC
        LIMIT ?`,
    )
    .bind(limit)
    .all();
  return results as never;
}

export async function markAsked(orderId: number): Promise<void> {
  await db()
    .prepare('UPDATE orders SET review_invited_at = unixepoch() WHERE id = ? AND review_invited_at IS NULL')
    .bind(orderId)
    .run();
}
