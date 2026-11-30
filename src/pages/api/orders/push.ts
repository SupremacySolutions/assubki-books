import type { APIRoute } from 'astro';
import { getOrder } from '../../../lib/orders';
import { threadOpen } from '../../../lib/messages';
import { pushPublicKey, removeSubscription, saveSubscription } from '../../../lib/push';
import { allowedEndpoint, validSubscription } from '../../../lib/webpush';

export const prerender = false;

/**
 * Turns notifications on or off for one order in one browser.
 *
 * The same authority as the message box: the order's own token, which only
 * the customer's link carries. JSON only - this is never a form post, and a
 * cross-site page cannot send a JSON body without a preflight this route does
 * not answer.
 *
 *   { ref, t, action: 'on',  subscription: PushSubscription.toJSON() }
 *   { ref, t, action: 'off', endpoint }
 */
export const POST: APIRoute = async ({ request }) => {
  const json = (body: unknown, status = 200) =>
    Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

  // Read before any refusal: answering while a body is still unread leaves it
  // on a kept-alive connection, and the next request on it then fails.
  const raw = await request.text();
  if (!(request.headers.get('Content-Type') ?? '').includes('application/json')) {
    return json({ ok: false }, 415);
  }
  if (raw.length > 4096) return json({ ok: false }, 413);
  let input: Record<string, unknown>;
  try {
    input = JSON.parse(raw);
  } catch {
    return json({ ok: false }, 400);
  }
  if (!input || typeof input !== 'object') return json({ ok: false }, 400);

  const order = await getOrder(String(input.ref ?? '').trim(), String(input.t ?? ''));
  if (!order) return json({ ok: false }, 404);

  if (input.action === 'off') {
    const endpoint = String(input.endpoint ?? '');
    if (!allowedEndpoint(endpoint)) return json({ ok: false }, 400);
    await removeSubscription(order.id, endpoint);
    return json({ ok: true, on: false });
  }

  if (input.action !== 'on') return json({ ok: false }, 400);
  if (!pushPublicKey()) return json({ ok: false, error: 'Notifications are not available yet.' }, 503);
  // Nothing more will happen to a finished order, so there is nothing to say.
  if (!threadOpen(order.status)) return json({ ok: false, error: 'This order is finished.' }, 409);

  const s = (input.subscription ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  const sub = { endpoint: s.endpoint, p256dh: s.keys?.p256dh, auth: s.keys?.auth };
  if (!validSubscription(sub)) return json({ ok: false }, 400);

  const result = await saveSubscription(order.id, sub);
  if (result === 'full') {
    return json({ ok: false, error: 'This order already sends notifications to several browsers.' }, 429);
  }
  return json({ ok: true, on: true });
};
