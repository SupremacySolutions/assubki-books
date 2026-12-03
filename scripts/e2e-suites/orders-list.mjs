import { readFileSync } from 'node:fs';
import { suite, admin, adminCookie, db, one, get, html, visibleText, makeBook, placeOrder, SITE } from '../lib/e2e-helpers.mjs';

export const name = 'orders-list';

const row = (markup, ref) => markup.includes(`data-ref="${ref}"`);
const count = (markup, bucket) => Number(markup.match(new RegExp(`data-bucket="${bucket}" data-count="(\\d+)"`))?.[1]);
const logs = () => readFileSync(process.env.E2E_SERVER_LOG, 'utf8');
const notices = (subject) => logs().split('\n').filter((line) => line.includes('[email] dry run') && line.includes(subject)).length;

async function post(path, body) {
  const response = await get(path, {
    method: 'POST',
    headers: { Cookie: adminCookie(), Origin: SITE, 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  return { status: response.status, body: await response.json() };
}

export default async function () {
  const t = suite('40. Orders list, slips and reminders');
  const title = 'Orders list fixture 50%';
  const book = await makeBook({ title, stock: '12' });
  const contact = { name: 'List Search Customer', email: 'orders-list@example.invalid', phone: '07700 900805' };
  const create = (fulfilment, extra) => placeOrder(book.id, fulfilment, { ...contact, ...extra });
  const requested = await create('collection', { notes: 'Please leave a note in the parcel.' });
  const awaiting = await create('delivery');
  const paidA = await create('delivery', { items: [{ bookId: book.id, qty: 2 }] });
  const paidB = await create('delivery');
  const collecting = await create('collection');
  const complete = await create('collection');
  const onway = await create('delivery');

  const confirm = (ref, extra) => admin(`/api/admin/orders/${ref}/confirm`, { postage: '3.95', ...extra });
  const status = (ref, next) => admin(`/api/admin/orders/${ref}/status`, { status: next });
  await confirm(awaiting.ref, { payment_message: 'Use the agreed account. Sort code 00-00-00.' });
  for (const order of [paidA, paidB, collecting, complete, onway]) {
    await confirm(order.ref);
    await status(order.ref, 'paid');
  }
  await status(complete.ref, 'completed');
  await status(onway.ref, 'dispatched');

  const shipment = 90115;
  const reserveBook = await makeBook({ title: 'Orders list incoming fixture', stock: '0' });
  await db(`INSERT INTO shipments (id, title, status) VALUES (${shipment}, 'Orders list delivery', 'open');
    UPDATE books SET shipment_id = ${shipment}, incoming = 2 WHERE id = ${reserveBook.id};`);
  const reserved = await placeOrder(reserveBook.id, 'collection', { ...contact, name: 'List Search Reservation' });
  t.ok(Boolean(reserved.ref), 'created a reservation on an incoming shipment');

  const olderBook = await makeBook({ title: 'Orders list incoming outside a shipment', stock: '0' });
  await db(`UPDATE books SET incoming = 1 WHERE id = ${olderBook.id}`);
  const olderReservation = await placeOrder(olderBook.id, 'collection', contact);
  t.ok(Boolean(olderReservation.ref), 'created a reservation without a shipment');

  const search = encodeURIComponent(contact.email);
  const needs = await html(`/admin/orders?bucket=needs&include=on&q=${search}`);
  t.ok([requested, awaiting, paidA, paidB, collecting].every(({ ref }) => row(needs, ref))
    && [complete, onway, reserved, olderReservation].every(({ ref }) => !row(needs, ref)),
    'Needs you shows only orders to confirm, awaiting payment or ready to go');
  t.ok([['needs', 5], ['confirm', 1], ['payment', 1], ['post', 3], ['reserved', 2], ['onway', 1], ['done', 1]]
    .every(([bucket, total]) => count(needs, bucket) === total), 'all seven chip counts reflect the search');
  t.ok(needs.includes(`/api/admin/orders/${requested.ref}/confirm`)
    && needs.includes(`/api/admin/orders/${awaiting.ref}/status`)
    && needs.includes(`/api/admin/orders/${paidA.ref}/status`), 'the next steps submit to the existing endpoints');

  const filters = [
    ['07700900805', requested.ref],
    [contact.name, awaiting.ref],
    [contact.email, paidA.ref],
    [paidB.ref, paidB.ref],
    ['fixture 50%', complete.ref],
  ];
  for (const [query, ref] of filters) {
    const markup = await html(`/admin/orders?q=${encodeURIComponent(query)}`);
    t.ok(row(markup, ref), `search finds a matching order for ${query}`);
  }
  const phoneMiss = await html('/admin/orders?q=07700900806');
  t.ok(!row(phoneMiss, paidA.ref), 'a different phone number does not match');
  t.ok(!row(await html('/admin/orders?q=fixture%2050%25_'), paidA.ref), 'search treats percent and underscore as literal characters');

  const including = await html(`/admin/orders?include=on&q=${search}`);
  const byDefault = await html(`/admin/orders?q=${search}`);
  const excluding = await html(`/admin/orders?include=off&q=${search}`);
  t.ok([reserved, olderReservation].every(({ ref }) => row(including, ref) && !row(excluding, ref))
    && count(excluding, 'reserved') === 0,
    'Include reservations off removes reservations from both rows and counts');
  t.ok([reserved, olderReservation].every(({ ref }) => !row(byDefault, ref))
    && /name="include" value="on"(?![^>]*checked)/.test(byDefault)
    && /name="include" value="on"[^>]*checked/.test(including),
    'the list starts with reservations left out and the box unticked; ticking it brings them in');
  const legacyReserved = await html(`/admin/orders?kind=reservations&q=${search}`);
  t.ok(row(legacyReserved, reserved.ref) && !row(legacyReserved, requested.ref), 'the old reservations address still works');
  const legacyPaid = await html(`/admin/orders?status=paid&q=${search}`);
  t.ok(row(legacyPaid, paidA.ref) && !row(legacyPaid, onway.ref), 'the old status filter still works');

  const refs = [paidA.ref, requested.ref, 'ASB-UNKNOWN'].join(',');
  const slipPath = `/admin/orders/slips?refs=${encodeURIComponent(refs)}`;
  const slipResponse = await get(slipPath);
  const slips = await slipResponse.text();
  const slipText = visibleText(slips);
  t.ok(slipResponse.status === 200 && (slips.match(/<section class="slip\b/g) ?? []).length === 2
    && slipText.includes(paidA.ref) && slipText.includes(requested.ref) && !slipText.includes('ASB-UNKNOWN'),
    'packing slips print selected orders and skip unknown references');
  t.ok(slipText.includes('Collecting') && slipText.includes('12 Evington Road') && slipText.includes('Please leave a note in the parcel.')
    && slipText.includes(`${title} 2`), 'slips include address or collection, book quantity and the customer note');
  const signedOut = await get(slipPath, { headers: {} });
  t.ok(signedOut.status === 302 && (signedOut.headers.get('location') ?? '').startsWith('/admin/login'),
    'packing slips require sign-in');

  const bulk = { action: 'posted', refs: [paidA.ref, paidB.ref, collecting.ref, awaiting.ref, reserved.ref, 'ASB-UNKNOWN'] };
  const bulkPath = '/api/admin/orders/bulk';
  const bulkResult = await post(bulkPath, bulk);
  t.ok(bulkResult.status === 200 && JSON.stringify(bulkResult.body) === JSON.stringify({
    done: bulk.refs.slice(0, 2), skipped: bulk.refs.slice(2),
  }), 'bulk posting moves only paid delivery orders');
  const dispatched = await db(`SELECT status, dispatched_at FROM orders WHERE ref IN ('${paidA.ref}', '${paidB.ref}')`);
  t.ok(dispatched.length === 2 && dispatched.every((order) => order.status === 'dispatched' && order.dispatched_at),
    'dispatch stamps both orders in the database');
  const again = await post(bulkPath, bulk);
  t.ok(again.status === 200 && again.body.done.length === 0 && again.body.skipped.length === bulk.refs.length
    && [paidA, paidB].every(({ ref }) => notices(`Your books are on the way - ${ref}`) === 1),
    'posting twice sends one customer notice per order');

  const remind = `/api/admin/orders/${awaiting.ref}/remind`;
  const reminders = await Promise.all([post(remind), post(remind)]);
  const stamp = await one(`SELECT reminded_at FROM orders WHERE ref = '${awaiting.ref}'`);
  t.ok(reminders.filter(({ body }) => body.sent === true).length === 1 && stamp.reminded_at > 0,
    'one concurrent reminder sends and records the time');
  t.ok(reminders.some(({ body }) => body.reason === 'too_soon')
    && (await post(remind)).body.reason === 'too_soon'
    && notices(`A gentle reminder about your order ${awaiting.ref}`) === 1,
    'repeat reminders inside a day send nothing');
  t.ok((await post(`/api/admin/orders/${collecting.ref}/remind`)).body.reason === 'not_awaiting',
    'reminders are refused for paid orders');

  await db(`UPDATE orders SET reminded_at = unixepoch() - 86400, telegram_chat_id = '431902'
    WHERE ref = '${awaiting.ref}'`);
  t.ok((await post(remind)).body.sent && notices(`A gentle reminder about your order ${awaiting.ref}`) === 1
    && logs().split('\n').some((line) => line.includes('[telegram] DRY RUN') && line.includes('431902')
      && line.includes('A gentle reminder about your order')),
    'after 24 hours a connected customer gets the reminder on Telegram');

  /* Off the shop front, so later suites that read "Arriving soon" start empty. */
  await db(`UPDATE books SET status = 'draft' WHERE id IN (${reserveBook.id}, ${olderBook.id})`);
}
