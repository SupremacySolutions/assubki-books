import { deliverToOwner, flushHeldOwnerPushes, ownerPrefs, pushCustomerProblem, pushToOwner } from './owner-push';
import { isSummaryDue, morningSummary } from './morning-summary';
import { inQuietHours, londonDate } from './owner-push-rules';
import { warningInput } from './portal-status';
import { dashboardBanners } from './warnings';

/**
 * The owner's phone notifications that no customer action sets off, run by
 * the quarter-hourly sweep (workers/expire-holds):
 *
 * - what quiet hours held back, sent once they end;
 * - a shelf hold with six hours left, once per hold;
 * - something customers would notice (the dashboard's red banners), once a day
 *   per problem;
 * - the eight o'clock summary, once per London day and only when there is
 *   something in it.
 *
 * Each pass guards itself, so running every quarter-hour is the point. None
 * of them throws: a push service having a bad minute must not stop the rest
 * of the sweep.
 */

const HOLD_WARN_SECONDS = 6 * 3600;

async function setting(db: D1Database, key: string): Promise<string | null> {
  const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

async function putSetting(db: D1Database, key: string, value: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, unixepoch())
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = unixepoch()`,
    )
    .bind(key, value)
    .run();
}

/**
 * Holds with six hours or less to run, told once each.
 *
 * The flag is set in the same statement that picks the orders, before any
 * push is tried: a hold is warned about at most once even if two sweeps
 * overlap or a push fails. Extending the hold clears it (extend.ts), so the
 * new deadline gets its own warning.
 */
export async function warnEndingHolds(db: D1Database): Promise<number> {
  const { results } = await db
    .prepare(
      `UPDATE orders SET hold_warned_at = unixepoch()
        WHERE id IN (
          SELECT id FROM orders
           WHERE status = 'requested' AND expires_at IS NOT NULL
             AND expires_at > unixepoch() AND expires_at <= unixepoch() + ?1
             AND lapsed_at IS NULL AND hold_warned_at IS NULL
           ORDER BY expires_at LIMIT 20)
        RETURNING ref, customer_name, expires_at`,
    )
    .bind(HOLD_WARN_SECONDS)
    .all<{ ref: string; customer_name: string; expires_at: number }>();
  for (const o of results) {
    const hours = Math.max(1, Math.round((o.expires_at - Date.now() / 1000) / 3600));
    await pushToOwner('hold_ending', {
      title: `Hold runs out in ${hours} ${hours === 1 ? 'hour' : 'hours'}`,
      body: `${o.customer_name} · ${o.ref} · confirm or let it go`,
      url: `/admin/orders/${o.ref}`,
    });
  }
  return results.length;
}

/** The dashboard's red banners, each pushed at most once a day. */
export async function pushCustomerProblems(): Promise<number> {
  const banners = dashboardBanners(await warningInput({ fresh: true }));
  let sent = 0;
  for (const b of banners) sent += await pushCustomerProblem(b.text, b.href);
  return sent;
}

/** The eight o'clock summary. Marks the day as done even when there was nothing to say. */
export async function sendMorningSummary(db: D1Database, now = new Date()): Promise<boolean> {
  if (!isSummaryDue(now, await setting(db, 'summary_sent_on'))) return false;

  /*
   * Three parts, each the owner's to switch off: orders to post with payments
   * to chase (the `summary` kind), reviews to publish, and books that ran out.
   * Quiet hours that end after eight push it back to when they end: the day is
   * only marked done once it has gone, so a later sweep picks it up.
   */
  const prefs = await ownerPrefs();
  if (inQuietHours(prefs, now)) return false;
  await putSetting(db, 'summary_sent_on', londonDate(now));
  if (!prefs.kinds.summary && !prefs.summaryReviews && !prefs.summaryOutOfStock) return false;

  const [work, reviews] = await db.batch([
    db.prepare(
      `SELECT
         SUM(CASE WHEN status = 'paid' AND fulfilment <> 'collection' THEN 1 ELSE 0 END) AS toPost,
         SUM(CASE WHEN status = 'awaiting_payment' THEN 1 ELSE 0 END) AS unpaidOrders,
         SUM(CASE WHEN status = 'awaiting_payment'
                  THEN COALESCE(total_pence, subtotal_pence) ELSE 0 END) AS unpaidPence
         FROM orders
        /* Every order with its books in, as the dashboard counts them: a
           reservation whose books have arrived is ordinary work by now. */
        WHERE NOT EXISTS (SELECT 1 FROM order_items wi WHERE wi.order_id = orders.id AND wi.from_incoming = 1)`,
    ),
    db.prepare(
      `SELECT (SELECT COUNT(*) FROM shop_reviews WHERE status = 'pending') +
              (SELECT COUNT(*) FROM reviews r WHERE r.status = 'pending'
                 AND NOT EXISTS (SELECT 1 FROM shop_reviews s WHERE s.order_id = r.order_id)) AS n`,
    ),
  ]);
  const w = (work.results[0] ?? {}) as Record<string, number | null>;
  const r = (reviews.results[0] ?? {}) as Record<string, number | null>;

  let ranOut: { title: string; views: number }[] | null = null;
  if (prefs.summaryOutOfStock) {
    // Live books now sold out whose last copy went in the past day.
    const { results } = await db
      .prepare(
        `SELECT b.title FROM books b
          WHERE b.status = 'live' AND b.deleted_at IS NULL AND b.shipment_id IS NULL AND b.set_part = 0
            AND (b.stock - b.reserved) <= 0
            AND EXISTS (SELECT 1 FROM stock_ledger l WHERE l.book_id = b.id AND l.delta < 0
                          AND l.at > unixepoch() - 86400)
          LIMIT 20`,
      )
      .all<{ title: string }>();
    ranOut = results.map((b) => ({ title: b.title, views: 0 }));
  }

  const orders = prefs.kinds.summary;
  const summary = morningSummary({
    toPost: orders ? Number(w.toPost ?? 0) : 0,
    unpaidPence: orders ? Number(w.unpaidPence ?? 0) : 0,
    unpaidOrders: orders ? Number(w.unpaidOrders ?? 0) : 0,
    reviewsWaiting: prefs.summaryReviews ? Number(r.n ?? 0) : 0,
    ranOut,
  });
  if (!summary) return false;
  // Straight to the devices: quiet hours are checked above, and the `summary`
  // kind switched off must not silence reviews the owner still asked for.
  await deliverToOwner('summary', { ...summary, url: '/admin' });
  return true;
}

export interface OwnerSweep {
  flushed: number;
  holdsWarned: number;
  problems: number;
  summary: boolean;
}

/** Every owner pass, each insulated from the others. */
export async function ownerSweep(db: D1Database, now = new Date()): Promise<OwnerSweep> {
  const safe = async <T>(name: string, run: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await run();
    } catch (err) {
      console.error(`owner pass "${name}" failed:`, err);
      return fallback;
    }
  };
  return {
    flushed: await safe('held notifications', () => flushHeldOwnerPushes(now), 0),
    holdsWarned: await safe('holds ending', () => warnEndingHolds(db), 0),
    problems: await safe('customer problems', () => pushCustomerProblems(), 0),
    summary: await safe('morning summary', () => sendMorningSummary(db, now), false),
  };
}
