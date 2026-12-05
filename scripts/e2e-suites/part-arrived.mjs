import {
  suite, db, one, admin, get, html, visibleText, makeBook, placeOrder, created,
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

  /*
   * The customer's "Yes, please send them", pressed twice. ASB-63GK did on
   * 4 December 2026 - the buttons were still there after the first press -
   * and the owner was alerted twice over the same words.
   */
  const token = (await one(`SELECT access_token AS t FROM orders WHERE ref = '${onlyComes.ref}'`)).t;
  const yes = () => admin('/api/orders/reservation', { ref: onlyComes.ref, t: token, action: 'confirm' });
  const firstYes = await yes();
  const secondYes = await yes();
  t.ok(firstYes.location.includes('replied=confirm') && secondYes.location.includes('replied=confirm'),
    'both presses land on "Told"');
  t.ok((await one(`SELECT COUNT(*) AS n FROM messages m JOIN orders o ON o.id = m.order_id
                    WHERE o.ref = '${onlyComes.ref}' AND m.sender = 'customer'`)).n === 1,
    'but the answer is posted once');
  t.ok((await one(`SELECT unread_for_owner AS n FROM orders WHERE ref = '${onlyComes.ref}'`)).n >= 1,
    'and it waits unread in the portal, since "Yes please" no longer pings the owner');
  /* The page itself no longer asks: it says the books are here and until when,
     and points at the messages (4 December 2026 - some pressed "Yes please"
     and then learned part of their order had not come). The route above stays
     for a page left open from before. */
  const orderMarkup = await html(`/order?ref=${onlyComes.ref}&t=${token}`);
  const orderPage = visibleText(orderMarkup);
  t.ok(/data-arrived-notice/.test(orderMarkup) && orderPage.includes('Your books are here, set aside for you until') && orderPage.includes('We will send you the total and how to pay shortly'),
    'the order page announces the books are here and until when');
  t.ok(!orderMarkup.includes('/api/orders/reservation') && !orderPage.includes('Yes, please send them') && !orderPage.includes('I need longer'),
    'with no "Yes please" or "I need longer" to press');
  t.ok(/href="#thread"[^>]*>Message us below/.test(orderMarkup), 'and questions go to the messages');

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

  /*
   * Adding books once the shipment has arrived. ASB-A2RS, 5 December 2026: the
   * customer asked for one more title, and every order on the Pakistan
   * shipment had lost "Add books" the day it arrived - the panel only offered
   * claims on the delivery, and an arrived delivery has none.
   */
  const shelfBook = await makeBook({ title: 'E2E Short Box Shelf Extra', stock: '2' });
  const picker = async (q) =>
    ((await (await get(`/api/admin/orders/${mixed.ref}/addable?q=${encodeURIComponent(q)}`)).json()).results ?? []);
  t.ok(visibleText(await html(`/admin/orders/${mixed.ref}`)).includes('spare copies from its delivery'),
    'an order on an arrived shipment is offered "Add books" again');
  const offeredShelf = (await picker('Shelf Extra')).find((b) => b.id === shelfBook.id);
  const offeredSpare = (await picker('Short Box Comes')).find((b) => b.id === comes.id);
  t.ok(offeredShelf && !offeredShelf.fromIncoming && !offeredShelf.spare,
    'it is offered listed books off the shelf');
  t.ok(offeredSpare && offeredSpare.spare && offeredSpare.free === 1 && !offeredSpare.fromIncoming,
    `and the spare copy that came in on its own shipment (${JSON.stringify(offeredSpare)})`);
  /* Checked while that spare copy is still free, so a refusal means "not for sale", not "sold out". */
  const shopper = await placeOrder(comes.id, 'collection', { ...contact, name: 'Short Box Shopper' });
  t.ok(!shopper.ref, `customers still cannot buy an arrived shipment's spare copy at checkout (${JSON.stringify(shopper).slice(0, 160)})`);
  const addedBoth = await admin(`/api/admin/orders/${mixed.ref}/add`, {
    [`add_${shelfBook.id}`]: '1', [`add_${comes.id}`]: '1',
  });
  t.ok(addedBoth.location.includes('added=2'), `both go on (${addedBoth.location})`);
  const heldNow = await db(`SELECT id, reserved, reserved_incoming AS ri FROM books WHERE id IN (${shelfBook.id}, ${comes.id}) ORDER BY id`);
  t.ok(heldNow.every((b) => b.reserved === (b.id === comes.id ? 3 : 1) && b.ri === 0),
    `held off the shelf, not claimed against the delivery (${JSON.stringify(heldNow)})`);
  t.ok((await one(`SELECT COUNT(*) AS n FROM order_items oi JOIN orders o ON o.id = oi.order_id
                    WHERE o.ref = '${mixed.ref}' AND oi.from_incoming = 1`)).n === 0,
    'and no line on the order says it is waiting for a delivery');
  const noMore = await admin(`/api/admin/orders/${mixed.ref}/add`, { [`add_${comes.id}`]: '1' });
  t.ok(noMore.location.includes('e=gone'), 'with the spare copies all held, another is refused');
  await admin(`/api/admin/orders/${mixed.ref}/status`, { status: 'cancelled' });

  /*
   * Two titles missing, and one order waiting on both. Pressed title by title
   * that was two near-identical emails (ASB-KXNY, 4 December 2026); "None of
   * these are coming" changes each order once.
   */
  const pair = 90145;
  const kept = await makeBook({ title: 'E2E Pair Kept', stock: '0' });
  const gone1 = await makeBook({ title: 'E2E Pair Gone One', stock: '0' });
  const gone2 = await makeBook({ title: 'E2E Pair Gone Two', stock: '0' });
  await db(`INSERT INTO shipments (id, title, status, slug, opened_at)
              VALUES (${pair}, 'E2E Pair Shipment', 'open', 'e2e-pair', unixepoch());
            UPDATE books SET shipment_id = ${pair}, status = 'draft', incoming = 2, shipment_sort = id
             WHERE id IN (${kept.id}, ${gone1.id}, ${gone2.id});`);
  const pairContact = { ...contact, email: 'pair-box@example.invalid' };
  const allThree = await placeOrder(kept.id, 'collection', {
    ...pairContact, items: [{ bookId: kept.id, qty: 1 }, { bookId: gone1.id, qty: 1 }, { bookId: gone2.id, qty: 1 }],
  });
  const bothGone = await placeOrder(gone1.id, 'collection', {
    ...pairContact, name: 'Pair Both Gone', items: [{ bookId: gone1.id, qty: 1 }, { bookId: gone2.id, qty: 1 }],
  });
  await admin(`/api/admin/shipments/${pair}/arrived`, {
    receipt_key: crypto.randomUUID(), delivery_version: '0',
    [`received_${kept.id}`]: '2', [`received_${gone1.id}`]: '0', [`received_${gone2.id}`]: '0',
  });
  const pairPage = visibleText(await html(`/admin/shipments/${pair}`));
  t.ok(pairPage.includes('None of these 2 are coming'), 'with two titles missing, the page offers them together');
  const none = await admin(`/api/admin/shipments/${pair}/not-coming`, { all: '1' });
  t.ok(none.location.includes('not_coming_n=2') && none.location.includes('amended_n=1') && none.location.includes('cancelled_n=1'),
    `both titles go in one press (${none.location})`);
  const allThreeNow = await one(`SELECT o.status,
      (SELECT COUNT(*) FROM order_amendments a WHERE a.order_id = o.id) AS amendments,
      (SELECT note FROM order_amendments a WHERE a.order_id = o.id) AS note,
      (SELECT COUNT(*) FROM order_items i WHERE i.order_id = o.id) AS lines
     FROM orders o WHERE o.ref = '${allThree.ref}'`);
  t.ok(allThreeNow.amendments === 1 && allThreeNow.lines === 1 && allThreeNow.status === 'requested',
    'the order waiting on both is amended once, and keeps the book that came');
  t.ok(/"E2E Pair Gone One" and "E2E Pair Gone Two" did not come with this shipment\. Hopefully we will have them in again soon\./
    .test(allThreeNow.note ?? ''), `and its one email names both (${allThreeNow.note})`);
  const bothGoneNow = await one(`SELECT status, cancel_note FROM orders WHERE ref = '${bothGone.ref}'`);
  t.ok(bothGoneNow.status === 'cancelled' && /they were the only books on this order/.test(bothGoneNow.cancel_note ?? ''),
    'an order of only the two missing titles is cancelled once, saying so');
  t.ok((await one(`SELECT status FROM shipments WHERE id = ${pair}`)).status === 'arrived',
    'and the shipment, with nothing left to come, is arrived');
  for (const ref of [allThree.ref, bothGone.ref]) created.orders = created.orders.filter((r) => r !== ref);
  await db(`DELETE FROM shipment_notices WHERE shipment_id = ${pair};
    DELETE FROM order_amendments WHERE order_id IN (SELECT id FROM orders WHERE shipment_id = ${pair});
    DELETE FROM messages WHERE order_id IN (SELECT id FROM orders WHERE shipment_id = ${pair});
    DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE shipment_id = ${pair});
    DELETE FROM orders WHERE shipment_id = ${pair};
    DELETE FROM delivery_allocations WHERE delivery_id IN (SELECT id FROM deliveries WHERE shipment_id = ${pair});
    DELETE FROM delivery_items WHERE delivery_id IN (SELECT id FROM deliveries WHERE shipment_id = ${pair});
    DELETE FROM deliveries WHERE shipment_id = ${pair};
    UPDATE books SET shipment_id = NULL, reserved = 0 WHERE shipment_id = ${pair};
    DELETE FROM shipments WHERE id = ${pair};`);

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
