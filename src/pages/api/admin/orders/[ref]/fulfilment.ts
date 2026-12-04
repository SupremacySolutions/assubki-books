import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { forgetDashboard } from '../../../../../lib/dashboard';
import { readForm } from '../../../../../lib/request-body';

export const prerender = false;

/**
 * Collecting instead of posted, or the other way round.
 *
 * Most orders paid in cash are collected from the warehouse, but a customer
 * who ticks "Post them to me" and then "Cash in person" leaves an order the
 * portal treats as a parcel: "Get their parcel ready", a tracking number and
 * "Sent, cash still due" - on 4 December 2026 several were sitting like that.
 * Before this the only way to put one right was to cancel it and have the
 * customer order again.
 *
 * To collection: while it is still to confirm, or - for a cash order, where
 * no money has changed hands - awaiting payment or set aside but not sent.
 * Postage comes off (and off the total, once there is one) and the tracking
 * details go, since a collection has none. A transfer order already sent its
 * total is not switched here: the customer may have paid the postage, and
 * that wants a conversation and an amendment, not a silent change.
 *
 * To delivery: only while still to confirm, and only with an address on the
 * order. Postage is set when the order is confirmed, so after that a switch
 * would leave a total that never included it.
 *
 * Nothing is sent: the owner has usually just agreed it with the customer.
 * Their order page changes at once.
 */
export const POST: APIRoute = async ({ params, request, url }) => {
  const origin = request.headers.get('origin');
  if (origin && origin !== url.origin) return new Response(null, { status: 403 });
  const ref = String(params.ref ?? '').toUpperCase();
  const form = await readForm(request);
  if (!form) return new Response('Bad request', { status: 400 });
  const to = String(form.get('to') ?? '');
  if (to !== 'collection' && to !== 'delivery') return new Response('Bad request', { status: 400 });

  const back = (query: string) =>
    new Response(null, {
      status: 302,
      headers: { Location: `/admin/orders/${encodeURIComponent(ref)}${query}` },
    });

  const changed =
    to === 'collection'
      ? await env.DB.prepare(
          `UPDATE orders
              SET fulfilment = 'collection',
                  total_pence = CASE WHEN total_pence IS NULL THEN NULL
                                     ELSE total_pence - COALESCE(postage_pence, 0) END,
                  postage_pence = CASE WHEN postage_pence IS NULL THEN NULL ELSE 0 END,
                  postage_provider = NULL, postage_service = NULL, tracking_number = NULL,
                  updated_at = unixepoch()
            WHERE ref = ? AND fulfilment = 'delivery'
              AND (status = 'requested'
                   OR (cash_payment = 1 AND status IN ('awaiting_payment', 'paid') AND dispatched_at IS NULL))`,
        )
          .bind(ref)
          .run()
      : await env.DB.prepare(
          `UPDATE orders
              SET fulfilment = 'delivery', updated_at = unixepoch()
            WHERE ref = ? AND fulfilment = 'collection' AND status = 'requested'
              AND TRIM(COALESCE(address, '')) <> ''`,
        )
          .bind(ref)
          .run();

  if ((changed.meta.changes ?? 0) !== 1) {
    const order = await env.DB.prepare(`SELECT fulfilment, status FROM orders WHERE ref = ?`)
      .bind(ref)
      .first<{ fulfilment: string; status: string }>();
    if (!order) return new Response('No such order', { status: 404 });
    // Pressed twice, or from a stale tab: already done, so say so.
    if (order.fulfilment === to) return back(`?saved=${to === 'collection' ? 'collecting' : 'posting'}`);
    return back(`?e=${to === 'collection' ? 'nocollect' : 'nopost'}#change-order`);
  }
  forgetDashboard();
  return back(`?saved=${to === 'collection' ? 'collecting' : 'posting'}`);
};
