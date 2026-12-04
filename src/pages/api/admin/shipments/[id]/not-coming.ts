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
 * Several titles at once, too ("None of these are coming"), and then each
 * order is changed once for all of them. Pressed title by title, an order
 * missing two of them was amended twice: ASB-KXNY got two near-identical
 * emails six seconds apart on 4 December 2026.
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

  const back = (query: Record<string, string | number>) => {
    const next = new URLSearchParams(
      Object.entries(query).map(([k, v]) => [k, String(v)] as [string, string]),
    );
    return new Response(null, {
      status: 302,
      headers: { Location: `/admin/shipments/${shipmentId}?${next}` },
    });
  };

  /* One title (`book`), several (`book` repeated), or every one still expected (`all=1`). */
  const everyMissing = form.get('all') === '1';
  const asked = [
    ...new Set(
      form
        .getAll('book')
        .map((v) => Number(v))
        .filter((n) => Number.isSafeInteger(n) && n > 0),
    ),
  ];
  if (!everyMissing && asked.length === 0) return back({ e: 'Choose a title' });

  const shipment = await env.DB.prepare('SELECT status, delivery_version FROM shipments WHERE id = ?')
    .bind(shipmentId)
    .first<{ status: string; delivery_version: number }>();
  if (!shipment) return new Response('Not found', { status: 404 });
  if (shipment.status !== 'open')
    return back({ e: 'Only a shipment that is still open can have titles marked as not coming' });
  /* "Did not come with" is only true once a box has come. Before that the
     title can simply be removed, and nothing could settle the shipment after. */
  if (shipment.delivery_version <= 0)
    return back({ e: 'Record a delivery first - until a box has come, remove the title instead' });

  const { results: books } = await (everyMissing
    ? env.DB.prepare(
        `SELECT id, title FROM books WHERE shipment_id = ?1 AND incoming > 0
          ORDER BY shipment_sort, id`,
      ).bind(shipmentId)
    : env.DB.prepare(
        `SELECT id, title FROM books
          WHERE shipment_id = ?1 AND incoming > 0 AND id IN (SELECT value FROM json_each(?2))
          ORDER BY shipment_sort, id`,
      ).bind(shipmentId, JSON.stringify(asked))
  ).all<{ id: number; title: string }>();
  if (!books.length) return back({ e: 'Nothing more of that title is expected' });

  const ids = books.map((b) => b.id);
  const idList = JSON.stringify(ids);
  const titleOf = new Map(books.map((b) => {
    const name = b.title.trim() || 'This title';
    return [b.id, name.length > 80 ? `${name.slice(0, 77)}...` : name] as const;
  }));

  /*
   * Nothing more of them is expected beyond what orders already hold, so no
   * new reservation can land while the orders below are changed. Each change
   * releases a claim, which frees a copy again, so this is repeated after
   * every order and checked once more at the end.
   */
  const freeze = () =>
    env.DB.prepare(
      `UPDATE books SET incoming = reserved_incoming, updated_at = unixepoch()
        WHERE id IN (SELECT value FROM json_each(?1)) AND shipment_id = ?2
          AND incoming > reserved_incoming`,
    )
      .bind(idList, shipmentId)
      .run();
  await freeze();

  /* Every live order still waiting on a copy of any of them, with all its lines. */
  const { results: lines } = await env.DB.prepare(
    `SELECT o.ref, oi.id AS item_id, oi.book_id, oi.from_incoming
       FROM orders o JOIN order_items oi ON oi.order_id = o.id
      WHERE o.status IN ('requested','awaiting_payment')
        AND o.id IN (SELECT x.order_id FROM order_items x
                      WHERE x.book_id IN (SELECT value FROM json_each(?1)) AND x.from_incoming = 1)
      ORDER BY o.id, oi.id`,
  )
    .bind(idList)
    .all<{ ref: string; item_id: number; book_id: number | null; from_incoming: number }>();

  const byOrder = new Map<string, typeof lines>();
  for (const line of lines) byOrder.set(line.ref, [...(byOrder.get(line.ref) ?? []), line]);

  /*
   * The reason, in the shop's words. The email around it already says the
   * titles came off and the rest is unchanged (or that the order was
   * cancelled and nothing was charged), so this only says why. It names the
   * titles because the same note sits alone in the customer's message thread.
   */
  /* Three titles at most by name: the routes keep 600 characters of a note,
     and a note cut off mid-title reads worse than "and 4 other titles". */
  const named = (titles: string[]) => {
    const q = (t: string) => `"${t}"`;
    if (titles.length === 1) return q(titles[0]);
    if (titles.length <= 3) return `${titles.slice(0, -1).map(q).join(', ')} and ${q(titles.at(-1)!)}`;
    const rest = titles.length - 3;
    return `${titles.slice(0, 3).map(q).join(', ')} and ${rest} other ${rest === 1 ? 'title' : 'titles'}`;
  };
  const amendNote = (titles: string[]) =>
    `Unfortunately ${named(titles)} did not come with this shipment. ` +
    `Hopefully we will have ${titles.length === 1 ? 'it' : 'them'} in again soon.`;
  const cancelNote = (titles: string[]) =>
    `Unfortunately ${named(titles)} did not come with this shipment, and ` +
    `${titles.length === 1 ? 'it was the only book' : 'they were the only books'} on this order, ` +
    `so we have cancelled the order. Hopefully we will have ${titles.length === 1 ? 'it' : 'them'} in again soon.`;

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
    const claims = orderLines.filter(
      (l) => l.book_id !== null && titleOf.has(l.book_id) && l.from_incoming === 1,
    );
    const titles = [...new Set(claims.map((l) => titleOf.get(l.book_id!)!))];
    const onlyThese = claims.length === orderLines.length;
    try {
      const res = onlyThese
        ? await call(changeStatus, ref, `/api/admin/orders/${ref}/status`,
            new URLSearchParams({ status: 'cancelled', cancel_note: cancelNote(titles) }))
        : await call(amendOrder, ref, `/api/admin/orders/${ref}/amend`,
            new URLSearchParams([
              ...claims.map((l) => [`qty_${l.item_id}`, '0'] as [string, string]),
              ['note', amendNote(titles)],
            ]));
      const location = res.headers.get('location') ?? '';
      // Both routes answer a refusal by redirecting with `?e=`.
      if (res.status !== 302 || /[?&]e=/.test(location)) failed.push(ref);
      else if (onlyThese) cancelled++;
      else amended++;
    } catch (err) {
      console.error('[admin] not-coming could not change order', ref, err);
      failed.push(ref);
    }
    await freeze();
  }

  /*
   * Whatever is no longer waited on comes off, even when something below
   * stops the run: a title whose orders all went through has had its
   * `incoming` frozen to nothing, so a second press would never pick it up and
   * it would sit on the shipment as an "arrived" title with no copies. A row
   * that came in part keeps the copies it has and stops expecting the rest.
   */
  await freeze();
  const { results: left } = await env.DB.prepare(
    `SELECT id, stock + reserved AS held, reserved_incoming AS claims FROM books
      WHERE id IN (SELECT value FROM json_each(?1)) AND shipment_id = ?2`,
  )
    .bind(idList, shipmentId)
    .all<{ id: number; held: number; claims: number }>();
  for (const b of left) if (b.held === 0 && b.claims === 0) await dropNotComing(shipmentId, b.id);

  if (failed.length) {
    await settleShipment(shipmentId);
    forgetDashboard();
    return back({ failed: failed.join(', '), amended_n: amended, cancelled_n: cancelled });
  }

  /* A claim that is still here was not on any order read above - placed in
     the moment before the first freeze. Say so rather than report success. */
  if (left.some((b) => b.claims > 0)) {
    forgetDashboard();
    return back({
      e: 'A new reservation came in while this was being done. Press "It is not coming" again to deal with it',
      amended_n: amended,
      cancelled_n: cancelled,
    });
  }
  await settleShipment(shipmentId);
  forgetDashboard();

  return back({
    ...(books.length === 1
      ? { not_coming: titleOf.get(books[0].id)!.slice(0, 60) }
      : { not_coming_n: books.length }),
    amended_n: amended,
    cancelled_n: cancelled,
  });
};
