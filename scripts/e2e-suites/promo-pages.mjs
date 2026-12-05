import { readFileSync } from 'node:fs';
import { suite, db, one, admin, get, html, visibleText, makeBook, placeOrder } from '../lib/e2e-helpers.mjs';

export const name = 'promo-pages';

export default async function () {
  const t = suite('38. Pre-orders, sales, requests, reviews and invoices');

  const newPreorder = await admin('/api/admin/preorders/save', { title: 'E2E promo pre-order', price: '16.50', status: 'open' });
  const preorderId = Number(newPreorder.location.match(/\/preorders\/(\d+)/)?.[1]);
  const blank = await admin('/api/admin/preorders/save', { title: 'E2E price pending', status: 'open' });
  const blankId = Number(blank.location.match(/\/preorders\/(\d+)/)?.[1]);
  await db(`INSERT INTO preorder_interest (preorder_id, name, email, copies, at) VALUES
    (${preorderId}, 'E2E Amina', 'amina@example.invalid', 2, unixepoch() - 86400),
    (${preorderId}, 'E2E Ismail', 'ismail@example.invalid', 3, unixepoch() - 8 * 86400)`);
  const selected = visibleText(await html(`/admin/preorders?id=${preorderId}`));
  t.ok(/5 copies · 2 people/.test(selected) && selected.includes('+2 this week'), 'pre-orders show demand and this week’s new copies');
  t.ok(selected.includes('E2E Amina') && selected.includes('E2E Ismail') && /If all buy £82\.50/.test(selected), 'the selected panel shows names and potential value');
  const blankPage = visibleText(await html(`/admin/preorders?id=${blankId}`));
  t.ok(/If all buy price to be confirmed/.test(blankPage) && !blankPage.includes('NaN'), 'a blank price stays unconfirmed');
  const listCsv = await get(`/admin/preorders?id=${preorderId}&download=1`);
  t.ok(listCsv.headers.get('content-type')?.startsWith('text/csv') && (await listCsv.text()).includes('ismail@example.invalid'), 'the registrations can be downloaded');

  await db("INSERT INTO shipments (title, status) VALUES ('E2E promo shipment', 'draft')");
  const { id: shipmentId } = await one("SELECT id FROM shipments WHERE title = 'E2E promo shipment'");
  const linkRoute = `/api/admin/preorders/${preorderId}/to-shipment`;
  const links = await Promise.all([admin(linkRoute, { shipmentId }), admin(linkRoute, { shipmentId })]);
  const linked = await one(`SELECT p.status, p.shipment_title_id, b.incoming, b.shipment_id,
                                  (SELECT COUNT(*) FROM preorder_interest WHERE preorder_id = p.id) AS people
                             FROM preorders p LEFT JOIN books b ON b.id = p.shipment_title_id
                            WHERE p.id = ${preorderId}`);
  const shipmentTitles = await one(`SELECT COUNT(*) AS n FROM books WHERE shipment_id = ${shipmentId}`);
  t.ok(links.filter((r) => r.location.includes('linked=1')).length === 1 && shipmentTitles.n === 1, 'two shipment submissions create just one title', JSON.stringify(links));
  t.ok(linked.status === 'closed' && linked.shipment_title_id && linked.shipment_id === shipmentId && linked.incoming === 5 && linked.people === 2,
    'the title carries all five copies, and closing keeps both registrations', JSON.stringify(linked));

  const book = await makeBook({ title: 'E2E Promo Takings', price: '10.00', stock: '9' });
  const empty = await makeBook({ title: 'E2E Promo No Copies', stock: '0' });
  const earlier = await placeOrder(book.id, 'collection', { name: 'E2E Earlier Sale' });
  await db(`UPDATE orders SET status = 'paid', paid_at = unixepoch(), created_at = unixepoch() - 3 * 86400 WHERE ref = '${earlier.ref}'`);
  await db("INSERT INTO sales (name, status) VALUES ('E2E promo sale', 'draft')");
  const { id: saleId } = await one("SELECT id FROM sales WHERE name = 'E2E promo sale'");
  const savedDates = await admin('/admin/sales', { id: saleId, starts_at: '2027-07-01T08:00', ends_at: '2027-07-07T18:30' });
  const saleDates = await one(`SELECT starts_at, ends_at FROM sales WHERE id = ${saleId}`);
  const draftPage = await html('/admin/sales');
  t.ok(savedDates.location.includes('dates=1') && saleDates.starts_at === Date.parse('2027-07-01T07:00Z') / 1000
    && saleDates.ends_at === Date.parse('2027-07-07T17:30Z') / 1000, 'sale dates are saved in London time');
  t.ok(draftPage.includes('value="2027-07-01T08:00"') && draftPage.includes('value="2027-07-07T18:30"'), 'draft dates can be edited');
  const reversed = await admin('/admin/sales', { id: saleId, starts_at: '2027-07-07T18:30', ends_at: '2027-07-01T08:00' });
  t.ok(reversed.location.includes('e=dates'), 'an end before the start is refused');
  await db(`INSERT INTO sale_items (sale_id, book_id, percent_off) VALUES
    (${saleId}, ${book.id}, 25), (${saleId}, ${empty.id}, 20)`);
  await admin('/api/admin/sales', { action: 'live', id: saleId });
  await db(`UPDATE sales SET started_at = unixepoch() - 2 * 86400 WHERE id = ${saleId}`);
  const during = await placeOrder(book.id, 'collection', {
    name: 'E2E Current Sale', items: [{ bookId: book.id, qty: 2 }],
  });
  await db(`UPDATE orders SET status = 'paid', paid_at = unixepoch() WHERE ref = '${during.ref}'`);
  const salePage = visibleText(await html('/admin/sales'));
  t.ok(/Copies sold 2 ▲ 1 more than before/.test(salePage) && /Takings £15\.00 ▲ £5\.00 more than before/.test(salePage), 'live copies and takings compare with the equivalent period', salePage.slice(-1200));
  t.ok(/Discount given £5\.00 Across 1 order/.test(salePage) && /Out of stock 1/.test(salePage), 'discount and out of stock figures are shown');
  t.ok(/E2E Promo Takings 25% 2 1 [0-9]/.test(salePage), 'each sale book shows its discount and copies sold, before and left');
  await admin('/api/admin/sales', { action: 'end', id: saleId });
  t.ok(visibleText(await html('/admin/sales')).includes('Run it again'), 'the ended sale offers to run it again');
  const copy = await admin('/api/admin/sales', { action: 'copy', id: saleId });
  const copyId = Number(copy.location.match(/\/sales\/(\d+)/)?.[1]);
  const copied = await one(`SELECT status, starts_at, ends_at, (SELECT SUM(percent_off) FROM sale_items WHERE sale_id = sales.id) AS off FROM sales WHERE id = ${copyId}`);
  t.ok(copied.status === 'draft' && copied.off === 45 && copied.starts_at === null && copied.ends_at === null, 'the new draft copies both discounts with a blank schedule');

  const requested = await makeBook({ title: 'E2E Medina Travels', title_ar: 'رحلة إلى المدينة', stock: '7' });
  await db(`INSERT INTO book_requests (terms, email, at) VALUES
    ('رِحلة إلى المدينة', 'promo-one@example.invalid', unixepoch() - 86400 * 5),
    ('رحله الي المدينه', 'promo-two@example.invalid', unixepoch() - 86400 * 3),
    ('رحـلة الى المدينَة', 'promo-three@example.invalid', unixepoch() - 86400)`);
  const requests = await html('/admin/requests');
  const requestText = visibleText(requests);
  t.ok(requests.includes(' lang="ar"') && requestText.includes('3 people · first asked') && requestText.includes('forgotten in 85 days'), 'Arabic spellings share a card and its expiry comes from the oldest request');
  t.ok(requestText.includes('Now in stock: E2E Medina Travels') && requestText.includes('Tell all 3 it’s in'), 'the card matches the in-stock Arabic title');
  const notifyBody = { key: 'رحله الي المدينه', bookId: requested.id };
  const sent = await Promise.all([admin('/api/admin/requests/notify', notifyBody), admin('/api/admin/requests/notify', notifyBody)]);
  const repeat = await admin('/api/admin/requests/notify', notifyBody);
  const requestedRows = await one("SELECT COUNT(*) AS n FROM book_requests WHERE email LIKE 'promo-%@example.invalid'");
  const requestsLog = readFileSync(process.env.E2E_SERVER_LOG, 'utf8');
  const emails = requestsLog.match(/dry run → promo-(one|two|three)@example\.invalid: The book you asked for is in stock/g) ?? [];
  const counts = sent.map((r) => new URLSearchParams(r.location.split('?')[1]).get('sent')).sort();
  t.ok(counts.join(',') === '0,3' && emails.length === 3 && new Set(emails).size === 3 && repeat.location.includes('sent=0'),
    'concurrent and repeated presses deliver exactly one dry-run email per person', JSON.stringify(sent));
  t.ok(requestedRows.n === 0, 'notified addresses are deleted from storage');

  const previousReviews = visibleText(await html('/admin/reviews'));
  const previousMonthCount = Number(previousReviews.match(/This month (\d+) new/)?.[1] ?? 0);
  const previousPublished = await one("SELECT COUNT(*) AS n, COALESCE(SUM(rating), 0) AS stars FROM shop_reviews WHERE status = 'published'");
  if (previousPublished.n === 0) {
    t.ok(previousReviews.includes('No reviews yet') && !previousReviews.includes('NaN'), 'empty review summaries have useful copy');
  }
  await db(`INSERT INTO shop_reviews (rating, body, author_name, status) VALUES
    (5, 'E2E loved it', 'Reviewer One', 'published'),
    (4, 'E2E liked it', 'Reviewer Two', 'published'),
    (2, 'E2E packing problem', 'Reviewer Three', 'pending')`);
  const pending = await one("SELECT id FROM shop_reviews WHERE author_name = 'Reviewer Three'");
  const reviewPage = await html('/admin/reviews?view=pending');
  const reviewText = visibleText(reviewPage);
  const publishedCount = previousPublished.n + 2;
  const average = ((previousPublished.stars + 9) / publishedCount).toFixed(1);
  t.ok(reviewText.includes(`Average rating ${average} ${publishedCount} published`)
    && reviewText.includes(`This month ${previousMonthCount + 3} new`), 'review summary counts published reviews and this month’s submissions');
  // The "Low rating: ..." hint went on 3 December 2026 (the amber edge says it); the actions stay.
  t.ok(new RegExp(`id="s${pending.id}"[^>]*data-low`).test(reviewPage)
    && reviewText.includes('Publish with a reply') && /Publish.*Hide/.test(reviewText), 'a low waiting review offers all three moderation actions');
  const publish = await admin('/admin/reviews?view=pending', { id: pending.id, reply: 'We have changed how we pack this set.' });
  const review = await one(`SELECT status, reply FROM shop_reviews WHERE id = ${pending.id}`);
  t.ok(publish.status === 303 && review.status === 'published' && review.reply === 'We have changed how we pack this set.', 'publishing with a reply saves both together');

  const invoicesBook = await makeBook({ stock: '12' });
  const old = await placeOrder(invoicesBook.id, 'collection', { name: 'E2E Older Invoice' });
  const recent = await placeOrder(invoicesBook.id, 'collection', { name: 'E2E Newer Invoice' });
  const prior = await placeOrder(invoicesBook.id, 'collection', { name: 'E2E Previous Invoice' });
  await db(`UPDATE orders SET status = 'awaiting_payment', confirmed_at = unixepoch('2026-06-01T23:30:00Z'), total_pence = 1250 WHERE ref = '${old.ref}';
            UPDATE orders SET status = 'awaiting_payment', confirmed_at = unixepoch('2026-06-03T15:00:00Z'), total_pence = 1250 WHERE ref = '${recent.ref}';
            UPDATE orders SET status = 'paid', confirmed_at = unixepoch('2026-05-11T12:00:00Z'), total_pence = 1250 WHERE ref = '${prior.ref}'`);
  const invoices = await html('/admin/invoices?month=2026-06');
  const invoiceText = visibleText(invoices);
  const londonToday = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  const days = (Date.parse(londonToday) - Date.parse('2026-06-02')) / 86400000;
  t.ok(invoiceText.includes('£12.50 less than May') && invoiceText.includes('£25.00 more than May') && invoiceText.includes('1 more than May'),
    'month comparisons cover paid, owed and invoice count');
  t.ok(invoiceText.indexOf('E2E Older Invoice') < invoiceText.indexOf('E2E Newer Invoice')
    && invoiceText.includes(`owed ${days} days`) && invoices.includes(`action="/api/admin/orders/${old.ref}/remind"`),
    'unpaid invoices are oldest first, with London day ages and a POST reminder');
  const csv = await (await get('/admin/invoices.csv?month=2026-06')).text();
  const expectedCsv = [
    'Invoice,Date,Customer,Email,Delivery,Items,Discount,Subtotal,Postage,Total,Status,Paid on',
    `${old.ref},2026-06-02,E2E Older Invoice,${(await one(`SELECT email FROM orders WHERE ref = '${old.ref}'`)).email},Collection,1,0.00,12.50,0.00,12.50,Owed,`,
    `${recent.ref},2026-06-03,E2E Newer Invoice,${(await one(`SELECT email FROM orders WHERE ref = '${recent.ref}'`)).email},Collection,1,0.00,12.50,0.00,12.50,Owed,`,
    '',
  ].join('\r\n');
  t.ok(csv === expectedCsv, 'the month’s CSV keeps the same bytes, including London dates and CRLF', JSON.stringify(csv));
}
