import {
  suite, db, one, admin, html, visibleText, makeBook, placeOrder, created,
} from '../lib/e2e-helpers.mjs';

export const name = 'part-arrived';

/*
 * A shipment that arrives short.
 *
 * On 4 December 2026 the Pakistan shipment came in without two of its 185
 * titles. The receipt was right, and a shipment rightly stays open while
 * anything is still expected - but everything downstream assumed "open" meant
 * "nothing has come yet". The owner's page flagged the 183 titles that did
 * arrive as needing fixing, the spare copies could not be moved to Listings,
 * the customer page said "Running late", the orders that were ready stayed
 * hidden behind "Include reservations", and the only way to deal with the two
 * missing titles was order by order, by hand.
 *
 * This walks that day through: a box with one title missing, then that title
 * declared not coming.
 */
export default async function () {
  const t = suite('43. A shipment that arrives short');
  const sid = 90143;
  const contact = { name: 'Short Box Customer', email: 'short-box@example.invalid', phone: '07700 900843' };

  /* Three titles: one that comes, one that does not, one nobody reserves. */
  const comes = await makeBook({ title: 'E2E Short Box Comes', stock: '0' });
  const missing = await makeBook({ title: 'E2E Short Box Missing', stock: '0' });
  const spare = await makeBook({ title: 'E2E Short Box Spare', stock: '0' });
  await db(`INSERT INTO shipments (id, title, status, incoming_vague, incoming_month, slug, opened_at)
              VALUES (${sid}, 'E2E Short Box Shipment', 'open', 'mid', '2026-11', 'e2e-short-box', unixepoch());
            UPDATE books SET shipment_id = ${sid}, status = 'draft', incoming = 3, shipment_sort = id
             WHERE id IN (${comes.id}, ${missing.id}, ${spare.id});`);

  /* Both books, only the missing one, and only the one that comes. */
  const mixed = await placeOrder(comes.id, 'collection', {
    ...contact, items: [{ bookId: comes.id, qty: 1 }, { bookId: missing.id, qty: 1 }],
  });
  const onlyMissing = await placeOrder(missing.id, 'collection', { ...contact, name: 'Short Box Only Missing' });
  const onlyComes = await placeOrder(comes.id, 'collection', { ...contact, name: 'Short Box Only Comes' });
  t.ok([mixed, onlyMissing, onlyComes].every((o) => o.ref), 'three reservations against the shipment');

  /* The box: everything except the missing title. */
  const receipt = await admin(`/api/admin/shipments/${sid}/arrived`, {
    receipt_key: crypto.randomUUID(),
    delivery_version: '0',
    [`received_${comes.id}`]: '3',
    [`received_${missing.id}`]: '0',
    [`received_${spare.id}`]: '3',
  });
  t.ok(receipt.location.includes('released=1'), 'the box completes the one order whose books all came');
  const after = await one(`SELECT status, delivery_version AS v FROM shipments WHERE id = ${sid}`);
  t.ok(after.status === 'open' && after.v === 1, 'and the shipment stays open while a title is still expected');

  /* The owner's page. */
  const page = await html(`/admin/shipments/${sid}`);
  const pageText = visibleText(page);
  t.ok(/Needs fixing \(0\)/.test(pageText) && !pageText.includes('no number of copies'),
    'titles that arrived are not flagged as needing a count');
  t.ok(pageText.includes('Part arrived') && pageText.includes('What needs doing'),
    'the page says it is part arrived and lists what to do');
  t.ok(pageText.includes('1 title did not come') && page.includes(`/api/admin/shipments/${sid}/not-coming`),
    'with the missing title and a way to say it is not coming');
  t.ok(pageText.includes(mixed.ref) && /only this book, so it would be cancelled/.test(pageText),
    'naming each waiting order and what not coming would do to it');
  /* Spare copies are not a job: the owner does not list them, so they are not
     on the list of what needs doing. */
  t.ok(!/spare copies on sale/i.test(pageText), 'and does not make listing spare copies a step');
  t.ok(!pageText.includes('Running late'), 'and does not call itself late');

  /* The customer's page. */
  const publicText = visibleText(await html('/shipments/e2e-short-box'));
  t.ok(publicText.includes('Part of it has arrived') && !publicText.includes('Running late'),
    'customers are told part of it has arrived, not that it is late');

  /* The ready order shows in Orders with nothing ticked; a waiting one does not. */
  const orders = await html(`/admin/orders?q=${encodeURIComponent(contact.email)}`);
  t.ok(orders.includes(onlyComes.ref), 'the completed order is in Orders without ticking anything');
  t.ok(!orders.includes(mixed.ref) && !orders.includes(onlyMissing.ref),
    'while orders still waiting on the missing title stay behind the switch');

  /* A spare title can still be listed by hand while the shipment is open.
     Only that one: the title that came stays, so "not coming" below runs on a
     shipment with other rows still on it. */
  const listed = await admin(`/api/admin/shipments/${sid}/promote`, { book: String(spare.id) });
  t.ok(listed.location.startsWith(`/admin/books/${spare.id}`), `a spare title moves to Listings (${listed.location})`);
  const moved = await one(`SELECT shipment_id AS s, status FROM books WHERE id = ${spare.id}`);
  t.ok(moved.s === null && moved.status === 'draft', 'as a draft, off the shipment');

  /* The missing title is not coming. */
  const gone = await admin(`/api/admin/shipments/${sid}/not-coming`, { book: String(missing.id) });
  t.ok(gone.location.includes('amended_n=1') && gone.location.includes('cancelled_n=1'),
    `one order loses the title, the one with nothing else is cancelled (${gone.location})`);
  const mixedNow = await one(`SELECT o.status, o.pay_by IS NOT NULL AS clock,
      (SELECT COUNT(*) FROM order_items WHERE order_id = o.id) AS lines,
      (SELECT COUNT(*) FROM shipment_notices WHERE order_id = o.id) AS told
     FROM orders o WHERE o.ref = '${mixed.ref}'`);
  t.ok(mixedNow.status === 'requested' && mixedNow.lines === 1,
    'the mixed order carries on with the book that came');
  t.ok(mixedNow.clock === 1 && mixedNow.told === 1,
    'and is now ready: given its week, and queued to be told its books are here');
  t.ok((await one(`SELECT status FROM orders WHERE ref = '${onlyMissing.ref}'`)).status === 'cancelled',
    'the order with only the missing title is cancelled');
  t.ok((await one(`SELECT COUNT(*) AS n FROM shipment_notices n JOIN orders o ON o.id = n.order_id
                    WHERE o.ref = '${onlyMissing.ref}'`)).n === 0,
    'and is not also queued a "your books are here" email');
  t.ok((await one(`SELECT COUNT(*) AS n FROM order_amendments a JOIN orders o ON o.id = a.order_id
                    WHERE o.ref = '${mixed.ref}' AND a.note LIKE '%did not come with this shipment. Hopefully%'`)).n === 1,
    'and the customer is told why, in the amendment');
  t.ok((await one(`SELECT COUNT(*) AS n FROM books WHERE id = ${missing.id}`)).n === 0,
    'the title comes off the shipment');
  const done = await one(`SELECT status, arrived_at IS NOT NULL AS stamped FROM shipments WHERE id = ${sid}`);
  t.ok(done.status === 'arrived' && done.stamped === 1,
    'and with nothing left to come the shipment marks itself arrived');
  const came = await one(`SELECT shipment_id AS s, stock, reserved, reserved_incoming AS ri FROM books WHERE id = ${comes.id}`);
  t.ok(came.s === sid && came.stock === 3 && came.reserved === 2 && came.ri === 0,
    `the title that came is untouched: still on the shipment, 3 in, 2 held for its orders (${JSON.stringify(came)})`);

  /* Before any box has come there is nothing to have "not come with". */
  const early = 90144;
  const earlyBook = await makeBook({ title: 'E2E Short Box Early', stock: '0' });
  await db(`INSERT INTO shipments (id, title, status, slug, opened_at)
              VALUES (${early}, 'E2E Short Box Early Shipment', 'open', 'e2e-short-box-early', unixepoch());
            UPDATE books SET shipment_id = ${early}, status = 'draft', incoming = 2 WHERE id = ${earlyBook.id};`);
  const tooSoon = await admin(`/api/admin/shipments/${early}/not-coming`, { book: String(earlyBook.id) });
  t.ok(/[?&]e=/.test(tooSoon.location)
    && (await one(`SELECT incoming FROM books WHERE id = ${earlyBook.id}`)).incoming === 2,
    'a shipment with no delivery yet refuses "not coming" and changes nothing');
  await db(`UPDATE books SET shipment_id = NULL WHERE id = ${earlyBook.id}; DELETE FROM shipments WHERE id = ${early};`);

  /* Tidy: orders before the shipment they name. */
  for (const ref of [mixed.ref, onlyMissing.ref, onlyComes.ref]) {
    created.orders = created.orders.filter((r) => r !== ref);
  }
  await db(`DELETE FROM shipment_notices WHERE shipment_id = ${sid};
    DELETE FROM order_amendments WHERE order_id IN (SELECT id FROM orders WHERE shipment_id = ${sid});
    DELETE FROM messages WHERE order_id IN (SELECT id FROM orders WHERE shipment_id = ${sid});
    DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE shipment_id = ${sid});
    DELETE FROM orders WHERE shipment_id = ${sid};
    DELETE FROM delivery_allocations WHERE delivery_id IN (SELECT id FROM deliveries WHERE shipment_id = ${sid});
    DELETE FROM delivery_items WHERE delivery_id IN (SELECT id FROM deliveries WHERE shipment_id = ${sid});
    DELETE FROM deliveries WHERE shipment_id = ${sid};
    UPDATE books SET shipment_id = NULL, reserved = 0 WHERE shipment_id = ${sid};
    DELETE FROM shipments WHERE id = ${sid};`);
}
