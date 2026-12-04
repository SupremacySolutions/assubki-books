import type { APIRoute } from 'astro';
import { getOrderByRef } from '../../../../../lib/admin-db';
import { getOrder } from '../../../../../lib/orders';
import { notifyStatusChange } from '../../../../../lib/notify';
import { collectionAddress } from '../../../../../lib/settings';

export const prerender = false;

/** The statuses whose email says where the order is now. */
export const RESENDABLE = ['paid', 'dispatched', 'completed'];

/**
 * Email the customer where their order is up to, again.
 *
 * For after an address is put right. On 4 December 2026 a customer's
 * "Payment received" went to "hormail.com"; emails from before the shop
 * heard about bounces cannot be resent from the box, so this sends the
 * current one afresh - the same email the status change sent, by email only
 * (Telegram and push reached them already, if they have them).
 *
 * Awaiting payment has "Remind them" instead. Admin-only (src/middleware.ts).
 */
export const POST: APIRoute = async ({ params, request, url }) => {
  const origin = request.headers.get('origin');
  if (origin && origin !== url.origin) return new Response(null, { status: 403 });
  const ref = String(params.ref ?? '').toUpperCase();
  const order = await getOrderByRef(ref);
  if (!order) return new Response('No such order', { status: 404 });
  const back = (query: string) =>
    new Response(null, { status: 302, headers: { Location: `/admin/orders/${encodeURIComponent(ref)}${query}` } });
  if (!RESENDABLE.includes(order.status) || !order.email?.trim()) return back('?e=state');

  const view = await getOrder(order.ref, order.access_token).catch(() => null);
  try {
    await notifyStatusChange({
      items: view?.items.map((i) => ({ title: i.title_snapshot, qty: i.qty })),
      totalPence: view?.total_pence ?? null,
      ref: order.ref,
      token: order.access_token,
      name: order.customer_name,
      email: order.email,
      telegramChatId: order.telegram_chat_id,
      status: order.status,
      fulfilment: order.fulfilment,
      origin: url.origin,
      tracking: order.tracking_number,
      provider: order.postage_provider,
      collectionAddress:
        order.status === 'paid' && order.fulfilment === 'collection' ? await collectionAddress() : '',
      cashPayment: Boolean(order.cash_payment),
      emailOnly: true,
    });
  } catch (err) {
    console.error('[admin] resend update failed', ref, err);
    return back('?e=resendfailed#customer-email');
  }
  return back('?saved=resent');
};
