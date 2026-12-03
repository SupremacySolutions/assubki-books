import { admin, created, db, html, makeBook, one, placeOrder, suite, visibleText } from '../lib/e2e-helpers.mjs';

export const name = 'stock-pages';

const shelfRow = (page, id) => page.match(new RegExp(`<li data-shelf="${id}"[\\s\\S]*?</li>`))?.[0] ?? '';
const shipmentCard = (page, id) => page.match(new RegExp(`<section data-shipment="${id}"[\\s\\S]*?</section>`))?.[0] ?? '';

export default async function () {
  const t = suite('22–24. Shelves, front page and shipment stages');

  const addShelf = async (name, slug, parent = '') => {
    await admin('/api/admin/shelves/create', { name, parent });
    const { id } = await one(`SELECT id FROM categories WHERE slug = '${slug}'`);
    created.shelves.push(id);
    return id;
  };
  const root = await addShelf('Stock pages root', 'stock-pages-root');
  const child = await addShelf('Stock pages child', 'stock-pages-child', root);
  const empty = await addShelf('Stock pages empty', 'stock-pages-empty', root);
  const other = await addShelf('Stock pages other', 'stock-pages-other');
  const available = await makeBook({ categories: String(child), stock: '3' });
  await makeBook({ categories: String(child), stock: '0' });
  await db(`INSERT OR IGNORE INTO book_categories (book_id, category_id)
    VALUES (${available.id}, ${root}), (${available.id}, ${other})`);

  const order = await placeOrder(available.id, 'collection');
  await admin(`/api/admin/orders/${order.ref}/confirm`);
  await admin(`/api/admin/orders/${order.ref}/status`, { status: 'paid' });

  let shelves = await html('/admin/shelves');
  const rootRow = shelfRow(shelves, root);
  t.ok(rootRow.includes('aria-label="Drag to move Stock pages root"'), 'each shelf has a named drag handle');
  t.ok(/On sale 1 Out of stock 1 Sold, last 30 days £12\.50/.test(visibleText(rootRow)),
    'a top shelf rolls up its child once and totals paid sales');
  t.ok(visibleText(shelfRow(shelves, other)).includes('£0.00'), 'a sale contributes to only one top shelf');
  t.ok(visibleText(shelfRow(shelves, child)).includes('counted on the shelf above'), 'the child explains its sales roll-up');
  t.ok(visibleText(shelfRow(shelves, empty)).includes('Empty: nothing on it'), 'an empty shelf is flagged');
  t.ok(shelfRow(shelves, empty).includes('/api/admin/shelves/move'), 'the no-script move form is still available');
  await admin('/api/admin/shelves/move', { id: empty, direction: 'up' });
  shelves = await html('/admin/shelves');
  t.ok(shelves.indexOf(`data-shelf="${empty}"`) < shelves.indexOf(`data-shelf="${child}"`), 'the move endpoint changes sibling order');

  const added = await admin('/api/admin/front-page', { section: 'arriving', show: 'arriving', add: root, add_shelf: '1' });
  t.ok(added.status === 303, 'a shelf can still be added through the layout form');
  /*
   * Earlier suites can leave a live book on the way; park them for the one
   * check that needs "Arriving soon" empty, then put them back.
   */
  const onTheWay = (await db("SELECT id FROM books WHERE status = 'live' AND incoming > 0")).map((r) => r.id);
  if (onTheWay.length) await db(`UPDATE books SET status = 'draft' WHERE id IN (${onTheWay.join(',')})`);
  const dormant = await html('/admin/front-page');
  if (onTheWay.length) await db(`UPDATE books SET status = 'live' WHERE id IN (${onTheWay.join(',')})`);
  t.ok(visibleText(dormant).includes('Hiding itself: nothing on the way'), 'a dormant arrivals row explains why');
  const front = await html('/admin/front-page');
  t.ok(visibleText(front).includes('1 book in stock · 1 out of stock shown after them'), 'a shelf row states its stock mix');
  t.ok(front.includes('role="switch"') && front.includes('aria-label="Show Arriving soon"')
    && front.includes('aria-label="Preview of the front page"') && front.includes('data-undo'),
  'the front page offers named switches, a preview and Undo');

  const makeShipment = async (title) => {
    const result = await admin('/api/admin/shipments', { title, list: 'Stock page shipment book — 10£ — 3' });
    return Number(result.location.match(/shipments\/(\d+)/)?.[1]);
  };
  const draft = await makeShipment('Stock pages draft box');
  const incoming = await makeShipment('Stock pages incoming box');
  const arrived = await makeShipment('Stock pages arrived box');
  const earlier = await makeShipment('Stock pages finished box');
  await admin(`/api/admin/shipments/${incoming}/open`);
  const { id: orderId } = await one(`SELECT id FROM orders WHERE ref = '${order.ref}'`);
  const held = await placeOrder(available.id, 'collection');
  const { id: heldId } = await one(`SELECT id FROM orders WHERE ref = '${held.ref}'`);

  await db(`UPDATE shipments SET status = 'arrived', arrived_at = unixepoch() WHERE id IN (${arrived}, ${earlier});
    UPDATE books SET incoming = 0 WHERE shipment_id IN (${arrived}, ${earlier});
    UPDATE books SET stock = 2 WHERE shipment_id = ${arrived};
    INSERT INTO shipment_notices (shipment_id, order_id, attempts, last_error, next_attempt_at)
      VALUES (${arrived}, ${heldId}, 3, 'Mailbox full', unixepoch() + 3600);
    INSERT INTO shipment_notices (shipment_id, order_id, sent_at) VALUES (${arrived}, ${orderId}, unixepoch())`);

  const shipments = await html('/admin/shipments');
  const draftCard = shipmentCard(shipments, draft);
  const incomingCard = shipmentCard(shipments, incoming);
  const arrivedCard = shipmentCard(shipments, arrived);
  t.ok(/aria-current="step"[^>]*>[\s\S]*?Being written/.test(draftCard)
    && visibleText(draftCard).includes('Check and open it') && visibleText(draftCard).includes('Need a price or count'),
  'drafts show their current stage, readiness and next action');
  t.ok(incomingCard.includes(`href="/admin/shipments/${incoming}/receive"`)
    && visibleText(incomingCard).includes('Customers waiting') && visibleText(incomingCard).includes('Record the delivery'),
  'incoming boxes show reservation stats and link straight to receiving');
  t.ok(/Customers told 1 of 2/.test(visibleText(arrivedCard))
    && /Overdue.*Mailbox full/.test(visibleText(arrivedCard))
    && arrivedCard.includes('Retry the emails') && arrivedCard.includes('border-l-[#b42318]'),
  'failed arrival notices show progress, the failure and a red retry action');

  const retry = await admin('/admin/shipments', { retry: arrived });
  const queued = await one(`SELECT next_attempt_at <= unixepoch() AS due, sent_at FROM shipment_notices WHERE order_id = ${heldId}`);
  t.ok(retry.status === 303 && queued.due === 1 && queued.sent_at === null,
    'retry makes the failed notice due for the next sweep');
  const archive = shipments.match(/<details(?![^>]*\bopen\b)[^>]*>\s*<summary[^>]*>Earlier shipments[\s\S]*?<\/details>/)?.[0];
  t.ok(archive?.includes('Stock pages finished box') && !shipmentCard(shipments, earlier),
    'finished shipments sit in the closed Earlier shipments disclosure');

  // These shipments are isolated fixtures, but remove them before teardown
  // checks for unchanged catalogue totals.
  await db(`DELETE FROM shipment_notices WHERE shipment_id = ${arrived};
    DELETE FROM books WHERE shipment_id IN (${draft}, ${incoming}, ${arrived}, ${earlier});
    DELETE FROM shipments WHERE id IN (${draft}, ${incoming}, ${arrived}, ${earlier});
    DELETE FROM settings WHERE key = 'home_layout'`);
}
