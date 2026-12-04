import type { APIContext, APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { readForm } from '../../../../../lib/request-body';
import { dropNotComing, settleShipment } from '../../../../../lib/shipments';
import { forgetDashboard } from '../../../../../lib/dashboard';
import { POST as amendOrder } from '../../orders/[ref]/amend';
import { POST as changeStatus } from '../../orders/[ref]/status';

export const prerender = false;

/**
 * A title on a shipment that is not coming.
 *
 * The Pakistan shipment of December 2026 came in without two titles, with
 * seventeen orders waiting on them and no prospect of them coming soon. The
 * owner's only route was to open each order, take the book off it or cancel
 * it, write to the customer, and then find the row on the shipment and remove
 * it - seventeen times over, in the right order, or the row refused to go.
 *
 * This is that, as one action:
 *
 *   - an order with other books loses this title and carries on with the
 *     rest. That is an ordinary amendment, so the customer is sent the new
 *     list and total, and - if nothing else on it is still to come - told
 *     their books are here and given the week to reply (see amend.ts);
 *   - an order with nothing but this title is cancelled, with a note saying
 *     why, as the owner cancelling it by hand would;
 *   - then the title comes off the shipment, and a shipment with nothing left
 *     to come marks itself arrived.
 *
 * Each order goes through the portal's own amend and cancel routes rather
 * than a copy of them. Those carry the stock, the ledger, the totals and the
 * customer's messages, and a second implementation here is how the two would
 * one day disagree about what an amendment does. If any order refuses, the
 * title stays on the shipment and the owner is told which, so nothing is left
 * half-done without saying so.
 */
export const POST: APIRoute = async (context) => {
  const { params, request } = context;
  const shipmentId = Number(params.id);
  if (!Number.isSafeInteger(shipmentId)) return new Response('Bad request', { status: 400 });
  const form = await readForm(request);
  if (!form) return new Response('Bad request', { status: 400 });
  const bookId = Number(form.get('book'));

  const back = (query: Record<string, string | number>) => {
    const next = new URLSearchParams(
      Object.entries(query).map(([k, v]) => [k, String(v)] as [string, string]),
    );
    return new Response(null, {
      status: 302,
      headers: { Location: `/admin/shipments/${shipmentId}?${next}` },
    });
  };
  if (!Number.isSafeInteger(bookId) || bookId <= 0) return back({ e: 'Choose a title' });

  const book = await env.DB.prepare(
    `SELECT b.id, b.title, b.incoming, s.title AS shipment_title, s.status, s.delivery_version
       FROM books b JOIN shipments s ON s.id = b.shipment_id
      WHERE b.id = ?1 AND b.shipment_id = ?2`,
  )
    .bind(bookId, shipmentId)
    .first<{
      id: number; title: string; incoming: number; shipment_title: string; status: string;
      delivery_version: number;
    }>();
  if (!book) return back({ e: 'That title is no longer on this shipment' });
  if (book.status !== 'open')
    return back({ e: 'Only a shipment that is still open can have titles marked as not coming' });
  /* "Did not come with" is only true once a box has come. Before that the
     title can simply be removed, and nothing could settle the shipment after. */
  if (book.delivery_version <= 0)
    return back({ e: 'Record a delivery first - until a box has come, remove the title instead' });
  if (book.incoming <= 0) return back({ e: 'Nothing more of that title is expected' });

  /* Every live order still waiting on a copy of this title, with its lines. */
  const { results: lines } = await env.DB.prepare(
    `SELECT o.ref, oi.id AS item_id, oi.book_id, oi.from_incoming
       FROM orders o JOIN order_items oi ON oi.order_id = o.id
      WHERE o.status IN ('requested','awaiting_payment')
        AND o.id IN (SELECT x.order_id FROM order_items x
                      WHERE x.book_id = ?1 AND x.from_incoming = 1)
      ORDER BY o.id, oi.id`,
  )
    .bind(bookId)
    .all<{ ref: string; item_id: number; book_id: number | null; from_incoming: number }>();

  const byOrder = new Map<string, typeof lines>();
  for (const line of lines) byOrder.set(line.ref, [...(byOrder.get(line.ref) ?? []), line]);

  const name = book.title.trim() || 'This title';
  const short = name.length > 80 ? `${name.slice(0, 77)}...` : name;
  /*
   * The reason, in the shop's words. The email around it already says the
   * title came off and the rest is unchanged (or that the order was cancelled
   * and nothing was charged), so this only says why. It names the title
   * because the same note sits alone in the customer's message thread.
   */
  const amendNote =
    `Unfortunately "${short}" did not come with this shipment. Hopefully we will have it in again soon.`;
  const cancelNote =
    `Unfortunately "${short}" did not come with this shipment, and it was the only book on this order, ` +
    'so we have cancelled the order. Hopefully we will have it in again soon.';

  /*
   * Nothing more of it is expected beyond what orders already hold, so no new
   * reservation can land while the orders below are changed. Each change
   * releases a claim, which frees a copy again, so this is repeated after
   * every order and checked once more at the end.
   */
  const freeze = () =>
    env.DB.prepare(
      `UPDATE books SET incoming = reserved_incoming, updated_at = unixepoch()
        WHERE id = ?1 AND shipment_id = ?2 AND incoming > reserved_incoming`,
    )
      .bind(bookId, shipmentId)
      .run();
  await freeze();

  const origin = new URL(request.url).origin;
  const call = (handler: APIRoute, ref: string, path: string, body: URLSearchParams) =>
    handler({
      ...context,
      params: { ref },
      url: new URL(`${origin}${path}`),
      request: new Request(`${origin}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: origin },
        body,
      }),
    } as APIContext) as Promise<Response>;

  let amended = 0;
  let cancelled = 0;
  const failed: string[] = [];

  for (const [ref, orderLines] of byOrder) {
    const claims = orderLines.filter((l) => l.book_id === bookId && l.from_incoming === 1);
    const onlyThis = claims.length === orderLines.length;
    try {
      const res = onlyThis
        ? await call(changeStatus, ref, `/api/admin/orders/${ref}/status`,
            new URLSearchParams({ status: 'cancelled', cancel_note: cancelNote }))
        : await call(amendOrder, ref, `/api/admin/orders/${ref}/amend`,
            new URLSearchParams([
              ...claims.map((l) => [`qty_${l.item_id}`, '0'] as [string, string]),
              ['note', amendNote],
            ]));
      const location = res.headers.get('location') ?? '';
      // Both routes answer a refusal by redirecting with `?e=`.
      if (res.status !== 302 || /[?&]e=/.test(location)) failed.push(ref);
      else if (onlyThis) cancelled++;
      else amended++;
    } catch (err) {
      console.error('[admin] not-coming could not change order', ref, err);
      failed.push(ref);
    }
    await freeze();
  }

  if (failed.length) {
    forgetDashboard();
    return back({ failed: failed.join(', '), amended_n: amended, cancelled_n: cancelled });
  }

  /*
   * Nothing is waiting on it now. A row with no copies at all comes off the
   * list; one that came in part keeps the copies it has and stops expecting
   * the rest. Either way the shipment may now have nothing left to come.
   */
  await freeze();
  const left = await env.DB.prepare(
    'SELECT stock + reserved AS held, reserved_incoming AS claims FROM books WHERE id = ? AND shipment_id = ?',
  )
    .bind(bookId, shipmentId)
    .first<{ held: number; claims: number }>();
  /* A claim that is still here was not on any order read above - placed in
     the moment before the first freeze. Say so rather than report success. */
  if (left && left.claims > 0) {
    forgetDashboard();
    return back({
      e: 'A new reservation came in for this title while it was being taken off. Press "It is not coming" again to deal with it',
      amended_n: amended,
      cancelled_n: cancelled,
    });
  }
  if (left && left.held === 0) await dropNotComing(shipmentId, bookId);
  await settleShipment(shipmentId);
  forgetDashboard();

  return back({ not_coming: short.slice(0, 60), amended_n: amended, cancelled_n: cancelled });
};
