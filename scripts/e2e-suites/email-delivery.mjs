/*
 * Emails Resend took that never arrived.
 *
 * On 4 December 2026 a customer typed "hormail.com". Resend accepted all
 * three of his emails and each sat at "Delivery Delayed", and the portal knew
 * nothing. Resend now reports bounces and delays to /api/email-events (signed;
 * the test signing key is in run-e2e's .dev.vars), which puts the email in
 * the box of emails that did not go. The owner corrects the address on the
 * order, and Resend sends it there.
 *
 * Mail runs dry here: each "sent" email gets a dry-run id to report against.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { suite, db, one, html, visibleText, makeBook, placeOrder, admin, SITE, vars } from '../lib/e2e-helpers.mjs';

export const name = 'email-delivery';

const SECRET = vars.RESEND_WEBHOOK_SECRET ?? '';

/** A report as Resend (Svix) sends it. */
async function report(type, emailId, { secret = SECRET, at = Math.floor(Date.now() / 1000), extra = {} } = {}) {
  const body = JSON.stringify({ type, created_at: new Date().toISOString(), data: { email_id: emailId, ...extra } });
  const id = `msg_${randomUUID()}`;
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const signature = createHmac('sha256', key).update(`${id}.${at}.${body}`).digest('base64');
  const res = await fetch(`${SITE}/api/email-events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'svix-id': id, 'svix-timestamp': String(at), 'svix-signature': `v1,${signature}` },
    body,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

export default async function emailDelivery() {
  const t = suite('Emails that did not arrive');
  const before = (await one(`SELECT COALESCE(MAX(id), 0) AS id FROM email_failures`)).id;
  try {
    await run(t);
  } finally {
    await db(`DELETE FROM email_failures WHERE id > ${before}`);
  }
}

async function run(t) {
  const book = await makeBook({ stock: '9', price: '7.00' });
  const sentTo = async (ref) => db(`SELECT resend_id, to_addr, subject FROM email_sent WHERE order_ref = '${ref}' ORDER BY sent_at, rowid`);

  /* Every customer email is kept briefly, under its id; the owner's are not. */
  const order = await placeOrder(book.id, 'collection', { email: 'someone@hormail.com' });
  await new Promise((r) => setTimeout(r, 1500));
  const copies = await sentTo(order.ref);
  t.ok(copies.length === 1 && copies[0].to_addr === 'someone@hormail.com' && copies[0].resend_id.startsWith('dry-'),
    `the customer's email is kept under its id, the owner's copy is not (${copies.length})`);
  const emailId = copies[0]?.resend_id;

  /* Only Resend, signed, is listened to. */
  t.ok((await report('email.bounced', emailId, { secret: 'whsec_' + Buffer.from('not-the-key').toString('base64') })).status === 401,
    'a report signed with the wrong key is refused');
  t.ok((await report('email.bounced', emailId, { at: Math.floor(Date.now() / 1000) - 3600 })).status === 401,
    'and so is one an hour old, which could be a replay');
  t.ok((await report('email.opened', emailId)).body.ignored === true, 'other events are read and ignored');

  /* A delay puts it in the box; delivery takes it out again. */
  const delayed = await report('email.delivery_delayed', emailId);
  const row = () => one(`SELECT id, kind, reason, to_addr, dismissed_at, resent_at FROM email_failures WHERE resend_id = '${emailId}'`);
  t.ok(delayed.body.done === 'kept' && (await row()).kind === 'delayed', 'a delay is recorded');
  t.ok(!visibleText(await html(`/admin/orders/${order.ref}`)).includes('not arriving'),
    'but not shown for its first hour, while Resend is still trying');
  await db(`UPDATE email_failures SET failed_at = unixepoch() - 7200 WHERE resend_id = '${emailId}'`);
  const orderPage = visibleText(await html(`/admin/orders/${order.ref}`));
  t.ok(orderPage.includes('1 email to someone@hormail.com not arriving - correct the address'),
    'the order says an email to that address is not arriving');
  t.ok((await report('email.delivered', emailId)).body.done === 'cleared' && (await row()).dismissed_at !== null,
    'a delivery after the delay clears it by itself');

  /* A delay reported after the delivery (out of order) is ignored. */
  t.ok((await report('email.delivery_delayed', emailId)).body.done === 'nothing',
    'a delay reported after the delivery does not put it back');

  /* A bounce after a delay is one row, a bounce. */
  const second = await placeOrder(book.id, 'collection', { email: 'other@hormail.com' });
  await new Promise((r) => setTimeout(r, 1500));
  const secondId = (await sentTo(second.ref))[0]?.resend_id;
  await report('email.delivery_delayed', secondId);
  await report('email.bounced', secondId, { extra: { bounce: { message: 'Mailbox does not exist' } } });
  const bounced = await db(`SELECT id, kind, reason FROM email_failures WHERE resend_id = '${secondId}'`);
  t.ok(bounced.length === 1 && bounced[0].kind === 'bounced' && bounced[0].reason.includes('Mailbox does not exist'),
    'a delay that then bounces is one row, marked bounced, with the reason');
  const health = await html('/admin/settings?s=health');
  t.ok(/data-failed-kind="bounced"/.test(health) && visibleText(health).includes('put it right on the order'),
    'Emails that did not go shows it as bounced, with where to put the address right');
  t.ok((await report('email.bounced', `re_${randomUUID()}`)).body.done === 'unknown', 'a report for an email not kept is ignored');

  /* A delay is not swept up by Resend all: it may yet arrive. */
  const fourth = await placeOrder(book.id, 'collection', { email: 'slow@example.invalid' });
  await new Promise((r) => setTimeout(r, 1500));
  const fourthId = (await sentTo(fourth.ref))[0]?.resend_id;
  await report('email.delivery_delayed', fourthId);
  await db(`UPDATE email_failures SET failed_at = unixepoch() - 7200 WHERE resend_id = '${fourthId}'`);
  await admin('/api/admin/emails/resend', { all: '1' });
  const slow = await one(`SELECT resent_at FROM email_failures WHERE resend_id = '${fourthId}'`);
  const bouncedStill = await one(`SELECT resent_at FROM email_failures WHERE id = ${bounced[0].id}`);
  t.ok(slow.resent_at === null && bouncedStill.resent_at === null,
    'Resend all leaves delayed and bounced emails alone: they are resent one at a time');
  await db(`UPDATE email_failures SET dismissed_at = unixepoch() WHERE resend_id = '${fourthId}'`);

  /* Correct the address on the order; the waiting email follows it. */
  const bad = await admin(`/api/admin/orders/${second.ref}/email`, { email: 'not an address' });
  t.ok(bad.location.includes('e=bademail'), 'an address that is not one is refused');
  const fixed = await admin(`/api/admin/orders/${second.ref}/email`, { email: 'other@hotmail.com' });
  const after = await one(`SELECT email FROM orders WHERE ref = '${second.ref}'`);
  const moved = await one(`SELECT to_addr FROM email_failures WHERE id = ${bounced[0].id}`);
  t.ok(fixed.location.includes('saved=email') && after.email === 'other@hotmail.com' && moved.to_addr === 'other@hotmail.com',
    'correcting it on the order changes the order and the waiting email');
  t.ok(visibleText(await html(`/admin/orders/${second.ref}`)).includes('Address corrected - resend the email that did not arrive'),
    'and the order then says the address is corrected, not that the new one bounced');

  const resent = await admin('/api/admin/emails/resend', { id: String(bounced[0].id) });
  const newCopy = (await sentTo(second.ref)).at(-1);
  t.ok(resent.location.includes('mail_sent=1') && newCopy?.to_addr === 'other@hotmail.com',
    `Resend sends it to the corrected address (${resent.location})`);

  /* A report with no signature at all. */
  const unsigned = await fetch(`${SITE}/api/email-events`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"type":"email.bounced","data":{"email_id":"x"}}',
  });
  t.ok(unsigned.status === 401, `an unsigned report is refused (${unsigned.status})`);

  /* Bounced after the address was already put right: kept for the new one. */
  const third = await placeOrder(book.id, 'collection', { email: 'late@hormail.com' });
  await new Promise((r) => setTimeout(r, 1500));
  const thirdId = (await sentTo(third.ref))[0]?.resend_id;
  await admin(`/api/admin/orders/${third.ref}/email`, { email: 'late@hotmail.com' });
  await report('email.bounced', thirdId);
  t.ok((await one(`SELECT to_addr FROM email_failures WHERE resend_id = '${thirdId}'`)).to_addr === 'late@hotmail.com',
    'a bounce reported after the address was corrected is kept for the corrected address');

  /* An older email cannot come from the box: the latest update is sent afresh. */
  const paid = await placeOrder(book.id, 'delivery', { email: 'paid@hormail.com' });
  await admin(`/api/admin/orders/${paid.ref}/confirm`, { postage: '3.95' });
  await admin(`/api/admin/orders/${paid.ref}/status`, { status: 'paid' });
  t.ok(!(await html(`/admin/orders/${third.ref}`)).includes('data-resend-update'),
    'an order still to be confirmed has no "latest update" to send again');
  t.ok((await html(`/admin/orders/${paid.ref}`)).includes('data-resend-update'), 'a paid order does');
  await admin(`/api/admin/orders/${paid.ref}/email`, { email: 'paid@hotmail.com' });
  const again = await admin(`/api/admin/orders/${paid.ref}/resend-update`);
  await new Promise((r) => setTimeout(r, 1000));
  const latest = (await sentTo(paid.ref)).at(-1);
  t.ok(again.location.includes('saved=resent') && latest?.to_addr === 'paid@hotmail.com' && /Payment received/.test(latest?.subject ?? ''),
    `"Email their latest update again" sends the payment email to the corrected address (${latest?.subject})`);
}
