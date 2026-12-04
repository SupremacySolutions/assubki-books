import { env } from 'cloudflare:workers';

/**
 * The numbers beside the portal's sidebar links.
 *
 * One round trip for all four, cached for half a minute like `unreadTotal`:
 * the layout renders on every portal page, and a count that is thirty seconds
 * old is still the right count for deciding where to click.
 *
 * - orders: everything waiting on the owner - shop orders to confirm, to be
 *   paid or to post, plus reservations still to confirm.
 * - messages: unread customer messages.
 * - requests: books customers asked the shop to find.
 * - reviews: shop and book reviews waiting to be published.
 */
export interface PortalCounts {
  orders: number;
  messages: number;
  requests: number;
  reviews: number;
}

let cache: { at: number; value: PortalCounts } | null = null;

const ZERO: PortalCounts = { orders: 0, messages: 0, requests: 0, reviews: 0 };

export async function portalCounts(): Promise<PortalCounts> {
  const now = Date.now();
  if (cache && now - cache.at < 30_000) return cache.value;
  try {
    const row = await env.DB.prepare(
      `SELECT
         (SELECT COUNT(*) FROM orders
            /* Orders with their books in, as the default list shows them, and
               reservations still waiting on a delivery that need confirming. */
            WHERE (NOT EXISTS (SELECT 1 FROM order_items wi WHERE wi.order_id = orders.id AND wi.from_incoming = 1) AND status IN ('requested', 'awaiting_payment', 'paid'))
               OR (EXISTS (SELECT 1 FROM order_items wi WHERE wi.order_id = orders.id AND wi.from_incoming = 1) AND status = 'requested')) AS orders,
         (SELECT COALESCE(SUM(unread_for_owner), 0) FROM orders WHERE unread_for_owner > 0) AS messages,
         (SELECT COUNT(*) FROM book_requests) AS requests,
         (SELECT COUNT(*) FROM shop_reviews WHERE status = 'pending') +
         (SELECT COUNT(*) FROM reviews r WHERE r.status = 'pending'
            AND NOT EXISTS (SELECT 1 FROM shop_reviews s WHERE s.order_id = r.order_id)) AS reviews`,
    ).first<PortalCounts>();
    cache = {
      at: now,
      value: {
        orders: Number(row?.orders ?? 0),
        messages: Number(row?.messages ?? 0),
        requests: Number(row?.requests ?? 0),
        reviews: Number(row?.reviews ?? 0),
      },
    };
  } catch {
    // A badge is never worth a broken page.
    cache = { at: now, value: ZERO };
  }
  return cache.value;
}

export function forgetPortalCounts(): void {
  cache = null;
}
