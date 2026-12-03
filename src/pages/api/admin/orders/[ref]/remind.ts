import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { price } from '../../../../../lib/format';
import { sendPaymentReminder } from '../../../../../lib/payment-reminder';
import type { AdminOrderRow } from '../../../../../lib/admin-db';

export const prerender = false;

const DAY = 24 * 60 * 60;

type ReminderOrder = Pick<AdminOrderRow,
  'ref' | 'access_token' | 'email' | 'telegram_chat_id' |
  'fulfilment' | 'cash_payment' | 'total_pence' | 'payment_message'
>;

export const POST: APIRoute = async ({ params, request, url }) => {
  const origin = request.headers.get('origin');
  if (origin && origin !== url.origin) return new Response(null, { status: 403 });

  const ref = params.ref;
  const stamp = Math.floor(Date.now() / 1000);
  const previous = await env.DB.prepare('SELECT reminded_at FROM orders WHERE ref = ?')
    .bind(ref).first<{ reminded_at: number | null }>();

  const order = await env.DB.prepare(
    `UPDATE orders SET reminded_at = ?
      WHERE ref = ? AND status = 'awaiting_payment'
        AND reminded_at IS ? AND (reminded_at IS NULL OR reminded_at <= ?)
      RETURNING ref, access_token, email, telegram_chat_id, fulfilment, cash_payment,
                total_pence, payment_message`,
  ).bind(stamp, ref, previous?.reminded_at ?? null, stamp - DAY).first<ReminderOrder>();

  if (!order) {
    const current = await env.DB.prepare('SELECT status FROM orders WHERE ref = ?')
      .bind(ref).first<{ status: string }>();
    return Response.json({ sent: false, reason: current?.status === 'awaiting_payment' ? 'too_soon' : 'not_awaiting' });
  }

  const link = new URL('/order', url.origin);
  link.search = new URLSearchParams({ ref: order.ref, t: order.access_token }).toString();
  const sent = await sendPaymentReminder({
    ref: order.ref,
    total: order.total_pence === null ? null : price(order.total_pence),
    instructions: order.payment_message,
    fulfilment: order.fulfilment,
    cashPayment: Boolean(order.cash_payment),
    email: order.email,
    telegramChatId: order.telegram_chat_id,
    link: link.href,
  }).catch((err) => {
    console.error('[admin] payment reminder failed', order.ref, err);
    return false;
  });

  if (sent) return Response.json({ sent: true });

  await env.DB.prepare('UPDATE orders SET reminded_at = ? WHERE ref = ? AND reminded_at = ?')
    .bind(previous?.reminded_at ?? null, order.ref, stamp).run();
  return Response.json({ sent: false, error: 'The reminder could not be sent. Try again.' }, { status: 502 });
};
