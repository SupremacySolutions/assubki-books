import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { getOrderItems, type AdminOrderRow } from '../../../../lib/admin-db';
import { forgetDashboard } from '../../../../lib/dashboard';
import { notifyStatusChange } from '../../../../lib/notify';
import { POST_BATCH_LIMIT } from '../../../../lib/order-buckets';
import { syncChannelSoon } from '../../../../lib/publish';
import { readJson } from '../../../../lib/request-body';

export const prerender = false;

export const POST: APIRoute = async ({ request, url, locals }) => {
  const origin = request.headers.get('origin');
  if (origin && origin !== url.origin) return new Response(null, { status: 403 });

  const body = await readJson(request);
  if (body?.action !== 'posted' || !Array.isArray(body.refs) ||
      body.refs.length > POST_BATCH_LIMIT ||
      !body.refs.every((ref): ref is string => typeof ref === 'string' && ref.length > 0 && ref.length <= 80)) {
    return Response.json({ error: 'Choose orders to mark as posted.' }, { status: 400 });
  }

  const refs = [...new Set<string>(body.refs)];
  if (!refs.length) return Response.json({ done: [], skipped: [] });

  // The paid-to-dispatched move from the individual status form. Returning the
  // rows claimed by this write means a concurrent post can never send twice.
  const { results: posted } = await env.DB.prepare(
    `UPDATE orders AS o
        SET status = 'dispatched', updated_at = unixepoch(), dispatched_at = unixepoch()
      WHERE ref IN (${refs.map(() => '?').join(', ')})
        AND status = 'paid' AND fulfilment <> 'collection'
        AND NOT EXISTS (SELECT 1 FROM order_items WHERE order_id = o.id AND from_incoming = 1)
      RETURNING *`,
  ).bind(...refs).all<AdminOrderRow>();

  if (posted.length) {
    forgetDashboard();
    // Each status notice can use email, Telegram and push. Limit concurrent
    // orders while those helpers deliver on their respective channels.
    for (let i = 0; i < posted.length; i += 2) {
      await Promise.all(posted.slice(i, i + 2).map(async (order) => {
        const items = await getOrderItems(order.id).catch(() => []);
        await notifyStatusChange({
          ref: order.ref,
          token: order.access_token,
          name: order.customer_name,
          email: order.email,
          telegramChatId: order.telegram_chat_id,
          status: 'dispatched',
          fulfilment: order.fulfilment,
          origin: url.origin,
          tracking: order.tracking_number,
          provider: order.postage_provider,
          cashPayment: Boolean(order.cash_payment),
          items: items.map(({ title_snapshot, qty }) => ({ title: title_snapshot, qty })),
        }).catch((err) => console.error('[admin] status notification failed', order.ref, err));
      }));
    }
    await syncChannelSoon(locals, url.origin);
  }

  const moved = new Set(posted.map((order) => order.ref));
  return Response.json({ done: refs.filter((ref) => moved.has(ref)), skipped: refs.filter((ref) => !moved.has(ref)) });
};
