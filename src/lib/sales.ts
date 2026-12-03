import { env } from 'cloudflare:workers';
import { getSetting } from './settings';

/**
 * Sales, and the discount on a whole order.
 *
 * Two separate things that happen to both reduce a total. A sale is a named
 * set of books each with its own percentage; the order discount is a standing
 * rule about size ("£85 or more, take 10% off") that runs whether or not a sale
 * is on.
 *
 * The order they apply in is not arbitrary. The threshold is tested against
 * the total *after* the sale, so a basket is never told it qualifies on
 * figures it will not be charged.
 */

export interface LiveSale {
  id: number;
  name: string;
  blurb: string | null;
  /** The largest percentage in the sale. Calculated, never typed. */
  headline: number;
}

export interface OrderDiscount {
  active: boolean;
  /** The order has to reach this, after any sale, before it applies. */
  thresholdPence: number;
  percent: number;
}

/**
 * The sale that is running, if one is.
 *
 * Cached for a minute like the shelf counts, because this is read on the home
 * page, every catalogue page and every book page. Without the cache it is a
 * query on every view of a 225-book shop, which is the shape of thing that
 * cost this project 95% of its read budget once already.
 */
let saleCache: { at: number; value: LiveSale | null } | null = null;

export function forgetSale(): void {
  saleCache = null;
}

export async function liveSale(): Promise<LiveSale | null> {
  const now = Date.now();
  if (saleCache && now - saleCache.at < 60_000) return saleCache.value;

  const row = await env.DB.prepare(
    `SELECT s.id, s.name, s.blurb,
            COALESCE((SELECT MAX(percent_off) FROM sale_items WHERE sale_id = s.id), 0) AS headline
       FROM sales s WHERE s.status = 'live'`,
  ).first<LiveSale>();

  const value = row && row.headline > 0 ? row : null;
  saleCache = { at: now, value };
  return value;
}

/** The standing order discount. Cached with the sale, for the same reason. */
let discountCache: { at: number; value: OrderDiscount } | null = null;

export function forgetOrderDiscount(): void {
  discountCache = null;
}

export async function orderDiscount(): Promise<OrderDiscount> {
  const now = Date.now();
  if (discountCache && now - discountCache.at < 60_000) return discountCache.value;

  const [on, threshold, percent] = await Promise.all([
    getSetting('order_discount_active'),
    getSetting('order_discount_threshold'),
    getSetting('order_discount_percent'),
  ]);

  const value: OrderDiscount = {
    active: on === '1',
    thresholdPence: Math.max(0, Math.round(Number(threshold) * 100) || 0),
    percent: Math.min(90, Math.max(0, Math.round(Number(percent)) || 0)),
  };
  discountCache = { at: now, value };
  return value;
}

/** What a book costs once its sale percentage is taken off. */
export function salePrice(pencePrice: number, percentOff: number | null | undefined): number {
  if (!percentOff || percentOff <= 0) return pencePrice;
  return Math.round((pencePrice * (100 - percentOff)) / 100);
}

export interface BasketLine {
  pricePence: number;
  qty: number;
  percentOff?: number | null;
}

export interface Totals {
  /** What it would all cost at full price. */
  fullPence: number;
  /** After per-book sale percentages, before the order discount. */
  afterSalePence: number;
  saleSavingPence: number;
  qualifies: boolean;
  /** How much more is needed to qualify. Zero once it does. */
  shortByPence: number;
  orderDiscountPence: number;
  subtotalPence: number;
  savedPence: number;
}

/**
 * The whole arithmetic, in one place, in the order it has to happen.
 *
 * Rounded per line and per discount, to the penny - so what the customer adds
 * up on the page is what the order is written for. Postage is not here: it is
 * still added by hand when the owner replies.
 */
export function totals(lines: BasketLine[], discount: OrderDiscount): Totals {
  let fullPence = 0;
  let afterSalePence = 0;

  for (const line of lines) {
    fullPence += line.pricePence * line.qty;
    afterSalePence += salePrice(line.pricePence, line.percentOff) * line.qty;
  }

  const saleSavingPence = fullPence - afterSalePence;

  // Tested after the sale, not before: a basket must never be told it
  // qualifies on a figure it will not be charged.
  const qualifies =
    discount.active && discount.percent > 0 && afterSalePence >= discount.thresholdPence;

  const orderDiscountPence = qualifies
    ? Math.round((afterSalePence * discount.percent) / 100)
    : 0;

  return {
    fullPence,
    afterSalePence,
    saleSavingPence,
    qualifies,
    shortByPence:
      discount.active && discount.percent > 0 && !qualifies
        ? Math.max(0, discount.thresholdPence - afterSalePence)
        : 0,
    orderDiscountPence,
    subtotalPence: afterSalePence - orderDiscountPence,
    savedPence: saleSavingPence + orderDiscountPence,
  };
}

// ---------------------------------------------------------------------------
// The portal
// ---------------------------------------------------------------------------

export interface SaleRow {
  id: number;
  name: string;
  blurb: string | null;
  status: 'draft' | 'live' | 'ended';
  created_at: number;
  started_at: number | null;
  ended_at: number | null;
  starts_at: number | null;
  ends_at: number | null;
  books: number;
  headline: number;
  smallest: number;
  /** What it has taken off orders placed while it ran. */
  givenPence: number;
  orders: number;
}

/**
 * Every sale, with what each one is worth.
 *
 * Read from the attribution written on each order line at placement -
 * `sale_id` and `full_price_pence` - and from nothing else.
 *
 * It used to subtract the charged price from the book's price *today* and pick
 * qualifying orders by comparing dates to the sale's window. Both were guesses
 * about the past made from the present: repricing a title rewrote what a
 * finished sale appeared to have given away, and any other discount inside the
 * window was credited to the sale. A finished campaign's figures must not move
 * because somebody edited a listing.
 */
export async function listSales(): Promise<SaleRow[]> {
  const { results } = await env.DB.prepare(
    `SELECT s.id, s.name, s.blurb, s.status, s.created_at, s.started_at, s.ended_at,
            s.starts_at, s.ends_at,
            COUNT(si.book_id) AS books,
            COALESCE(MAX(si.percent_off), 0) AS headline,
            COALESCE(MIN(si.percent_off), 0) AS smallest,
            COALESCE((
              SELECT SUM((oi.full_price_pence - oi.price_pence_snapshot) * oi.qty)
                FROM order_items oi
               WHERE oi.sale_id = s.id AND oi.full_price_pence IS NOT NULL
            ), 0) AS givenPence,
            COALESCE((
              SELECT COUNT(DISTINCT oi.order_id)
                FROM order_items oi
               WHERE oi.sale_id = s.id
            ), 0) AS orders
       FROM sales s
       LEFT JOIN sale_items si ON si.sale_id = s.id
      GROUP BY s.id
      ORDER BY CASE s.status WHEN 'live' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END,
               s.created_at DESC`,
  ).all<SaleRow>();
  return results;
}

/** One sale and the percentage against every book in it. */
export async function saleMembers(saleId: number): Promise<Map<number, number>> {
  const { results } = await env.DB.prepare(
    'SELECT book_id, percent_off FROM sale_items WHERE sale_id = ?',
  )
    .bind(saleId)
    .all<{ book_id: number; percent_off: number }>();
  return new Map(results.map((r) => [r.book_id, r.percent_off]));
}

export async function getSale(id: number): Promise<SaleRow | null> {
  const all = await listSales();
  return all.find((s) => s.id === id) ?? null;
}

export interface SaleResults {
  copies: number;
  pence: number;
  givenPence: number;
  orders: number;
  beforeCopies: number;
  beforePence: number;
  perBook: { title: string; off: number; sold: number; before: number; left: number }[];
  outOfStock: number;
}

// Count paid, non-cancelled purchases. Use the order's placement time to put
// it in a period, and its saved line price to value it.
const PAID_ORDER = `o.status NOT IN ('cancelled', 'expired')
  AND (o.paid_at IS NOT NULL OR o.status IN ('paid', 'dispatched', 'completed'))`;

export async function saleResults(saleId: number): Promise<SaleResults> {
  const db = env.DB;
  const [during, books] = await db.batch([
    db.prepare(
      `SELECT COALESCE(SUM(oi.qty), 0) AS copies,
              COALESCE(SUM(oi.price_pence_snapshot * oi.qty - oi.multibuy_pence), 0) AS pence,
              COALESCE(SUM((oi.full_price_pence - oi.price_pence_snapshot) * oi.qty), 0) AS givenPence,
              COUNT(DISTINCT oi.order_id) AS orders
         FROM order_items oi JOIN orders o ON o.id = oi.order_id
        WHERE oi.sale_id = ? AND ${PAID_ORDER}`,
    ).bind(saleId),
    db.prepare(
      `WITH period AS (
        SELECT started_at AS start, COALESCE(ended_at, unixepoch()) AS end
          FROM sales WHERE id = ?1
      ), baseline AS (
        SELECT oi.book_id, SUM(oi.qty) AS copies, SUM(oi.price_pence_snapshot * oi.qty - oi.multibuy_pence) AS pence
          FROM sale_items si JOIN order_items oi ON oi.book_id = si.book_id
          JOIN orders o ON o.id = oi.order_id CROSS JOIN period w
         WHERE si.sale_id = ?1 AND o.created_at >= w.start - (w.end - w.start)
           AND o.created_at < w.start AND ${PAID_ORDER}
         GROUP BY oi.book_id
      ), sold AS (
        SELECT oi.book_id, SUM(oi.qty) AS copies
          FROM order_items oi JOIN orders o ON o.id = oi.order_id
         WHERE oi.sale_id = ?1 AND ${PAID_ORDER}
         GROUP BY oi.book_id
      )
      SELECT b.title, si.percent_off AS off, COALESCE(sold.copies, 0) AS sold,
             COALESCE(baseline.copies, 0) AS before, COALESCE(baseline.pence, 0) AS beforePence,
             CASE WHEN b.status = 'live' AND b.deleted_at IS NULL
                  THEN MAX(0, b.stock - b.reserved) ELSE 0 END AS left
        FROM sale_items si JOIN books b ON b.id = si.book_id
        LEFT JOIN baseline ON baseline.book_id = b.id
        LEFT JOIN sold ON sold.book_id = b.id
       WHERE si.sale_id = ?1
       ORDER BY sold.copies DESC, b.title COLLATE NOCASE, b.id`,
    ).bind(saleId),
  ]);

  const totals = during.results[0] as Pick<SaleResults, 'copies' | 'pence' | 'givenPence' | 'orders'>;
  const perBook = books.results as (SaleResults['perBook'][number] & { beforePence: number })[];
  return {
    ...totals,
    beforeCopies: perBook.reduce((sum, b) => sum + b.before, 0),
    beforePence: perBook.reduce((sum, b) => sum + b.beforePence, 0),
    perBook,
    outOfStock: perBook.filter((b) => b.left === 0).length,
  };
}

const saleClock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/London',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function saleDateField(at: number | null): string {
  return at === null ? '' : saleClock.format(new Date(at * 1000)).replace(' ', 'T');
}

function dateFromField(value: FormDataEntryValue | null): number | null {
  if (value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return NaN;
  const utc = Date.parse(value + 'Z') / 1000;
  if (!Number.isFinite(utc)) return NaN;
  // Test both London offsets. This rejects nonexistent times when the clocks
  // go forward and chooses the earlier offset when a time occurs twice.
  return [utc - 3600, utc].find((at) => saleDateField(at) === value) ?? NaN;
}

export async function saveSaleDates(id: number, form: FormData): Promise<boolean> {
  const start = dateFromField(form.get('starts_at'));
  const end = dateFromField(form.get('ends_at'));
  if (Number.isNaN(start) || Number.isNaN(end) || (start !== null && end !== null && end <= start)) {
    return false;
  }
  const result = await env.DB.prepare(
    `UPDATE sales SET starts_at = CASE WHEN status = 'draft' THEN ?2 ELSE starts_at END,
                      ends_at = ?3
      WHERE id = ?1 AND status IN ('draft', 'live')
        AND (status = 'draft' OR ?3 IS NULL OR ?3 > started_at)`,
  ).bind(id, start, end).run();
  return Boolean(result.meta.changes);
}
