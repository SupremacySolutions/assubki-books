/**
 * The shop's quarter-hourly sweep. Its name is older than what it does: it
 * no longer releases stock from anything - holds and reservations that run out
 * are flagged for the owner, who decides.
 *
 * A request holds its copies for 48 hours so payment can be arranged over
 * Telegram without someone else taking the same book. If nothing happens in
 * that window the hold has to lapse, or a browsing customer who abandons a
 * basket quietly takes the last copy off sale forever.
 *
 * The release itself is shared with the site through releaseHold() rather than
 * written out again here, which is what it used to be.
 *
 * This mirrors expireStaleHolds() in src/lib/orders.ts, which the order API
 * also calls inline - whether a customer can buy the last copy must not depend
 * on when this job last fired. This Worker is the safety net that keeps the
 * catalogue's *displayed* availability honest between orders.
 */

import { flagLapsedHolds, flagLapsedReservations } from '../../src/lib/stock-release';
import { pruneSearches } from '../../src/lib/searches';
import { pruneAlerts, drainStockAlerts } from '../../src/lib/stock-alerts';
import { purgeDeletedBooks } from '../../src/lib/book-deletion';
import { pruneBulkEdits } from '../../src/lib/bulk-undo';
import { pruneEmailFailures, pruneSentEmails } from '../../src/lib/email';
import { pruneRequests } from '../../src/lib/book-requests';
import { prunePreorderInterest } from '../../src/lib/preorders';
import { pruneCompletedOrders } from '../../src/lib/order-retention';
import { drainArrivalNotices } from '../../src/lib/shipment-notify';
import { drainPreorderMail } from '../../src/lib/preorder-mail';
import { SITE } from '../../src/lib/format';
import { syncChannelStock } from '../../src/lib/publish';
import { pullSearchConsole } from '../../src/lib/search-console';
import { ownerSweep } from '../../src/lib/owner-sweep';
import { runSaleSchedule } from '../../src/lib/sale-schedule';

interface Env {
  DB: D1Database;
  /** Unset in production: with no secret there is no manual trigger at all. */
  SWEEP_SECRET?: string;
  /** Only the sweep below touches it; the hold release needs no bucket. */
  UPLOADS?: R2Bucket;
  /** Search Console pull (src/lib/search-console.ts); unset means no pull. */
  GSC_SERVICE_ACCOUNT?: string;
  GSC_SITE?: string;
}

/*
 * The portal's own passes, run by the timer and by the manual trigger alike:
 * the daily Search Console pull and the owner's phone notifications. Each
 * guards itself, so running it every quarter-hour is the
 * point rather than a cost.
 */
async function portalPasses(env: Env): Promise<void> {
  /*
   * Once a day, the three days Google has most likely finished: three, four
   * and five days ago. A day Google had not finalised on its first pull comes
   * back empty, and is asked for again on the next two days rather than being
   * marked done with nothing in it. Rows are upserted, so asking twice is
   * harmless.
   */
  const gsc = await stage('search console', async () => {
    const day = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
    const done = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'gsc_pulled_day'`).first<{ value: string }>();
    if (done?.value === day) return null;
    let stored = 0;
    for (const back of [3, 4, 5]) {
      const d = new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
      const n = await pullSearchConsole(env.DB, env, d);
      if (n === null) return null;
      stored += n;
    }
    await env.DB.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES ('gsc_pulled_day', ?, unixepoch())
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = unixepoch()`,
    ).bind(day).run();
    return { day, stored };
  });
  if (gsc) console.log(`pulled ${gsc.stored} Google search row(s) for the three days up to ${gsc.day}`);

  // Sales with their own start and end dates.
  const sales = await stage('sale dates', () => runSaleSchedule(env.DB));
  if (sales && (sales.ended || sales.started)) {
    console.log(`sales: ${sales.ended} ended on their date, ${sales.started} started on theirs`);
  }

  // The owner's phone: held notifications, holds about to run out, problems
  // customers would notice, and the eight o'clock summary.
  const owner = await stage('owner notifications', () => ownerSweep(env.DB));
  if (owner && (owner.flushed || owner.holdsWarned || owner.problems || owner.summary)) {
    console.log(
      `owner: ${owner.flushed} held sent, ${owner.holdsWarned} hold(s) warned, ` +
        `${owner.problems} problem(s) told${owner.summary ? ', morning summary sent' : ''}`,
    );
  }
}

/**
 * Shelf holds that have run out, marked rather than cancelled.
 *
 * The Worker is still named for expiring holds and no longer does: renaming it
 * would mean a new Worker, a new cron and a gap while the old one is deleted,
 * for a change of vocabulary. What it releases now is reservations; what it
 * does to a lapsed hold is point at it.
 */
export async function markLapsedHolds(db: D1Database): Promise<number> {
  return flagLapsedHolds(db);
}

/**
 * Reservations that were never answered after the books landed - flagged for
 * the owner, never cancelled.
 *
 * Named `expireUnpaidReservations` until 16 October, when it still released
 * the copies and closed the order. That closed two confirmed orders on 13
 * October with payment details already sent. It now does what the shelf holds
 * do: marks the order so the portal puts it in front of the owner, who gives
 * them another week or cancels.
 *
 * Still keyed on `pay_by` and never `expires_at` - `confirm.ts` leaves the
 * stale forty-eight hour value on every confirmed order - and still skips an
 * order with a fresh claim on a later delivery or an arrival notice nobody
 * managed to send. See `RESERVATION_DUE`.
 */
export async function flagUnpaidReservations(db: D1Database): Promise<number> {
  return flagLapsedReservations(db);
}

/**
 * Clears out group baskets nobody ever sent.
 *
 * They hold no stock, so nothing is at stake in leaving them - but a table of
 * abandoned class lists is not worth a Worker of its own, and this one already
 * wakes up every quarter of an hour with the database to hand.
 */
export async function expireGroupBaskets(db: D1Database): Promise<number> {
  /*
   * Deleted by the condition, not by a list of ids.
   *
   * This used to read the ids and build `IN (?,?,...)` from them, one bound
   * parameter per basket. D1 refuses a statement with more than a hundred, so
   * the hundred-and-first abandoned basket did not merely fail to be cleared -
   * it threw, and every stage after it in the sweep was skipped along with it.
   *
   * Naming the condition twice removes the ceiling rather than raising it: the
   * count of rows no longer has anything to do with the count of parameters.
   * Both statements share one batch, so the items cannot outlive their basket.
   */
  const now = Math.floor(Date.now() / 1000);
  const gone = `SELECT id FROM group_baskets WHERE order_ref IS NULL AND expires_at < ?1`;
  const [, baskets] = await db.batch([
    db.prepare(`DELETE FROM group_basket_items WHERE group_id IN (${gone})`).bind(now),
    db.prepare(`DELETE FROM group_baskets WHERE order_ref IS NULL AND expires_at < ?1`).bind(now),
  ]);
  return baskets.meta.changes ?? 0;
}

/**
 * Removes payment screenshots once the order they belong to is over.
 *
 * A screenshot of a bank transfer shows a balance, an account number and a real
 * name. The shop needs it to check one payment against one order; it has no
 * business keeping it for years, and the thread tells the customer plainly that
 * it will not.
 *
 * **Six months, not immediately.** A screenshot is the shop's only record of a
 * payment it could not check any other way, so it has to outlive the argument
 * it might be needed for - a chargeback, a dispute, or a question from the
 * customer months later - rather than the order it belongs to.
 *
 * The `messages` row stays and only `image_key` is nulled, so the conversation
 * still reads as a conversation - "they sent a photo here, and it has since
 * been removed" - rather than developing a hole.
 *
 * `expired` is swept alongside `completed` and `cancelled`. It now means only
 * a reservation that went unpaid after its books landed - a shelf hold that
 * runs out is flagged and left alive - and that is just as over as a cancelled
 * order, so the same rule applies.
 */
const KEEP_AFTER_CLOSE = 183 * 24 * 60 * 60;

export async function sweepProofs(
  db: D1Database,
  bucket: R2Bucket | undefined,
): Promise<number> {
  if (!bucket) return 0;

  const cutoff = Math.floor(Date.now() / 1000) - KEEP_AFTER_CLOSE;

  /*
   * `completed_at` where there is one, `updated_at` otherwise - a cancelled or
   * expired order records no closing timestamp of its own, and the moment it
   * was last written is the moment it closed.
   */
  const { results } = await db
    .prepare(
      `SELECT m.id, m.image_key
         FROM messages m JOIN orders o ON o.id = m.order_id
        WHERE m.image_key IS NOT NULL
          AND o.status IN ('completed', 'cancelled', 'expired')
          AND COALESCE(o.completed_at, o.updated_at) < ?
        LIMIT 200`,
    )
    .bind(cutoff)
    .all<{ id: number; image_key: string }>();

  if (!results.length) return 0;

  /*
   * The object goes first. If the run dies between the two, the next sweep
   * finds the row again and deletes an object that is already gone, which R2
   * treats as success - the other order would leave a file nothing points at
   * and nothing will ever come back for.
   *
   * One object failing no longer abandons the rest. The rows whose objects did
   * go are cleared; the rest keep their pointers and are found again next time,
   * which is what makes a partial run safe to repeat.
   */
  const cleared: number[] = [];
  for (const row of results) {
    try {
      await bucket.delete(row.image_key);
      cleared.push(row.id);
    } catch (err) {
      console.error(`could not remove ${row.image_key}, leaving its row for the next sweep:`, err);
    }
  }
  if (!cleared.length) return 0;

  /*
   * `json_each` rather than a placeholder per id. Two hundred rows are read at
   * a time and D1 refuses more than a hundred bound parameters, so the list
   * became a thrown error at a hundred and one - after the objects had already
   * been deleted, leaving every one of those rows pointing at a file that was
   * no longer there.
   */
  await db
    .prepare(`UPDATE messages SET image_key = NULL WHERE id IN (SELECT value FROM json_each(?1))`)
    .bind(JSON.stringify(cleared))
    .run();

  return cleared.length;
}

/**
 * One pass of the sweep, insulated from the others.
 *
 * These stages are independent jobs that happen to share a timer, and they ran
 * as one unbroken sequence: the first to throw took every later one with it,
 * silently, until the next quarter hour - and then threw again. That is the
 * worst possible failure for the two that matter most. A customer whose books
 * have landed is told by `drainArrivalNotices`, and a reservation that nobody
 * answered is flagged by `flagUnpaidReservations`; both sit behind other
 * work that has nothing to do with either.
 *
 * So a stage that fails is logged loudly and the rest still run. It does not
 * paper over the failure - the error is named, and the stage will be attempted
 * again on the next tick, which is what a retry looks like here.
 */
async function stage<T>(name: string, run: () => Promise<T>): Promise<T | null> {
  try {
    return await run();
  } catch (err) {
    console.error(`sweep stage "${name}" failed, continuing with the rest:`, err);
    return null;
  }
}

export default {
  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    const lapsed = await stage('flag lapsed holds', () => markLapsedHolds(env.DB));
    if (lapsed) console.log(`${lapsed} hold(s) ran out and are waiting on the owner`);

    const unpaid = await stage('flag unanswered reservations', () =>
      flagUnpaidReservations(env.DB),
    );
    if (unpaid) console.log(`${unpaid} reservation(s) ran out and are waiting on the owner`);

    /*
     * Telling people their shipment landed, a few at a time.
     *
     * Deliberately here rather than in the request that marks a shipment
     * arrived: forty customers is forty outbound requests, which is more than
     * one handler may make and most of a day's mail allowance. Spread over
     * quarter-hours it stays inside both, and a failure becomes a retry.
     */
    const told = await stage('arrival notices', () => drainArrivalNotices(env.DB, SITE.url));
    if (told && (told.sent || told.failed)) {
      console.log(`told ${told.sent} customer(s) their shipment arrived, ${told.failed} to retry`);
    }

    /*
     * The people waiting for a title that came back, whose message did not go.
     *
     * The admin action that raised the stock already tried, and for almost
     * everybody that is the end of it. This stage is what makes the difference
     * between "the provider had a bad minute" and "that customer never heard":
     * the row is still there, still owed, and backing off until it is taken.
     *
     * It also catches a restock done while the mail provider was down entirely,
     * where the first attempt had no chance at all.
     */
    const alerts = await stage('back-in-stock alerts', () =>
      drainStockAlerts(env.DB, SITE.url),
    );
    if (alerts && (alerts.sent || alerts.failed)) {
      console.log(`told ${alerts.sent} waiting customer(s) a book is back, ${alerts.failed} to retry`);
    }

    /*
     * The rest of a pre-order mailing, and anything the provider refused.
     *
     * The owner's press sends the first batch itself; this is what finishes a
     * long list and retries a refusal - a day's allowance used up, say - rather
     * than leaving those people unwritten to.
     */
    const preorderMail = await stage('pre-order emails', () => drainPreorderMail(env.DB));
    if (preorderMail && (preorderMail.sent || preorderMail.failed)) {
      console.log(`sent ${preorderMail.sent} pre-order email(s), ${preorderMail.failed} to retry`);
    }

    /*
     * Channel posts out of step with the shop.
     *
     * After the releases above, so a hold that lapsed this run puts its copy
     * back on the channel too. Also the net under every route that asks for
     * this itself: a `waitUntil` the runtime cut short leaves a post at most a
     * quarter of an hour behind rather than wrong until the owner notices.
     */
    const channel = await stage('channel stock', () => syncChannelStock(null, SITE.url, env.DB));
    if (channel && (channel.edited || channel.failed)) {
      console.log(`brought ${channel.edited} channel post(s) up to date, ${channel.failed} to retry`);
    }

    const groups = await stage('group baskets', () => expireGroupBaskets(env.DB));
    if (groups) console.log(`cleared ${groups} abandoned group basket(s)`);

    const proofs = await stage('payment screenshots', () => sweepProofs(env.DB, env.UPLOADS));
    if (proofs) console.log(`removed ${proofs} payment screenshot(s) from closed orders`);

    const completed = await stage('prune completed orders', () => pruneCompletedOrders(env.DB));
    if (completed) console.log(`removed ${completed} completed order(s) older than two years`);

    /*
     * A log nobody trims is a liability rather than an asset. This is free
     * text a customer typed into a search box, and people occasionally type
     * things that identify them; ninety days is long enough to see a pattern
     * worth ordering against and short enough not to be a record.
     */
    const searches = await stage('prune searches', () => pruneSearches(env.DB));
    if (searches) console.log(`pruned ${searches} search(es) older than 90 days`);

    // Nobody replies to a Telegram notification from two months ago, and an
    // unbounded lookup table is a liability rather than a feature.
    const notices = await stage('prune owner notices', () =>
      env.DB.prepare('DELETE FROM owner_notices WHERE at < unixepoch() - 60 * 86400').run(),
    );
    if (notices?.meta.changes) console.log(`pruned ${notices.meta.changes} old owner notice(s)`);

    /*
     * "Tell me when it is back" for a book that never came back.
     *
     * Those rows are deleted when the message is sent, so this only catches
     * the ones with no ending - and the privacy page promises the address does
     * not outlive its purpose, which was true of every case except the one
     * that never resolves.
     */
    const stale = await stage('prune back-in-stock requests', () => pruneAlerts(env.DB));
    if (stale) console.log(`forgot ${stale} unanswered back-in-stock request(s)`);

    /*
     * Listings whose month in the bin is up.
     *
     * This is the only place the shop destroys anything of a listing's - the
     * photographs in R2 and, by cascade, its whole stock ledger. Deleting one
     * in the portal takes it off the shop and does nothing irreversible; this
     * is the half that cannot be taken back, deliberately put a long way from
     * the button that starts it.
     *
     * No Telegram call: the announcement came down thirty days ago, when the
     * listing went in, because a bot can only delete its own post within 48
     * hours and deferring it here would fail every time.
     */
    const destroyed = await stage('purge deleted listings', () =>
      purgeDeletedBooks(env.DB, env.UPLOADS),
    );
    if (destroyed) console.log(`destroyed ${destroyed} listing(s) whose time in the bin ran out`);

    // The undo offer lasts a day; the record of who did what lasts a week.
    const edits = await stage('prune bulk edits', () => pruneBulkEdits(env.DB));
    if (edits) console.log(`forgot ${edits} finished bulk edit record(s)`);

    /*
     * Requests to find a book that nobody ever dealt with.
     *
     * The backstop that keeps the ninety days on the privacy page true even
     * when the owner never reaches one. Unlike the back-in-stock rows above,
     * these hold an address with no message coming to end them, so this sweep
     * is the only ending some of them have.
     */
    const asked = await stage('prune book requests', () => pruneRequests(env.DB));
    if (asked) console.log(`forgot ${asked} unanswered book request(s)`);

    // Names on pre-orders closed more than ninety days ago - the other half of
    // the same promise on the privacy page.
    const interested = await stage('prune pre-order interest', () => prunePreorderInterest(env.DB));
    if (interested) console.log(`forgot ${interested} registration(s) on long-closed pre-orders`);

    // Refused emails kept to resend: thirty days, as the portal says.
    const unsentGone = await stage('prune failed emails', () => pruneEmailFailures(env.DB));
    if (unsentGone) console.log(`forgot ${unsentGone} failed email(s) older than thirty days`);

    // Copies of sent emails, kept only to catch a bounce: seven days.
    const sentGone = await stage('prune sent emails', () => pruneSentEmails(env.DB));
    if (sentGone) console.log(`forgot ${sentGone} sent email copies older than seven days`);

    await portalPasses(env);
  },

  /**
   * Manual trigger, for `wrangler dev` only.
   *
   * This ran every mutation the cron does - expiring holds, clearing group
   * baskets, deleting payment screenshots - to anybody who found the URL, and
   * `workers.dev` is on by default, so the URL was public. It was put here as a
   * convenience for testing and was reachable in production.
   *
   * Now: refused unless a secret is configured *and* matched, and refused
   * outright on anything but POST, so it cannot be fired by a crawler
   * following a link. With no secret set there is no manual trigger at all,
   * which is the right default for production - the cron needs none of this.
   */
  async fetch(request: Request, env: Env): Promise<Response> {
    const secret = env.SWEEP_SECRET;
    if (!secret) return new Response('Not found', { status: 404 });
    if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });

    const offered = request.headers.get('X-Sweep-Secret') ?? '';
    // Length first, then a full scan, so a timing difference cannot leak the
    // secret a character at a time - the same shape as the order token compare.
    const a = new TextEncoder().encode(secret);
    const b = new TextEncoder().encode(offered);
    let diff = a.length === b.length ? 0 : 1;
    for (let i = 0; i < a.length && i < b.length; i++) diff |= a[i] ^ b[i];
    if (diff !== 0) return new Response('Not found', { status: 404 });

    /*
     * The same passes the timer runs, in the same order.
     *
     * A manual trigger that does less than the scheduled one is a trigger you
     * cannot test the scheduled one with - and these two are the passes most
     * worth being able to run on demand, because one releases stock and the
     * other writes to customers.
     */
    const lapsed = await markLapsedHolds(env.DB);
    const unpaid = await flagUnpaidReservations(env.DB);
    const told = await drainArrivalNotices(env.DB, SITE.url);
    const alerts = await drainStockAlerts(env.DB, SITE.url);
    const preorderMail = await drainPreorderMail(env.DB);
    const channel = await syncChannelStock(null, SITE.url, env.DB);
    const groups = await expireGroupBaskets(env.DB);
    const proofs = await sweepProofs(env.DB, env.UPLOADS);
    const completed = await pruneCompletedOrders(env.DB);
    const searches = await pruneSearches(env.DB);
    // The purge belongs here for the reason stated above: a manual trigger that
    // does less than the scheduled one is a trigger you cannot test the
    // scheduled one with, and this is the pass that destroys things.
    const destroyed = await purgeDeletedBooks(env.DB, env.UPLOADS);
    const edits = await pruneBulkEdits(env.DB);
    const asked = await pruneRequests(env.DB);
    const interested = await prunePreorderInterest(env.DB);
    const unsentGone = await pruneEmailFailures(env.DB);
    const sentGone = await pruneSentEmails(env.DB);
    await portalPasses(env);
    return Response.json({
      lapsed, unpaid, told, alerts, preorderMail, channel, groups, proofs, completed, searches, destroyed, edits, asked,
      interested, unsentGone, sentGone,
    });
  },
} satisfies ExportedHandler<Env>;
