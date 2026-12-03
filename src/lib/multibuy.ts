/**
 * Multi-buy prices: what a book costs when somebody takes more than one.
 *
 * The owner sets any number of offers per book, of two kinds:
 *
 * - a **bundle** - exactly N copies for a total ("20 for £45");
 * - a **from** rate - N or more copies at a price each ("10+ at £2.50 each").
 *
 * Pure on purpose: the book page, the basket and checkout run this in the
 * browser and the server runs it when the order is written, and the two must
 * not be able to come to different figures. Nothing here may import
 * `cloudflare:workers`.
 *
 * Two rules, agreed with the owner:
 *
 * - **It never stacks with a sale.** The offers are prices the owner typed, not
 *   percentages, so the customer pays whichever is cheaper - the sale price or
 *   the multi-buy one - and never a multi-buy price cut again by the sale.
 * - **The cheapest combination wins.** Bundles repeat, and whatever is left is
 *   priced at the best rate the line's *total* quantity qualifies for. 25 copies
 *   with "20 for £45" and "10+ at £2.50" is £45 plus five at £2.50.
 */

export type OfferKind = 'bundle' | 'from';

export interface Offer {
  kind: OfferKind;
  /** Copies in the bundle, or the fewest that earn the rate. At least 2. */
  qty: number;
  /** For a bundle, the total. For a from rate, the price of each copy. */
  pence: number;
}

/** Enough for any real shelf, and a bound on the arithmetic below. */
export const MAX_OFFER_QTY = 999;
export const MAX_OFFERS = 20;

/**
 * The stored column, read forgivingly.
 *
 * Anything malformed is dropped rather than thrown: a bad row must cost the
 * customer a discount, never the page.
 */
export function parseOffers(raw: string | null | undefined | Offer[]): Offer[] {
  if (!raw) return [];
  let data: unknown = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(data)) return [];
  return data
    .filter(
      (o): o is Offer =>
        !!o &&
        (o.kind === 'bundle' || o.kind === 'from') &&
        Number.isInteger(o.qty) &&
        o.qty >= 2 &&
        o.qty <= MAX_OFFER_QTY &&
        Number.isInteger(o.pence) &&
        o.pence > 0,
    )
    .map((o) => ({ kind: o.kind, qty: o.qty, pence: o.pence }));
}

/** Smallest first, bundles before rates at the same size - the order they are shown in. */
export function sortOffers(offers: Offer[]): Offer[] {
  return [...offers].sort((a, b) => a.qty - b.qty || (a.kind === b.kind ? 0 : a.kind === 'bundle' ? -1 : 1));
}

/**
 * Why a set of offers cannot be saved, or null when it can.
 *
 * An offer that is not cheaper than the ordinary price is refused rather than
 * ignored: the card would say "multi-buy discounts available" about a discount
 * that never applies.
 */
export function validateOffers(offers: Offer[], basePence: number): string | null {
  if (offers.length > MAX_OFFERS) return `Up to ${MAX_OFFERS} multi-buy offers per book.`;
  const seen = new Set<string>();
  for (const o of offers) {
    if (!Number.isInteger(o.qty) || o.qty < 2 || o.qty > MAX_OFFER_QTY) {
      return `A multi-buy offer needs a number of copies from 2 to ${MAX_OFFER_QTY}.`;
    }
    if (!Number.isInteger(o.pence) || o.pence <= 0) {
      return 'Every multi-buy offer needs a price above £0.00.';
    }
    const key = `${o.kind}:${o.qty}`;
    if (seen.has(key)) {
      return o.kind === 'bundle'
        ? `There are two offers for exactly ${o.qty} copies - keep one.`
        : `There are two offers for ${o.qty} or more copies - keep one.`;
    }
    seen.add(key);
    if (o.kind === 'bundle' && o.pence >= o.qty * basePence) {
      return `${o.qty} copies for ${gbp(o.pence)} is not less than ${o.qty} at the normal price (${gbp(o.qty * basePence)}).`;
    }
    if (o.kind === 'from' && o.pence >= basePence) {
      return `${gbp(o.pence)} each for ${o.qty} or more is not less than the normal price (${gbp(basePence)}).`;
    }
  }
  return null;
}

/**
 * What `qty` copies cost.
 *
 * `unitPence` is the single-copy price the customer would otherwise pay, with
 * any sale already taken off. The result is never more than `unitPence * qty`.
 */
export function lineCost(qty: number, unitPence: number, offers: Offer[]): number {
  const n = Math.max(0, Math.floor(qty));
  if (n === 0) return 0;
  if (!offers.length) return unitPence * n;

  // The best rate the whole line qualifies for.
  let rate = unitPence;
  for (const o of offers) if (o.kind === 'from' && o.qty <= n && o.pence < rate) rate = o.pence;

  const bundles = offers.filter((o) => o.kind === 'bundle' && o.qty <= n);
  if (!bundles.length) return rate * n;

  // Cheapest way to make up each count from bundles, with singles at `rate`.
  const best = new Array<number>(n + 1);
  best[0] = 0;
  for (let r = 1; r <= n; r++) {
    let cost = best[r - 1] + rate;
    for (const b of bundles) {
      if (b.qty <= r) cost = Math.min(cost, best[r - b.qty] + b.pence);
    }
    best[r] = cost;
  }
  return best[n];
}

/** What multi-buy takes off `qty` copies. Zero when no offer beats the unit price. */
export function multibuySaving(qty: number, unitPence: number, offers: Offer[]): number {
  return Math.max(0, unitPence * qty - lineCost(qty, unitPence, offers));
}

/**
 * One line of a basket or an order, for pricing offers across choices.
 *
 * `group` is the listing a choice belongs to, when the choice is priced at the
 * listing's own price - the case where its copies count towards the listing's
 * offers together with every other colour. Null for an ordinary book, and for
 * a choice priced differently, which is priced on its own.
 */
export interface GroupLine<K> {
  key: K;
  qty: number;
  unitPence: number;
  offers: Offer[];
  group: number | null;
}

/**
 * Which offers a listing's line is priced against, and with whom.
 *
 * An ordinary book has its own offers. A choice has none of its own: it takes
 * its listing's, and counts with the other choices, when it is priced at the
 * listing's price. A choice priced differently - the leather binding at £15
 * beside £13 cloth - is outside the listing's offers, because "10 for £120"
 * was a price for ten of the £13 thing.
 */
export function offersForLine(row: {
  multibuy: string | null;
  price_pence: number;
  choice_of?: number | null;
  listing_multibuy?: string | null;
  listing_price_pence?: number | null;
}): { offers: Offer[]; group: number | null } {
  if (row.choice_of == null) return { offers: parseOffers(row.multibuy), group: null };
  if (row.listing_price_pence != null && row.price_pence === row.listing_price_pence) {
    return { offers: parseOffers(row.listing_multibuy ?? null), group: row.choice_of };
  }
  return { offers: [], group: null };
}

/**
 * What multi-buy takes off each line, with choices of one listing counted
 * together.
 *
 * "10 for £120" on the Mushaf is ten Mushafs, whichever colours they are: five
 * green and five blue are priced as ten, and the saving shared between the two
 * lines in proportion to their copies, whole pence, with whatever rounding
 * leaves going to the last line - so the lines always add up to exactly what
 * the ten cost. Lines in a group share one unit price by construction (same
 * listing price, same sale), and are only grouped when they do.
 *
 * Pure, like everything here: the basket, the book page and checkout all call
 * it and must agree to the penny.
 */
export function groupSavings<K>(lines: GroupLine<K>[]): Map<K, number> {
  const out = new Map<K, number>();
  const groups = new Map<string, GroupLine<K>[]>();
  for (const line of lines) {
    if (line.group === null) {
      out.set(line.key, multibuySaving(line.qty, line.unitPence, line.offers));
      continue;
    }
    const id = `${line.group}:${line.unitPence}`;
    const list = groups.get(id) ?? [];
    list.push(line);
    groups.set(id, list);
  }
  for (const list of groups.values()) {
    const total = list.reduce((n, l) => n + Math.max(0, Math.floor(l.qty)), 0);
    const saving = multibuySaving(total, list[0].unitPence, list[0].offers);
    let left = saving;
    list.forEach((line, i) => {
      const share =
        i === list.length - 1 || total === 0
          ? left
          : Math.floor((saving * Math.max(0, Math.floor(line.qty))) / total);
      out.set(line.key, share);
      left -= share;
    });
  }
  return out;
}

/**
 * The saving on copies *added* to a line that already holds `existing`.
 *
 * The existing copies keep whatever they were quoted; the new ones get exactly
 * the difference their arrival makes at today's offers. Adding three to an
 * order of eight crosses a "10 or more" line, and those three are what pay for
 * crossing it.
 */
export function marginalSaving(
  existing: number,
  added: number,
  unitPence: number,
  offers: Offer[],
): number {
  if (added <= 0) return 0;
  const extra = lineCost(existing + added, unitPence, offers) - lineCost(existing, unitPence, offers);
  return Math.max(0, unitPence * added - extra);
}

/**
 * What multi-buy takes off each line being added to an existing order.
 *
 * Copies already on the order keep their quote; the new ones earn whatever
 * the offer gives at the larger count. Counted per `group` - the caller's key
 * for "the same listing at the same price", so the colours of one Mushaf count
 * together exactly as they do at checkout (`groupSavings`), and a plain book
 * is a group of its own. Additions in the same submission count in order, so
 * the copy that completes a bundle carries its saving.
 *
 * Adding ten to an order of ten, across four colours of a "20 for £130"
 * Mushaf at £7, takes £10 off - it used to take nothing, because each colour
 * was counted alone and none of them reached twenty.
 */
export function additionSavings(
  held: { group: string; qty: number }[],
  adding: { group: string; qty: number; unitPence: number; offers: Offer[] }[],
): number[] {
  const running = new Map<string, number>();
  for (const h of held) running.set(h.group, (running.get(h.group) ?? 0) + Math.max(0, Math.floor(h.qty)));
  return adding.map((a) => {
    const have = running.get(a.group) ?? 0;
    const n = Math.max(0, Math.floor(a.qty));
    running.set(a.group, have + n);
    return marginalSaving(have, n, a.unitPence, a.offers);
  });
}

/**
 * One saving shared across lines that are priced together.
 *
 * When an addition completes a bundle, the saving belongs to the whole pile of
 * copies, not to the one line that happened to tip it over: twenty Mushafs
 * across four colours at £7 for "20 for £130" is £2.50 off each copy, so a
 * single added copy never reads as minus £3. Shared in proportion to copies,
 * whole pence, the rounding going to the last line - the way `groupSavings`
 * shares it at checkout - and never more than a line costs.
 */
export function spreadSavings<K>(lines: { key: K; qty: number; unitPence: number; saving: number }[]): Map<K, number> {
  const out = new Map<K, number>();
  const total = lines.reduce((n, l) => n + Math.max(0, l.saving), 0);
  const copies = lines.reduce((n, l) => n + Math.max(0, Math.floor(l.qty)), 0);
  let left = total;
  lines.forEach((line, i) => {
    const qty = Math.max(0, Math.floor(line.qty));
    const share = i === lines.length - 1 || copies === 0 ? left : Math.floor((total * qty) / copies);
    const capped = Math.max(0, Math.min(share, line.unitPence * qty));
    out.set(line.key, capped);
    left -= capped;
  });
  return out;
}

/** A line's total, as charged. */
export function lineTotal(line: { pricePence: number; qty: number; multibuyPence?: number | null }): number {
  return line.pricePence * line.qty - (line.multibuyPence ?? 0);
}

function gbp(pence: number): string {
  return `£${(pence / 100).toFixed(2)}`;
}

/** How an offer is named to a customer: "20 copies" / "10+ copies". */
export function offerHeading(offer: Offer): string {
  return offer.kind === 'bundle' ? `${offer.qty} copies` : `${offer.qty}+ copies`;
}

/** What it costs, as the customer reads it: "£45.00" / "£2.50 each". */
export function offerPrice(offer: Offer): string {
  return offer.kind === 'bundle' ? gbp(offer.pence) : `${gbp(offer.pence)} each`;
}

/** What it would cost without the offer, to be struck through. */
export function offerWas(offer: Offer, unitPence: number): string {
  return offer.kind === 'bundle' ? gbp(unitPence * offer.qty) : `${gbp(unitPence)} each`;
}
