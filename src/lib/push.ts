/**
 * Phone and browser notifications for an order.
 *
 * A third way to hear about an order, beside email and Telegram, for people
 * who use neither the way the shop hoped: the order page offers it once, the
 * browser asks permission, and from then on a status change or a message from
 * the shop arrives on the lock screen.
 *
 * Always in addition to the other channels, never instead of them. A push
 * service accepting a message says nothing about whether a phone showed it,
 * so nothing here counts as "delivered" for the email and Telegram logic.
 *
 * Every failure is swallowed: an order that has moved on must not fail to say
 * so because a push service was slow.
 */

import { env } from 'cloudflare:workers';
import { encryptPayload, vapidHeader, type Subscription } from './webpush';

interface PushEnv {
  DB: D1Database;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  PUSH_DRY_RUN?: string;
}

const cfg = () => env as unknown as PushEnv;

/** A browser may hold subscriptions for several orders; one order, a handful of browsers. */
export const PER_ORDER = 8;

/** Gone after this many refusals in a row that were not an outright "this is gone". */
const MAX_FAILURES = 5;

/** The public half, which the order page hands to the browser. */
export function pushPublicKey(): string | null {
  return cfg().VAPID_PUBLIC_KEY || null;
}

export function pushConfigured(): boolean {
  return Boolean(cfg().VAPID_PUBLIC_KEY && cfg().VAPID_PRIVATE_KEY);
}

export const pushDryRun = (): boolean => cfg().PUSH_DRY_RUN === '1';

/**
 * Whether to offer notifications at all. Only once something can actually be
 * sent (or is being pretended, locally): the public key alone would let a
 * customer turn them on and be told they are on, with nothing ever arriving.
 */
export const pushOffered = (): boolean => pushConfigured() || (pushDryRun() && Boolean(cfg().VAPID_PUBLIC_KEY));

export async function saveSubscription(orderId: number, sub: Subscription): Promise<'saved' | 'full'> {
  const db = cfg().DB;
  const existing = await db
    .prepare('SELECT 1 FROM push_subscriptions WHERE order_id = ? AND endpoint = ?')
    .bind(orderId, sub.endpoint)
    .first();
  if (!existing) {
    const count = await db
      .prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE order_id = ?')
      .bind(orderId)
      .first<{ n: number }>();
    if ((count?.n ?? 0) >= PER_ORDER) return 'full';
  }
  // A browser that subscribes again may have rotated its keys; the endpoint is
  // what identifies it.
  await db
    .prepare(
      `INSERT INTO push_subscriptions (order_id, endpoint, p256dh, auth)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (order_id, endpoint) DO UPDATE
         SET p256dh = excluded.p256dh, auth = excluded.auth, failures = 0`,
    )
    .bind(orderId, sub.endpoint, sub.p256dh, sub.auth)
    .run();
  return 'saved';
}

export async function removeSubscription(orderId: number, endpoint: string): Promise<void> {
  await cfg()
    .DB.prepare('DELETE FROM push_subscriptions WHERE order_id = ? AND endpoint = ?')
    .bind(orderId, endpoint)
    .run();
}

export interface PushMessage {
  title: string;
  body: string;
  /** Opened when the notification is tapped. Must be on this site. */
  url: string;
}

/**
 * Sends one message to every browser following this order.
 *
 * Takes the reference rather than an id because that is what every caller in
 * notify.ts already has to hand.
 */
export async function pushToOrder(ref: string, msg: PushMessage): Promise<number> {
  try {
    const db = cfg().DB;
    const { results } = await db
      .prepare(
        `SELECT p.id, p.endpoint, p.p256dh, p.auth
           FROM push_subscriptions p JOIN orders o ON o.id = p.order_id
          WHERE o.ref = ?`,
      )
      .bind(ref)
      .all<{ id: number } & Subscription>();
    if (!results.length) return 0;

    if (pushDryRun() || !pushConfigured()) {
      console.log(
        `[push ${pushDryRun() ? 'dry run' : 'not configured'}] ${ref} -> ${results.length} browser(s): ${msg.title} | ${msg.body}`,
      );
      return pushDryRun() ? results.length : 0;
    }

    // `tag` makes a newer notification about the same order replace the older
    // one on the lock screen instead of stacking up.
    const payload = new TextEncoder().encode(
      JSON.stringify({ title: msg.title, body: msg.body.slice(0, 240), url: msg.url, tag: `order-${ref}` }),
    );
    const outcomes = await Promise.allSettled(results.map((sub) => sendOne(sub, payload)));

    let sent = 0;
    for (const [i, outcome] of outcomes.entries()) {
      const sub = results[i];
      const status = outcome.status === 'fulfilled' ? outcome.value : 0;
      if (status >= 200 && status < 300) {
        sent++;
        await db.prepare('UPDATE push_subscriptions SET failures = 0 WHERE id = ?').bind(sub.id).run();
      } else if (status === 404 || status === 410) {
        // The browser unsubscribed, or the permission was taken back.
        await db.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(sub.id).run();
      } else {
        console.warn(`[push] ${ref}: ${new URL(sub.endpoint).host} answered ${status || 'with an error'}`);
        await db
          .prepare('UPDATE push_subscriptions SET failures = failures + 1 WHERE id = ?')
          .bind(sub.id)
          .run();
        await db
          .prepare('DELETE FROM push_subscriptions WHERE id = ? AND failures >= ?')
          .bind(sub.id, MAX_FAILURES)
          .run();
      }
    }
    return sent;
  } catch (err) {
    console.warn(`[push] ${ref}: ${err instanceof Error ? err.message : String(err)}`);
    return 0;
  }
}

async function sendOne(sub: Subscription, payload: Uint8Array): Promise<number> {
  const c = cfg();
  const body = await encryptPayload(sub, payload);
  const authorization = await vapidHeader(sub.endpoint, {
    publicKey: c.VAPID_PUBLIC_KEY!,
    privateKey: c.VAPID_PRIVATE_KEY!,
    subject: c.VAPID_SUBJECT || 'https://assubkibooks.co.uk',
  });
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: authorization,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      // A day: a phone that is off overnight still hears about it in the morning.
      TTL: '86400',
      Urgency: 'normal',
    },
    body,
    signal: AbortSignal.timeout(8000),
  });
  return res.status;
}
