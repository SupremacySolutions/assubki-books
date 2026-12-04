/*
 * Collecting or posted, and paying in cash.
 *
 * Most cash orders are collected from the warehouse. On 4 December 2026
 * several were sitting as posted orders - "Get their parcel ready", a
 * tracking box, "Sent, cash still due" - because the customer had ticked
 * "Post them to me" and then "Cash in person". The portal now says which
 * kind each order is at the top, and an order can be switched while early.
 */
import { suite, one, html, visibleText, makeBook, placeOrder, admin } from '../lib/e2e-helpers.mjs';

export const name = 'cash-collection';

export default async function cashCollection() {
  const t = suite('Cash orders: collecting or posted');
  const book = await makeBook({ stock: '6', price: '10.00' });
  const row = (ref) => one(`SELECT fulfilment, status, postage_pence, total_pence, subtotal_pence, cash_payment, tracking_number FROM orders WHERE ref = '${ref}'`);
  const page = async (ref) => visibleText(await html(`/admin/orders/${ref}`));

  /* Posted and paying cash: said plainly, set apart, and switchable. */
  const posted = await placeOrder(book.id, 'delivery', { paymentPreference: 'cash' });
  t.ok((await row(posted.ref)).cash_payment === 1, `a posted order asking to pay cash is marked cash (${posted.ref})`);
  let text = await page(posted.ref);
  t.ok(text.includes('Posted or delivered · cash when you hand it over'), 'the top of the order says it is posted and paid in cash');
  t.ok(text.includes('They are collecting instead'), 'and offers to switch it to collection');

  /* Confirmed with postage, then switched: the postage comes off the total. */
  await admin(`/api/admin/orders/${posted.ref}/confirm`, { postage: '3.95' });
  const confirmed = await row(posted.ref);
  t.ok(confirmed.status === 'awaiting_payment' && confirmed.postage_pence === 395, 'confirmed with £3.95 postage');
  text = await page(posted.ref);
  t.ok(text.includes('Get their books ready to hand over') && text.includes('switch it to collection'),
    'the next step reads as a hand-over and points to the switch');

  const switched = await admin(`/api/admin/orders/${posted.ref}/fulfilment`, { to: 'collection' });
  t.ok(switched.location.includes('saved=collecting'), `switching to collection succeeds (${switched.location})`);
  const collecting = await row(posted.ref);
  t.ok(collecting.fulfilment === 'collection' && collecting.postage_pence === 0
    && collecting.total_pence === confirmed.total_pence - 395 && collecting.status === 'awaiting_payment',
    'it is now a collection, with the postage off the total and the status unchanged');
  text = await page(posted.ref);
  t.ok(text.includes('Collecting · cash when they collect') && text.includes('Set aside for collection')
    && !text.includes('Tracking and carrier') && !text.includes('Sent, cash still due'),
    'the portal now offers the collection step, with no tracking or "Sent"');
  const landed = visibleText(await html(new URL(switched.location, 'http://x').pathname + new URL(switched.location, 'http://x').search));
  t.ok(landed.includes('Now a collection') && landed.includes('Nothing was sent to the customer'), 'and says what changed, and that nothing was sent');

  /* Back to posting is refused once a total has gone without postage in it. */
  const back = await admin(`/api/admin/orders/${posted.ref}/fulfilment`, { to: 'delivery' });
  t.ok(back.location.includes('e=nopost') && (await row(posted.ref)).fulfilment === 'collection',
    'switching a confirmed collection back to posting is refused');

  /* Before confirming, either way, as long as there is an address to post to. */
  const early = await placeOrder(book.id, 'delivery', { paymentPreference: 'cash' });
  await admin(`/api/admin/orders/${early.ref}/fulfilment`, { to: 'collection' });
  const there = await admin(`/api/admin/orders/${early.ref}/fulfilment`, { to: 'delivery' });
  t.ok(there.location.includes('saved=posting') && (await row(early.ref)).fulfilment === 'delivery',
    'an unconfirmed order can go to collection and back again');

  const noAddress = await placeOrder(book.id, 'collection');
  const refused = await admin(`/api/admin/orders/${noAddress.ref}/fulfilment`, { to: 'delivery' });
  t.ok(refused.location.includes('e=nopost') && (await row(noAddress.ref)).fulfilment === 'collection',
    'a collection with no address cannot be switched to posting');

  /* A paid-by-transfer posted order is described as such, without the brass. */
  const transfer = await placeOrder(book.id, 'delivery', { paymentPreference: 'transfer' });
  text = await page(transfer.ref);
  t.ok(text.includes('Posted · paid by bank transfer') && !text.includes('switch it to collection'),
    'a posted order paid by transfer says so, and is not nudged to collection');

  /* Pressed twice: the second press reports it done, not refused. */
  const twice = await admin(`/api/admin/orders/${posted.ref}/fulfilment`, { to: 'collection' });
  t.ok(twice.location.includes('saved=collecting'), 'pressing the switch again says it is done, not refused');

  /* A transfer order whose total has gone out may have paid the postage. */
  await admin(`/api/admin/orders/${transfer.ref}/confirm`, { postage: '3.95' });
  const paidPostage = await admin(`/api/admin/orders/${transfer.ref}/fulfilment`, { to: 'collection' });
  t.ok(paidPostage.location.includes('e=nocollect') && (await row(transfer.ref)).postage_pence === 395,
    'a transfer order already sent its total is not switched, so its postage stays');
  t.ok(!(await page(transfer.ref)).includes('They are collecting instead'), 'and is not offered the switch');

  /* Cash, set aside with "Ready, not sent yet": nothing paid, nothing sent. */
  const ready = await placeOrder(book.id, 'delivery', { paymentPreference: 'cash' });
  await admin(`/api/admin/orders/${ready.ref}/confirm`, { postage: '3.95' });
  await admin(`/api/admin/orders/${ready.ref}/status`, { status: 'paid' });
  t.ok((await row(ready.ref)).status === 'paid', 'a cash posted order is set aside, not sent');
  const readySwitch = await admin(`/api/admin/orders/${ready.ref}/fulfilment`, { to: 'collection' });
  const readyRow = await row(ready.ref);
  t.ok(readySwitch.location.includes('saved=collecting') && readyRow.fulfilment === 'collection' && readyRow.postage_pence === 0,
    'and can still be switched to collection');

  /* A cancelled order is not switched. */
  await admin(`/api/admin/orders/${transfer.ref}/status`, { status: 'cancelled' });
  const late = await admin(`/api/admin/orders/${transfer.ref}/fulfilment`, { to: 'collection' });
  t.ok(late.location.includes('e=nocollect') && (await row(transfer.ref)).fulfilment === 'delivery',
    'a cancelled order cannot be switched');

  /* Checkout explains post + cash when both are picked. */
  const checkout = await html('/checkout');
  t.ok(/id="cashPostNote"[^>]*hidden/.test(checkout) || /hidden[^>]*id="cashPostNote"/.test(checkout),
    'checkout carries the post-and-cash note, hidden until both are chosen');
}
