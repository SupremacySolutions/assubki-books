import type { APIRoute } from 'astro';
import { validSubscription } from '../../../lib/webpush';
import {
  saveOwnerSubscription, removeOwnerSubscription, removeOwnerDevice, saveOwnerPrefs,
  deliverToOwner, dismissPushPrompt,
} from '../../../lib/owner-push';
import { OWNER_KINDS, parsePrefs } from '../../../lib/owner-push-rules';

export const prerender = false;

/**
 * The owner's phone notifications: turn a device on or off, change which
 * kinds arrive, send a test, or put the dashboard's prompt away. Signed-in
 * only, which the middleware enforces for everything under /api/admin.
 */
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export const POST: APIRoute = async ({ request }) => {
  /*
   * The settings form posted without script: the switches and quiet hours as
   * plain fields. An unticked box is simply absent, which is "off".
   */
  if (!(request.headers.get('content-type') ?? '').includes('application/json')) {
    const form = await request.formData().catch(() => null);
    if (!form) return json({ ok: false, error: 'bad' }, 400);
    const kinds = Object.fromEntries(OWNER_KINDS.map((k) => [k, form.get(`kind_${k}`) !== null]));
    await saveOwnerPrefs(parsePrefs(JSON.stringify({
      kinds,
      quietFrom: String(form.get('quietFrom') ?? ''),
      quietTo: String(form.get('quietTo') ?? ''),
      muteTelegram: form.get('muteTelegram') !== null,
      summaryReviews: form.get('summaryReviews') !== null,
      summaryOutOfStock: form.get('summaryOutOfStock') !== null,
    })));
    return new Response(null, { status: 303, headers: { Location: '/admin/settings?s=notifications&saved=1' } });
  }

  let data: Record<string, unknown>;
  try {
    data = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ ok: false, error: 'bad' }, 400);
  }
  switch (data.action) {
    case 'on': {
      const s = (data.subscription ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
      const sub = { endpoint: s.endpoint, p256dh: s.keys?.p256dh, auth: s.keys?.auth };
      if (!validSubscription(sub)) return json({ ok: false, error: 'subscription' }, 400);
      await saveOwnerSubscription(sub, typeof data.label === 'string' ? data.label : 'This device');
      return json({ ok: true });
    }
    case 'off':
      if (typeof data.endpoint === 'string') await removeOwnerSubscription(data.endpoint);
      return json({ ok: true });
    case 'remove':
      if (Number.isInteger(data.id)) await removeOwnerDevice(data.id as number);
      return json({ ok: true });
    case 'prefs':
      await saveOwnerPrefs(parsePrefs(JSON.stringify(data.prefs ?? {})));
      return json({ ok: true });
    case 'test': {
      const sent = await deliverToOwner('summary', {
        title: 'Test from the shop portal',
        body: 'Notifications are working on this device.',
        url: '/admin',
      });
      return json({ ok: true, sent });
    }
    case 'dismiss':
      await dismissPushPrompt();
      return json({ ok: true });
    default:
      return json({ ok: false, error: 'action' }, 400);
  }
};
