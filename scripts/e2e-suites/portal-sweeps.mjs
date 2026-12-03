/*
 * 39. Pre-order arrival emails and sale dates.
 *
 * A pre-order list added to a shipment hears once, by email, when the first
 * copies of its title are received. Sales with a start or end date are started
 * and ended by the quarter-hourly sweep; that Worker is not reachable from
 * here, so its pass (src/lib/sale-schedule.ts) is run against the same local
 * database through a small D1-shaped adapter.
 */
import { suite, db, one, admin, makeBook } from '../lib/e2e-helpers.mjs';
import { runSaleSchedule } from '../../src/lib/sale-schedule.ts';

export const name = 'portal-sweeps';

/* Just enough of D1 for runSaleSchedule: prepare(sql).run(). */
const localD1 = {
  prepare: (sql) => ({ run: async () => { await db(sql); return { meta: { changes: 0 } }; } }),
};

export default async function () {
  const t = suite('39. Pre-order arrivals and sale dates');
  const made = { preorders: [], shipments: [], sales: [] };

  try {
    /* Arrival: a list of two, added to a shipment, then a delivery. */
    const saved = await admin('/api/admin/preorders/save', { title: 'E2E arrival pre-order', price: '12.00', status: 'open' });
    const preorderId = Number(saved.location.match(/\/preorders\/(\d+)/)?.[1]);
    made.preorders.push(preorderId);
    await db(`INSERT INTO preorder_interest (preorder_id, name, email, copies, at) VALUES
      (${preorderId}, 'E2E Khadija', 'khadija@example.invalid', 1, unixepoch()),
      (${preorderId}, 'E2E Yusuf', 'yusuf@example.invalid', 2, unixepoch())`);
    await db("INSERT INTO shipments (title, status) VALUES ('E2E arrival shipment', 'draft')");
    const { id: shipmentId } = await one("SELECT id FROM shipments WHERE title = 'E2E arrival shipment' ORDER BY id DESC");
    made.shipments.push(shipmentId);
    await admin(`/api/admin/preorders/${preorderId}/to-shipment`, { shipmentId });
    const { shipment_title_id: titleId } = await one(`SELECT shipment_title_id FROM preorders WHERE id = ${preorderId}`);
    t.ok(Number.isInteger(titleId), 'the pre-order becomes a title on the shipment');
    await db(`UPDATE shipments SET status = 'open' WHERE id = ${shipmentId}`);

    const queued = async () => (await one(
      `SELECT COUNT(*) AS n FROM preorder_mail_queue q JOIN preorder_mailings m ON m.id = q.mailing_id
        WHERE m.preorder_id = ${preorderId}`)).n;
    t.ok((await queued()) === 0, 'nobody is written to before anything arrives');

    const deliver = async (qty) => {
      const { delivery_version: version } = await one(`SELECT delivery_version FROM shipments WHERE id = ${shipmentId}`);
      return admin(`/api/admin/shipments/${shipmentId}/arrived`, {
        receipt_key: crypto.randomUUID(), delivery_version: String(version), [`received_${titleId}`]: String(qty),
      });
    };
    const first = await deliver(1);
    t.ok(first.status === 302 && !/[?&]e=/.test(first.location), 'a part delivery of the title is recorded', first.location);
    const mailing = await one(`SELECT subject, link, recipients FROM preorder_mailings WHERE preorder_id = ${preorderId}`);
    t.ok((await queued()) === 2 && mailing.recipients === 2, 'and queues one email for each person on the list');
    t.ok(/has arrived/.test(mailing.subject ?? '') && /\/shipments\//.test(mailing.link ?? ''),
      'saying it has arrived, with a button to the shipment where copies can be claimed', JSON.stringify(mailing));
    t.ok((await one(`SELECT arrival_mailed_at AS at FROM preorders WHERE id = ${preorderId}`)).at !== null,
      'and the list is marked as told');

    await deliver(2);
    t.ok((await queued()) === 2, 'the rest of the delivery writes to nobody a second time');

    /* Sale dates. Nothing else may be live while these run. */
    const live = await one("SELECT id FROM sales WHERE status = 'live'");
    if (live.id) await db(`UPDATE sales SET status = 'ended', ended_at = unixepoch() WHERE id = ${live.id}`);
    const book = await makeBook({ title: 'E2E Scheduled Sale Book', price: '8.00', stock: '3' });
    const draftBook = await makeBook({ title: 'E2E Scheduled Draft Only', price: '8.00', stock: '3', status: 'draft' });
    const sale = async (name, startsAgo, bookId) => {
      await db(`INSERT INTO sales (name, status, starts_at) VALUES ('${name}', 'draft', unixepoch() - ${startsAgo})`);
      const { id } = await one(`SELECT id FROM sales WHERE name = '${name}' ORDER BY id DESC`);
      made.sales.push(id);
      await db(`INSERT INTO sale_items (sale_id, book_id, percent_off) VALUES (${id}, ${bookId}, 15)`);
      return id;
    };
    const status = async (id) => (await one(`SELECT status FROM sales WHERE id = ${id}`)).status;

    const empty = await sale('E2E scheduled nothing to sell', 7200, draftBook.id);
    const due = await sale('E2E scheduled due', 3600, book.id);
    const later = await sale('E2E scheduled tomorrow', -86400, book.id);
    await runSaleSchedule(localD1);
    t.ok((await status(due)) === 'live', 'a draft whose start has come goes live on the next sweep');
    t.ok((await status(empty)) === 'draft', 'one with no book a customer can buy stays a draft');
    t.ok((await status(later)) === 'draft', 'and one dated tomorrow waits');

    const queuedBehind = await sale('E2E scheduled behind', 60, book.id);
    await runSaleSchedule(localD1);
    t.ok((await status(due)) === 'live' && (await status(queuedBehind)) === 'draft',
      'a second due sale never pushes the running one off');

    await db(`UPDATE sales SET ends_at = unixepoch() - 1 WHERE id = ${due}`);
    await runSaleSchedule(localD1);
    const ended = await one(`SELECT status, ended_at FROM sales WHERE id = ${due}`);
    t.ok(ended.status === 'ended' && ended.ended_at !== null, 'a live sale past its end date ends on the next sweep');
    t.ok((await status(queuedBehind)) === 'live', 'and the next due draft starts once nothing else is running');
  } finally {
    for (const id of made.sales) await db(`DELETE FROM sale_items WHERE sale_id = ${id}; DELETE FROM sales WHERE id = ${id}`);
    for (const id of made.preorders) {
      await db(`DELETE FROM preorder_mail_queue WHERE mailing_id IN (SELECT id FROM preorder_mailings WHERE preorder_id = ${id})`);
      await db(`DELETE FROM preorder_mailings WHERE preorder_id = ${id}; DELETE FROM preorder_interest WHERE preorder_id = ${id}`);
    }
  }
}
