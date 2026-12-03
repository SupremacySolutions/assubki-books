import { env } from 'cloudflare:workers';
import { encryptPayload, vapidHeader, type Subscription } from './webpush';
import { parsePrefs, shouldSendNow, inQuietHours, type OwnerKind, type OwnerPrefs } from './owner-push-rules';

/**
 * The owner's phone notifications.
 *
 * The same Web Push the order page offers customers (src/lib/push.ts), aimed
 * at the portal's own devices instead of an order's. Which kinds arrive, and
 * the quiet hours, are the owner's to set in Settings › Phone notifications;
 * `owner-push-rules.ts` decides. Anything held by quiet hours is kept (at most
 * twenty) and sent by the sweeper when they end. Every failure is swallowed:
 * an order must never fail to save because a push service was slow.
 */

interface PushEnv {
  DB: D1Database;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  PUSH_DRY_RUN?: string;
}
const cfg = () => env as unknown as PushEnv;

export interface OwnerMessage {
  title: string;
  body: string;
  url: string;
}

const MAX_FAILURES = 5;
const MAX_HELD = 20;

async function setting(key: string): Promise<string | null> {
  const row = await cfg().DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

async function putSetting(key: string, value: string): Promise<void> {
  await cfg().DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, unixepoch())
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = unixepoch()`,
  ).bind(key, value).run();
}

export async function ownerPrefs(): Promise<OwnerPrefs> {
  return parsePrefs(await setting('owner_push_prefs').catch(() => null));
}

export async function saveOwnerPrefs(prefs: OwnerPrefs): Promise<void> {
  await putSetting('owner_push_prefs', JSON.stringify(prefs));
}

export async function saveOwnerSubscription(sub: Subscription, label: string): Promise<void> {
  await cfg().DB.prepare(
    `INSERT INTO owner_push_subscriptions (endpoint, p256dh, auth, label) VALUES (?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth,
       label = excluded.label, failures = 0`,
  ).bind(sub.endpoint, sub.p256dh, sub.auth, label.slice(0, 60) || 'This device').run();
}

export async function removeOwnerSubscription(endpoint: string): Promise<void> {
  await cfg().DB.prepare('DELETE FROM owner_push_subscriptions WHERE endpoint = ?').bind(endpoint).run();
}

export async function removeOwnerDevice(id: number): Promise<void> {
  await cfg().DB.prepare('DELETE FROM owner_push_subscriptions WHERE id = ?').bind(id).run();
}

export interface OwnerDevice {
  id: number;
  endpoint: string;
  label: string;
  created_at: number;
  last_ok_at: number | null;
  failures: number;
}

export async function ownerDevices(): Promise<OwnerDevice[]> {
  const { results } = await cfg().DB.prepare(
    'SELECT id, endpoint, label, created_at, last_ok_at, failures FROM owner_push_subscriptions ORDER BY created_at',
  ).all<OwnerDevice>();
  return results;
}

/**
 * At least one device that has actually received something and has not failed
 * since - the condition for muting Telegram. A device that was only ever
 * subscribed proves nothing: with the keys missing, nothing reaches it.
 */
export async function ownerPushHealthy(): Promise<boolean> {
  try {
    const c = cfg();
    if (c.PUSH_DRY_RUN !== '1' && (!c.VAPID_PUBLIC_KEY || !c.VAPID_PRIVATE_KEY)) return false;
    const row = await c.DB.prepare(
      'SELECT 1 AS ok FROM owner_push_subscriptions WHERE failures = 0 AND last_ok_at IS NOT NULL LIMIT 1',
    ).first();
    return Boolean(row);
  } catch {
    return false;
  }
}

/**
 * Whether a Telegram alert of this kind should be skipped because the phone
 * has it - only when the phone will get it now. During quiet hours the push is
 * held for the morning, so Telegram still carries it.
 */
export async function telegramMutedFor(kind: OwnerKind, now = new Date()): Promise<boolean> {
  try {
    const prefs = await ownerPrefs();
    return prefs.muteTelegram && shouldSendNow(kind, prefs, now) === 'send' && (await ownerPushHealthy());
  } catch {
    return false;
  }
}

async function sendTo(sub: Subscription, payload: Uint8Array): Promise<number> {
  const c = cfg();
  const body = await encryptPayload(sub, payload);
  const authorization = await vapidHeader(sub.endpoint, {
    publicKey: c.VAPID_PUBLIC_KEY!,
    privateKey: c.VAPID_PRIVATE_KEY!,
    subject: c.VAPID_SUBJECT || 'https://assubkibooks.co.uk',
  });
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: { Authorization: authorization, 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high' },
    body,
    signal: AbortSignal.timeout(8000),
  });
  return res.status;
}

/** Sends now, to every device. Returns how many took it. */
export async function deliverToOwner(kind: OwnerKind, msg: OwnerMessage): Promise<number> {
  const db = cfg().DB;
  const { results } = await db.prepare('SELECT id, endpoint, p256dh, auth FROM owner_push_subscriptions').all<{ id: number } & Subscription>();
  if (!results.length) return 0;
  const dry = cfg().PUSH_DRY_RUN === '1';
  if (dry || !cfg().VAPID_PUBLIC_KEY || !cfg().VAPID_PRIVATE_KEY) {
    console.log(`[owner push ${dry ? 'dry run' : 'not configured'}] ${kind} -> ${results.length} device(s): ${msg.title} | ${msg.body}`);
    if (dry) await db.prepare('UPDATE owner_push_subscriptions SET last_ok_at = unixepoch()').run();
    return dry ? results.length : 0;
  }
  const payload = new TextEncoder().encode(
    JSON.stringify({ title: msg.title, body: msg.body.slice(0, 240), url: msg.url, tag: `owner-${kind}-${msg.url}` }),
  );
  const outcomes = await Promise.allSettled(results.map((s) => sendTo(s, payload)));
  let sent = 0;
  for (const [i, outcome] of outcomes.entries()) {
    const sub = results[i];
    const status = outcome.status === 'fulfilled' ? outcome.value : 0;
    if (status >= 200 && status < 300) {
      sent++;
      await db.prepare('UPDATE owner_push_subscriptions SET failures = 0, last_ok_at = unixepoch() WHERE id = ?').bind(sub.id).run();
    } else if (status === 404 || status === 410) {
      await db.prepare('DELETE FROM owner_push_subscriptions WHERE id = ?').bind(sub.id).run();
    } else {
      await db.prepare('UPDATE owner_push_subscriptions SET failures = failures + 1 WHERE id = ?').bind(sub.id).run();
      await db.prepare('DELETE FROM owner_push_subscriptions WHERE id = ? AND failures >= ?').bind(sub.id, MAX_FAILURES).run();
    }
  }
  return sent;
}

/**
 * The one entry point the shop uses: sends, holds for the morning, or skips,
 * by the owner's own settings.
 */
export async function pushToOwner(kind: OwnerKind, msg: OwnerMessage, now = new Date()): Promise<number> {
  try {
    const decision = shouldSendNow(kind, await ownerPrefs(), now);
    if (decision === 'skip') return 0;
    if (decision === 'hold') {
      /*
       * Appended in one statement, so two arrivals at once cannot each read
       * the same list and drop the other's entry. Past MAX_HELD the oldest
       * goes.
       */
      await cfg().DB.prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES ('owner_push_held', json_array(json(?1)), unixepoch())
         ON CONFLICT(key) DO UPDATE SET
           value = CASE WHEN json_array_length(json_insert(COALESCE(json(settings.value), '[]'), '$[#]', json(?1))) > ?2
                        THEN json_remove(json_insert(COALESCE(json(settings.value), '[]'), '$[#]', json(?1)), '$[0]')
                        ELSE json_insert(COALESCE(json(settings.value), '[]'), '$[#]', json(?1)) END,
           updated_at = unixepoch()`,
      ).bind(JSON.stringify({ kind, ...msg }), MAX_HELD).run();
      return 0;
    }
    return await deliverToOwner(kind, msg);
  } catch (err) {
    console.warn(`[owner push] ${kind}: ${err instanceof Error ? err.message : String(err)}`);
    return 0;
  }
}

/** Sends what quiet hours held, once they are over. Called by the sweeper. */
export async function flushHeldOwnerPushes(now = new Date()): Promise<number> {
  const peek = await setting('owner_push_held');
  if (!peek || peek === '[]') return 0;
  if (inQuietHours(await ownerPrefs(), now)) return 0;
  /*
   * Read and empty in one batch - a D1 batch is one transaction - so nothing
   * held between the two is wiped without being sent.
   */
  const db = cfg().DB;
  const [read] = await db.batch<{ value: string }>([
    db.prepare(`SELECT value FROM settings WHERE key = 'owner_push_held'`),
    db.prepare(`UPDATE settings SET value = '[]', updated_at = unixepoch() WHERE key = 'owner_push_held'`),
  ]);
  const raw = read.results[0]?.value ?? '[]';
  let held: (OwnerMessage & { kind: OwnerKind })[] = [];
  try { held = JSON.parse(raw); } catch { held = []; }
  if (!held.length) return 0;
  if (held.length > 3) {
    return deliverToOwner('summary', {
      title: `${held.length} things came in overnight`,
      body: held.slice(0, 4).map((h) => h.title).join(' · '),
      url: '/admin',
    });
  }
  let sent = 0;
  for (const h of held) sent += await deliverToOwner(h.kind, { title: h.title, body: h.body, url: h.url });
  return sent;
}

/**
 * A customer-facing problem, told once per day per problem rather than every
 * time the sweeper notices it again.
 */
export async function pushCustomerProblem(text: string, href: string): Promise<number> {
  /*
   * One record per problem, so several at once are each told once a day. The
   * key leaves out numbers, so "3 notices stuck" becoming "4" is the same
   * problem, not a new one.
   */
  const key = `${href}|${text.replace(/\d+/g, '#').slice(0, 120)}`;
  const day = 24 * 3600_000;
  let sent: Record<string, number> = {};
  try {
    const parsed = JSON.parse((await setting('owner_push_problems').catch(() => null)) ?? '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) sent = parsed;
  } catch { sent = {}; }
  const now = Date.now();
  if (sent[key] && now - sent[key] < day) return 0;
  for (const [k, at] of Object.entries(sent)) if (now - at >= day) delete sent[k];
  sent[key] = now;
  await putSetting('owner_push_problems', JSON.stringify(sent));
  return pushToOwner('customer_problem', { title: 'Something customers would notice', body: text, url: href });
}

export async function pushPromptDismissed(): Promise<boolean> {
  return (await setting('push_prompt_dismissed').catch(() => null)) === '1';
}

export async function dismissPushPrompt(): Promise<void> {
  await putSetting('push_prompt_dismissed', '1');
}
