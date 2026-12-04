/*
 * Emails that did not go: kept, shown, sent again, or dismissed.
 *
 * On 4 December 2026 the shop reached 93 of Resend's 100 a day. Past the
 * limit every email is refused, and before this an order confirmation refused
 * that way was simply lost. Now it is kept whole and listed under Settings ›
 * Connections and health, with Resend and Dismiss.
 *
 * Mail runs dry here (EMAIL_DRY_RUN=1). In a dry run an address at
 * fail.invalid is refused, which is how a failure is made without Resend.
 */
import { suite, db, one, html, visibleText, makeBook, placeOrder, admin } from '../lib/e2e-helpers.mjs';

export const name = 'failed-emails';

export default async function failedEmails() {
  const t = suite('Emails that did not go');
  const before = (await one(`SELECT COALESCE(MAX(id), 0) AS id FROM email_failures`)).id;
  /* Whatever this run kept goes with it, even if a check throws part-way:
     a row left behind would put a banner on every later suite's dashboard. */
  try {
    await run(t, before);
  } finally {
    await db(`DELETE FROM email_failures WHERE id > ${before}`);
  }
}

async function run(t, before) {

  /* An order from an address that refuses: the customer's confirmation fails,
     the owner's copy of the same order goes. */
  const book = await makeBook({ stock: '3', price: '6.00' });
  const order = await placeOrder(book.id, 'collection', { email: 'refuses@fail.invalid', name: 'Failing Address' });
  t.ok(Boolean(order.ref), `placed an order from a refusing address (${order.ref})`);
  await new Promise((r) => setTimeout(r, 1500));

  const kept = await db(`SELECT id, to_addr, subject, order_ref, reason, attempts FROM email_failures WHERE id > ${before} ORDER BY id`);
  const mine = kept.find((k) => k.order_ref === order.ref);
  t.ok(Boolean(mine) && mine.to_addr === 'refuses@fail.invalid', 'the refused confirmation is kept, against its order');
  t.ok(kept.every((k) => k.to_addr === 'refuses@fail.invalid'), "the owner's copy, which went, is not");
  t.ok(/always fails/.test(mine?.reason ?? ''), `with the reason it was refused (${mine?.reason})`);

  /* The portal shows it, with the order and the reason. */
  const page = await html('/admin/settings?s=health');
  const row = page.match(new RegExp(`<li[^>]*data-failed-email="${mine.id}"[\\s\\S]*?</li>`))?.[0] ?? '';
  t.ok(row.includes(mine.subject.replace(/&/g, '&amp;')) && row.includes(order.ref) && row.includes('always fails'),
    'Connections and health lists it with its subject, order and reason');
  t.ok(/data-health-line="Customer email"[^>]*data-state="bad"/.test(page), 'and marks customer email as needing a look');
  const dash = visibleText(await html('/admin'));
  t.ok(/\d+ emails? did not go/.test(dash), 'the dashboard has a banner saying emails did not go');

  /* Resend while the address still refuses: it stays, tried twice. */
  const again = await admin('/api/admin/emails/resend', { id: String(mine.id) });
  t.ok(again.location.includes('mail_failed=1'), `resending a refusal says it failed again (${again.location})`);
  const after = await one(`SELECT attempts, resent_at FROM email_failures WHERE id = ${mine.id}`);
  t.ok(after.attempts === 2 && after.resent_at === null, 'and it stays in the list, tried twice');

  /* Once it can go, it goes, and leaves the list. A second press does nothing. */
  await db(`UPDATE email_failures SET to_addr = 'accepted@example.invalid' WHERE id = ${mine.id}`);
  const sent = await admin('/api/admin/emails/resend', { id: String(mine.id) });
  t.ok(sent.location.includes('mail_sent=1'), `resent once it can go (${sent.location})`);
  t.ok((await one(`SELECT resent_at FROM email_failures WHERE id = ${mine.id}`)).resent_at !== null, 'and is marked sent');
  const twice = await admin('/api/admin/emails/resend', { id: String(mine.id) });
  t.ok(twice.location.includes('mail_sent=0') && twice.location.includes('mail_gone=1'),
    'pressing Resend on it again sends nothing');
  t.ok(!(await html('/admin/settings?s=health')).includes(`data-failed-email="${mine.id}"`), 'and it is gone from the list');

  /* Dismiss: for one the owner dealt with another way. */
  const second = await placeOrder(book.id, 'collection', { email: 'also-refuses@fail.invalid', name: 'Failing Address' });
  await new Promise((r) => setTimeout(r, 1500));
  const other = await one(`SELECT id FROM email_failures WHERE order_ref = '${second.ref}'`);
  t.ok(Boolean(other.id), 'a second refusal is kept');
  const gone = await admin('/api/admin/emails/dismiss', { id: String(other.id) });
  t.ok(gone.location.includes('mail_dismissed=1'), 'Dismiss answers');
  const dismissed = await one(`SELECT dismissed_at, resent_at FROM email_failures WHERE id = ${other.id}`);
  t.ok(dismissed.dismissed_at !== null && dismissed.resent_at === null, 'and takes it off the list without sending it');
  t.ok((await admin('/api/admin/emails/resend', { id: String(other.id) })).location.includes('mail_gone=1'),
    'a dismissed email cannot then be resent by a stale page');

  /* Resend all leaves out emails for an order since cancelled. */
  const third = await placeOrder(book.id, 'collection', { email: 'third-refuses@fail.invalid', name: 'Failing Address' });
  await new Promise((r) => setTimeout(r, 1500));
  const stale = await one(`SELECT id FROM email_failures WHERE order_ref = '${third.ref}'`);
  await db(`UPDATE email_failures SET to_addr = 'accepted@example.invalid' WHERE id = ${stale.id};
            UPDATE orders SET status = 'cancelled' WHERE ref = '${third.ref}'`);
  const all = await admin('/api/admin/emails/resend', { all: '1' });
  t.ok((await one(`SELECT resent_at FROM email_failures WHERE id = ${stale.id}`)).resent_at === null,
    `Resend all leaves out an email for a cancelled order (${all.location})`);
  const listed = await html('/admin/settings?s=health');
  t.ok(listed.includes(`data-failed-email="${stale.id}"`) && /cancelled/.test(listed.match(new RegExp(`data-failed-email="${stale.id}"[\\s\\S]*?</li>`))?.[0] ?? ''),
    'and still lists it, marked cancelled, to be resent or dismissed by hand');
}
