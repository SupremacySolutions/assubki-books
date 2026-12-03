/*
 * 38. Owner notifications, and Settings in six sections.
 *
 * The owner's phone: turning a device on and off, choosing which kinds arrive,
 * the one-time dashboard prompt, and Telegram's new-order alert stepping aside
 * while a phone is taking them. Push runs dry here (PUSH_DRY_RUN=1): a "send"
 * counts the devices it would have reached and writes nothing anywhere.
 *
 * What the sweeper does on its own - holds about to run out, the morning
 * summary, held notifications - is not reachable from here; the pure rules
 * behind it are in scripts/portal-tests/owner-push-rules.mjs and
 * morning-summary.mjs.
 */
import { suite, db, one, get, html, visibleText, makeBook, placeOrder, created, SITE, ORIGIN, TEST_CHAT, adminCookie, admin } from '../lib/e2e-helpers.mjs';

export const name = 'owner-notifications';

const KEYS = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };

const push = async (body, signedIn = true) => {
  const res = await fetch(`${SITE}/api/admin/push`, {
    method: 'POST',
    headers: { ...ORIGIN, 'Content-Type': 'application/json', ...(signedIn ? { Cookie: adminCookie() } : {}) },
    body: JSON.stringify(body),
    redirect: 'manual',
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
};

const setting = async (key) => (await one(`SELECT value FROM settings WHERE key='${key}'`)).value ?? null;
const restore = async (key, value) =>
  value === null
    ? db(`DELETE FROM settings WHERE key='${key}'`)
    : db(`INSERT INTO settings (key, value, updated_at) VALUES ('${key}', '${value.replace(/'/g, "''")}', unixepoch())
          ON CONFLICT(key) DO UPDATE SET value = excluded.value`);

const noticesFor = async (ref) =>
  (await one(`SELECT COUNT(*) AS n FROM owner_notices n JOIN orders o ON o.id = n.order_id WHERE o.ref='${ref}'`)).n;

/* The owner notices are written after the order response, so give them a moment. */
const settle = async (check) => {
  for (let i = 0; i < 20; i++) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
};

export default async function () {
  const t = suite('38. Owner notifications');
  const before = {
    prefs: await setting('owner_push_prefs'),
    dismissed: await setting('push_prompt_dismissed'),
    chat: await setting('owner_telegram_chat_id'),
    emailError: await setting('last_email_error'),
  };
  const endpoint = `https://fcm.googleapis.com/fcm/send/e2e-owner-${Date.now()}`;

  try {
    await db(`DELETE FROM settings WHERE key IN ('owner_push_prefs', 'push_prompt_dismissed')`);

    /* Signed out, nothing is stored. */
    const outsider = await push({ action: 'on', subscription: { endpoint, keys: KEYS }, label: 'stranger' }, false);
    t.ok(outsider.status !== 200, 'nobody signed out can turn notifications on');
    t.ok((await one(`SELECT COUNT(*) AS n FROM owner_push_subscriptions WHERE endpoint='${endpoint}'`)).n === 0,
      'and nothing is stored for them');

    /* On, twice: one row. */
    const on = await push({ action: 'on', subscription: { endpoint, keys: KEYS }, label: 'iPhone' });
    await push({ action: 'on', subscription: { endpoint, keys: KEYS }, label: 'iPhone' });
    const rows = await db(`SELECT id, label FROM owner_push_subscriptions WHERE endpoint='${endpoint}'`);
    t.ok(on.status === 200 && rows.length === 1 && rows[0].label === 'iPhone',
      'turning a device on stores it once, however many times it is pressed');
    const bad = await push({ action: 'on', subscription: { endpoint: 'not a url', keys: {} }, label: 'x' });
    t.ok(bad.status === 400, 'a malformed subscription is refused');

    /* The settings section. */
    const section = await html('/admin/settings?s=notifications');
    const sectionText = visibleText(section);
    t.ok((section.match(/role="switch"/g) ?? []).length === 9,
      'five "straight away" kinds, three summary parts and the Telegram switch, each a switch');
    for (const label of ['New order to confirm', 'Customer message', 'Payment screenshot sent', 'Hold about to run out',
      'Something customers would notice', 'Orders to post and payments to chase', 'Reviews to publish', 'Books that ran out yesterday']) {
      t.ok(sectionText.includes(label), `the section offers "${label}"`);
    }
    t.ok(/name="quietFrom" value="22:00"/.test(section) && /name="quietTo" value="07:00"/.test(section),
      'quiet hours default to 22:00 until 07:00');
    t.ok(sectionText.includes('iPhone') && /data-device-remove="\d+"/.test(section),
      'and the device is listed with a way to stop it');

    /* Choosing kinds: saved, and it survives a reload. */
    await push({ action: 'prefs', prefs: { kinds: { new_order: false }, quietFrom: '21:30', quietTo: '06:45', muteTelegram: true } });
    const saved = JSON.parse((await setting('owner_push_prefs')) ?? '{}');
    t.ok(saved.kinds?.new_order === false && saved.kinds?.message === true && saved.quietFrom === '21:30',
      'switching one kind off keeps the others on, and the quiet hours are kept');
    const reloaded = await html('/admin/settings?s=notifications');
    t.ok(!/id="push-new_order"[^>]*checked/.test(reloaded) && /id="push-message"[^>]*checked/.test(reloaded)
      && /name="quietFrom" value="21:30"/.test(reloaded), 'and the page shows them after a reload');
    await push({ action: 'prefs', prefs: { quietFrom: '25:99' } });
    t.ok(JSON.parse((await setting('owner_push_prefs')) ?? '{}').quietFrom === '22:00',
      'a nonsense time falls back to the default rather than being stored');

    /* The same form without script. */
    const plain = await admin('/api/admin/push', { kind_message: 'on', kind_new_order: 'on', quietFrom: '22:15', quietTo: '07:00' });
    const plainPrefs = JSON.parse((await setting('owner_push_prefs')) ?? '{}');
    t.ok(plain.status === 303 && plain.location.includes('s=notifications'), 'the form saves without script and comes back');
    t.ok(plainPrefs.kinds?.new_order === true && plainPrefs.kinds?.payment_proof === false && plainPrefs.muteTelegram === false
      && plainPrefs.quietFrom === '22:15', 'an unticked box reads as off');

    /* A test notification reaches each device (dry run counts them). */
    const test = await push({ action: 'test' });
    const devices = (await one('SELECT COUNT(*) AS n FROM owner_push_subscriptions')).n;
    t.ok(test.body.sent === devices && devices >= 1, 'a test is sent to every device that has them on');

    /* Telegram steps aside for new orders while a phone takes them. */
    await restore('owner_telegram_chat_id', String(TEST_CHAT));
    await push({ action: 'prefs', prefs: { muteTelegram: true, quietFrom: '00:00', quietTo: '00:00' } });
    const book = await makeBook({ stock: '4', price: '5.00' });
    const muted = await placeOrder(book.id, 'collection');
    await settle(async () => (await one(`SELECT COUNT(*) AS n FROM orders WHERE ref='${muted.ref}'`)).n === 1);
    await new Promise((r) => setTimeout(r, 600));
    t.ok((await noticesFor(muted.ref)) === 0,
      'with a phone taking them, the new-order alert does not also go to Telegram');
    await push({ action: 'prefs', prefs: { muteTelegram: false, quietFrom: '00:00', quietTo: '00:00' } });
    const loud = await placeOrder(book.id, 'collection');
    t.ok(await settle(async () => (await noticesFor(loud.ref)) >= 1),
      'and with that switched off, Telegram gets it as before');

    /* The dashboard prompt: there until "Not now", then never again. */
    const dash = await html('/admin');
    t.ok(/data-push-prompt[^>]*hidden/.test(dash) && visibleText(dash).includes('Get new orders on this phone'),
      'the dashboard carries the phone prompt, hidden until the browser says it can');
    await push({ action: 'dismiss' });
    t.ok(!(await html('/admin')).includes('data-push-prompt'), 'and once put away it does not come back');

    /* Off and remove. */
    await push({ action: 'off', endpoint });
    t.ok((await one(`SELECT COUNT(*) AS n FROM owner_push_subscriptions WHERE endpoint='${endpoint}'`)).n === 0,
      'turning a device off forgets it');
    await push({ action: 'on', subscription: { endpoint, keys: KEYS }, label: 'iPad' });
    const again = await one(`SELECT id FROM owner_push_subscriptions WHERE endpoint='${endpoint}'`);
    await push({ action: 'remove', id: again.id });
    t.ok((await one(`SELECT COUNT(*) AS n FROM owner_push_subscriptions WHERE endpoint='${endpoint}'`)).n === 0,
      'and so does removing it from the list');

    /* Settings: six sections, old addresses still landing. */
    const s = await html('/admin/settings');
    for (const id of ['shop', 'payments', 'messages', 'notifications', 'signin', 'health']) {
      t.ok(s.includes(`data-section="${id}"`), `the settings menu has the ${id} section`);
    }
    t.ok(visibleText(s).includes('Closing the shop'), 'and opens on the shop');
    for (const [old, words] of [['security', 'Sign out everywhere'], ['maintenance', 'Closing the shop'],
      ['discount', 'Save discount'], ['replies', 'Saved replies'], ['contact', 'Telegram handle'], ['alerts', 'Google Books covers']]) {
      t.ok(visibleText(await html(`/admin/settings?s=${old}`)).includes(words), `the old ?s=${old} address still shows "${words}"`);
    }
    const discount = await html('/admin/settings?s=payments');
    t.ok(/<form[^>]*action="\/api\/admin\/settings"[\s\S]*?name="order_discount_percent"[\s\S]*?<\/form>/.test(discount),
      'the order discount sits in a form that saves it');

    const health = await html('/admin/settings?s=health');
    const healthText = visibleText(health);
    for (const line of ['Customer email', 'Telegram bot and channel', 'Phone notifications', 'Database', 'Website traffic and robots']) {
      t.ok(new RegExp(`data-health-line="${line}" data-state="(ok|bad|unknown|off)"`).test(health), `health has a ${line} line with its state`);
    }
    t.ok(healthText.includes('no daily limit') || healthText.includes('No daily limit'), 'the database line says there is no daily limit');
    t.ok(!/5,000,000|5 million/.test(healthText), 'and never shows the old 5 million figure');
    t.ok(!/NaN|undefined|Infinity/.test(healthText), 'and no figure reads NaN or undefined');

    await restore('last_email_error', 'e2e: provider said no');
    t.ok(/data-section="health" data-alert="true"/.test(await html('/admin/settings?s=shop')),
      'a failing connection marks the health section red in the menu');
    const red = await html('/admin/settings?s=health');
    t.ok(/data-health-line="Customer email" data-state="bad"/.test(red) && visibleText(red).includes('Needs a look'),
      'and its line says it needs a look');
    await restore('last_email_error', before.emailError);

    const old = await get('/admin/health');
    t.ok(old.status === 200 && visibleText(await old.text()).includes('Connections and health'),
      'the old health address shows the same section');
  } finally {
    await db(`DELETE FROM owner_push_subscriptions WHERE endpoint LIKE 'https://fcm.googleapis.com/fcm/send/e2e-owner-%'`);
    await restore('owner_push_prefs', before.prefs);
    await restore('push_prompt_dismissed', before.dismissed);
    await restore('owner_telegram_chat_id', before.chat);
    await restore('last_email_error', before.emailError);
  }
  void created;
}
