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
  /** Two-letter code of where it was written from; null for older reviews. */
  country: string | null;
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
    // Book stars given with an order review are decided with that review.
    .prepare(`SELECT COUNT(*) AS n FROM reviews r WHERE r.status = 'pending'
                AND NOT EXISTS (SELECT 1 FROM shop_reviews s WHERE s.order_id = r.order_id)`)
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

/** Failed deliveries before an order is set aside rather than retried. */
export const INVITE_TRIES = 2;

/** A finished order with at least one book still on the site to review. */
const REVIEWABLE = `
  o.status = 'completed'
  AND EXISTS (SELECT 1 FROM order_items oi JOIN books b ON b.id = oi.book_id
               WHERE oi.order_id = o.id AND b.deleted_at IS NULL AND b.status != 'archived')`;

/** Never asked, has reviewed nothing, and has not failed too often. */
const TO_ASK = `${REVIEWABLE}
  AND o.review_invited_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.order_id = o.id)
  AND NOT EXISTS (SELECT 1 FROM shop_reviews s WHERE s.order_id = o.id)
  AND COALESCE(o.review_invite_failures, 0) < ${INVITE_TRIES}`;

export interface InviteStats {
  /** Still to be asked. */
  left: number;
  /** Asked already, by the "Order complete" message or from the portal. */
  asked: number;
  /** Could not be reached after {@link INVITE_TRIES} tries; set aside. */
  unreachable: number;
}

export async function inviteStats(): Promise<InviteStats> {
  const row = await db()
    .prepare(
      `SELECT
         SUM(CASE WHEN o.review_invited_at IS NULL
                   AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.order_id = o.id)
  AND NOT EXISTS (SELECT 1 FROM shop_reviews s WHERE s.order_id = o.id)
                   AND COALESCE(o.review_invite_failures, 0) < ${INVITE_TRIES} THEN 1 ELSE 0 END) AS left_,
         SUM(CASE WHEN o.review_invited_at IS NOT NULL THEN 1 ELSE 0 END) AS asked,
         SUM(CASE WHEN o.review_invited_at IS NULL
                   AND COALESCE(o.review_invite_failures, 0) >= ${INVITE_TRIES} THEN 1 ELSE 0 END) AS unreachable
         FROM orders o
        WHERE ${REVIEWABLE}`,
    )
    .first<{ left_: number | null; asked: number | null; unreachable: number | null }>();
  return { left: row?.left_ ?? 0, asked: row?.asked ?? 0, unreachable: row?.unreachable ?? 0 };
}

export interface InviteTarget {
  id: number;
  ref: string;
  access_token: string;
  customer_name: string;
  email: string;
  telegram_chat_id: string | null;
  titles: string[];
}

/**
 * Takes the next batch to ask, in one statement.
 *
 * Marking them asked *before* sending is what makes a double press (or two
 * tabs) safe: the second request finds them already taken and cannot message
 * the same customers again. A send that fails is handed back with
 * {@link inviteFailed}.
 */
export async function claimToAsk(limit = INVITE_BATCH): Promise<InviteTarget[]> {
  const { results } = await db()
    .prepare(
      `UPDATE orders SET review_invited_at = unixepoch()
        WHERE id IN (SELECT o.id FROM orders o WHERE ${TO_ASK}
                      ORDER BY COALESCE(o.completed_at, o.created_at) DESC LIMIT ?)
          AND review_invited_at IS NULL
       RETURNING id, ref, access_token, customer_name, email, telegram_chat_id`,
    )
    .bind(limit)
    .all<Omit<InviteTarget, 'titles'>>();
  if (!results.length) return [];

  const ids = results.map((r) => r.id);
  const { results: lines } = await db()
    .prepare(
      `SELECT DISTINCT oi.order_id, b.title
         FROM order_items oi JOIN books b ON b.id = oi.book_id
        WHERE oi.order_id IN (${ids.map(() => '?').join(',')})
          AND b.deleted_at IS NULL AND b.status != 'archived'`,
    )
    .bind(...ids)
    .all<{ order_id: number; title: string }>();
  return results.map((r) => ({ ...r, titles: lines.filter((l) => l.order_id === r.id).map((l) => l.title) }));
}

/** A request that did not go: back in the queue, one try used. */
export async function inviteFailed(orderId: number): Promise<void> {
  await db()
    .prepare(
      `UPDATE orders SET review_invited_at = NULL,
              review_invite_failures = COALESCE(review_invite_failures, 0) + 1
        WHERE id = ?`,
    )
    .bind(orderId)
    .run();
}
