/**
 * What may be sold right now, and for how much.
 *
 * One read, in one place, because two things depend on it and they must not
 * drift apart: placing an order, and adding a book to an order that has
 * already been placed. Both have to ask the same question - is this title
 * sellable, how many are free, and what does it cost today - and a second copy
 * of this query is how the portal would come to accept a book the shop cannot
 * build while checkout refuses it, or charge a sale price the catalogue has
 * stopped showing.
 *
 * It lived inside `createCheckout` until adding needed it too. Nothing about
 * the query changed in the move.
 */

import { env } from 'cloudflare:workers';

/**
 * Copies free now, for a row aliased `b` - pooled when it is part of a set.
 *
 * Shared with the channel sync, which has to show the same figure as the
 * catalogue: a set listing's own `stock - reserved` is not the truth once a
 * sibling listing holds some of the same volumes.
 */
export const AVAILABLE_SQL = `CASE WHEN b.set_id IS NULL THEN (b.stock - b.reserved)
                 ELSE MAX(0, COALESCE((
                   SELECT MIN(v.have - COALESCE((
                            SELECT SUM(o.reserved) FROM books o
                             WHERE o.set_id = b.set_id
                               AND o.deleted_at IS NULL
                               AND v.volume BETWEEN o.set_from AND o.set_to
                          ), 0))
                     FROM book_set_stock v
                    WHERE v.set_id = b.set_id
                      AND v.volume BETWEEN b.set_from AND b.set_to
                 ), 0))
            END`;

export interface Sellable {
  id: number;
  title: string;
  price_pence: number;
  /** Set when the book is on a shipment rather than on the shelf. */
  shipment_id: number | null;
  /** Copies that can be had now. Pooled, for a listing that is part of a set. */
  available: number;
  /** Copies of a delivery that are still free to claim. */
  reservable: number;
  /** Percent off while a sale is running, never zero. */
  sale_percent: number | null;
  sale_id: number | null;
  /** Multi-buy offers as stored JSON, or null. */
  multibuy: string | null;
  /** The listing this is a choice of, when it is one. */
  choice_of: number | null;
  /**
   * For a choice: the parent's offers and the parent's price.
   *
   * Offers live on the listing, not on each colour, and count every choice
   * priced at the listing's own price together - five green and five blue are
   * ten copies. A choice priced differently is outside them. Null otherwise.
   */
  listing_multibuy: string | null;
  listing_price_pence: number | null;
}

/**
 * The sellable titles among the ids given, keyed by id.
 *
 * A missing id is the answer to "may this be sold?" - deleted, not live, or on
 * a shipment that has closed to reservations (unless the portal named that
 * shipment in `arrivedShipmentId`). Callers treat absence as a
 * refusal rather than checking a flag, so there is no way to read the row and
 * forget the gate that produced it.
 */
export async function sellable(
  ids: number[],
  /**
   * The portal only: also admit the copies that came in on this shipment,
   * once it has arrived. An order placed against a delivery that has since
   * landed is an order for books on the shelf, and the owner adding to it is
   * adding what is physically in the warehouse - the shipment's own copies as
   * much as the listed ones. Checkout never passes this, so customers still
   * cannot buy an arrived shipment's spares (the owner does not list them).
   */
  arrivedShipmentId: number | null = null,
): Promise<Map<number, Sellable>> {
  if (!ids.length) return new Map();
  const placeholders = ids.map(() => '?').join(',');

  const { results } = await env.DB.prepare(
    /*
     * The price a customer is charged is decided here, once, server-side - so
     * the sale has to be applied here too. Anywhere else and a sale ending
     * mid-order would reprice an order already placed, and the customer would
     * be charged something other than what they were shown.
     */
    /*
     * `available` has to be the pooled figure for a split set.
     *
     * A set is one pool of volumes sold under several listings, so any single
     * listing's `stock - reserved` is not the truth: holding one copy of
     * volumes 1-2 leaves the complete-set row untouched while the pool is a
     * set short. The catalogue and basket have always shown the pooled number,
     * and this read used the raw one - so checkout would accept an order the
     * shop could not build. `books_set_not_oversold` is the backstop; this is
     * what turns it into a sentence naming the title rather than a rolled-back
     * batch.
     */
    /*
     * A choice is in a sale when its listing is: the owner puts "the Mushaf"
     * in the sale, not each colour of it, and the colours are not things they
     * can pick on the sales page anyway.
     *
     * The listing itself is never sold - it is the page, and the colour is the
     * thing in the box - so `choice_name IS NULL` keeps it out, and a basket
     * that somehow carries its id is refused like any other unsellable title.
     */
    `SELECT b.id, b.title, b.price_pence, b.shipment_id, b.multibuy,
            ${AVAILABLE_SQL} AS available,
            MAX(0, b.incoming - b.reserved_incoming) AS reservable,
            si.percent_off AS sale_percent,
            si.sale_id AS sale_id,
            b.choice_of,
            p.multibuy AS listing_multibuy,
            p.price_pence AS listing_price_pence
       FROM books b
       LEFT JOIN books p ON p.id = b.choice_of
       LEFT JOIN sale_items si ON si.book_id = COALESCE(b.choice_of, b.id)
            AND si.sale_id = (SELECT id FROM sales WHERE status = 'live')
      WHERE b.id IN (${placeholders}) AND b.deleted_at IS NULL AND b.choice_name IS NULL
        /* A colour of a listing that has been taken down goes down with it. */
        AND (b.choice_of IS NULL OR (p.status = 'live' AND p.deleted_at IS NULL)) AND (
              (b.status = 'live' AND b.shipment_id IS NULL)
              /*
               * Or it is on a shipment that is open for reservations.
               *
               * A basket may hold both, and an order carrying either is
               * handled by the same machinery: a line the shelf cannot cover
               * becomes a claim, and an order with any claim in it gets no
               * 48-hour clock, so the half that is here is not released out
               * from under the half still coming.
               *
               * What checkout must never be admitted is a shipment book
               * whose shipment has arrived or been put away, and it is not -
               * which is also what shuts new reservations off at arrival,
               * with no second flag to keep in step. The branch after this
               * admits exactly those books, and only for the one shipment the
               * portal names when adding to an order on it; checkout never
               * passes arrivedShipmentId.
               */
              OR EXISTS (SELECT 1 FROM shipments s
                          WHERE s.id = b.shipment_id AND s.status = 'open')
              OR (b.shipment_id = ?
                  AND EXISTS (SELECT 1 FROM shipments s
                               WHERE s.id = b.shipment_id AND s.status IN ('arrived','closed')))
            )`,
  )
    .bind(...ids, arrivedShipmentId)
    .all<Sellable>();

  return new Map(results.map((row) => [row.id, row]));
}
