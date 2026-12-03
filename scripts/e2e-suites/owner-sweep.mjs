import { readFileSync } from 'node:fs';
import { suite, db, one, get, makeBook, placeOrder, SITE, ORIGIN } from '../lib/e2e-helpers.mjs';

export const name = 'owner-sweep';

/*
 * The owner's phone notifications that no customer action sets off: holds
 * about to run out, what quiet hours held back, and the eight o'clock summary.
 * The sweeper runs them every quarter-hour; here they are run through the
 * disposable route run-e2e adds, against the same local database.
 */
export default async function ownerSweepSuite() {
  const t = suite('38. Owner notifications from the sweep');
  const token = await (await fetch(`${SITE}/e2e-owner`)).text();
  const sweep = async (now) => {
    const res = await fetch(`${SITE}/e2e-owner-sweep${now ? `?now=${encodeURIComponent(now)}` : ''}`, {
      method: 'POST', headers: { ...ORIGIN, 'x-e2e-token': token },
    });
    return res.ok ? res.json() : { error: res.status };
  };
  const log = () => (process.env.E2E_SERVER_LOG ? readFileSync(process.env.E2E_SERVER_LOG, 'utf8') : '');
  const count = (needle) => log().split('\n').filter((l) => l.includes(needle)).length;

  // A device to send to: RFC 8291's example keys, a real push host's shape.
  await db(`DELETE FROM owner_push_subscriptions`);
  await db(`INSERT INTO owner_push_subscriptions (endpoint, p256dh, auth, label)
            VALUES ('https://fcm.googleapis.com/fcm/send/e2e-owner-sweep',
                    'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
                    'BTBZMqHH6r4Tts7J_aSIgg', 'e2e phone')`);
  await db(`DELETE FROM settings WHERE key IN ('owner_push_prefs', 'owner_push_held', 'summary_sent_on', 'owner_push_last_problem')`);

  t.ok((await fetch(`${SITE}/e2e-owner-sweep`, { method: 'POST', headers: ORIGIN })).status === 403,
    'the test route refuses anyone without the run token');

  // A hold with under six hours left is warned about once, by name.
  const book = await makeBook({ stock: '3' });
  const o = await placeOrder(book.id, 'collection');
  await db(`UPDATE orders SET expires_at = unixepoch() + 5 * 3600, hold_warned_at = NULL, lapsed_at = NULL WHERE ref = '${o.ref}'`);
  const before = count(o.ref);
  const first = await sweep('2026-12-02T12:00:00Z');
  const warned = await one(`SELECT hold_warned_at AS w FROM orders WHERE ref = '${o.ref}'`);
  t.ok(first.holdsWarned >= 1 && warned.w !== null, 'a hold with five hours left is warned about');
  t.ok(log().split('\n').some((l) => l.includes('hold_ending') && l.includes(o.ref)),
    'and the warning names the order');
  const afterFirst = count(o.ref);
  await sweep('2026-12-02T12:15:00Z');
  t.ok(count(o.ref) === afterFirst && afterFirst > before, 'the next sweep does not warn about the same hold again');

  // Quiet hours hold a new-order alert back and the first sweep after them sends it.
  await db(`INSERT INTO settings (key, value, updated_at) VALUES ('owner_push_held',
            '[{"kind":"new_order","title":"New order to confirm","body":"e2e held one","url":"/admin"}]', unixepoch())
            ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
  const night = await sweep('2026-12-02T23:30:00Z');
  t.ok(night.flushed === 0 && (await one(`SELECT value FROM settings WHERE key = 'owner_push_held'`)).value.includes('e2e held one'),
    'during quiet hours what was held stays held');
  const morning = await sweep('2026-12-03T07:05:00Z');
  t.ok(morning.flushed >= 1 && (await one(`SELECT value FROM settings WHERE key = 'owner_push_held'`)).value === '[]',
    'and goes out once quiet hours end');

  // The eight o'clock summary: not before eight, once on the day, only with something in it.
  await db(`UPDATE orders SET status = 'awaiting_payment', confirmed_at = unixepoch(), total_pence = 2500 WHERE ref = '${o.ref}'`);
  t.ok((await sweep('2026-12-04T07:30:00Z')).summary === false, 'no summary before eight o’clock London');
  t.ok((await sweep('2026-12-04T08:05:00Z')).summary === true, 'the summary goes at eight when something is waiting');
  t.ok(log().split('\n').some((l) => l.includes('summary') && /unpaid across/.test(l)), 'and says what is waiting');
  t.ok((await sweep('2026-12-04T09:00:00Z')).summary === false, 'and is sent once a day, not every sweep');

  await db(`DELETE FROM owner_push_subscriptions WHERE label = 'e2e phone'`);
  await db(`DELETE FROM settings WHERE key IN ('owner_push_held', 'summary_sent_on', 'owner_push_last_problem')`);
}
