import { admin, adminCookie, db, html, makeBook, one, ORIGIN, SITE, suite, visibleText } from '../lib/e2e-helpers.mjs';

export const name = 'listings-ui';

export default async function () {
  const t = suite('36. Listings and listing editor');
  const live = await makeBook({ title: 'Portal UI live fixture', title_ar: 'الأدب', description: '', isbn: '9781874263777' });
  const draft = await makeBook({ title: 'Portal UI draft fixture', status: 'draft' });
  const archived = await makeBook({ title: 'Portal UI archived fixture', status: 'archived' });
  const binned = await makeBook({ title: 'Portal UI bin fixture' });
  await admin(`/api/admin/books/${binned.id}/delete`);
  await db(`UPDATE books SET telegram_message_id=123, description_html='<p></p>' WHERE id=${live.id};
    INSERT INTO book_images (book_id, image_key, sort) VALUES (${live.id}, 'listing-ui-fixture.jpg', 0);`);

  for (const [show, match] of [['on-sale', live], ['drafts', draft], ['archived', archived], ['bin', binned]]) {
    const listing = await html(`/admin/books?show=${show}&q=Portal+UI`);
    t.ok([live, draft, archived, binned].every((book) =>
      listing.includes(`data-listing-id="${book.id}"`) === (book === match)), `Show ${show} uses the matching status`);
  }

  const listing = await html('/admin/books?show=on-sale&q=9781874263777');
  const filters = listing.match(/<select[^>]*name="filter"[^>]*>[\s\S]*?<\/select>/)?.[0] ?? '';
  t.ok(['no-photo', 'thin-photo', 'english', 'arabic', 'urdu', 'no-description', 'no-subject',
    'not-announced', 'repost', 'out-of-stock', 'low-stock'].every((key) =>
    new RegExp(`<option value="${key}"[^>]*>[^<]* · \\d+</option>`).test(filters)), 'Needs work offers the existing options with counts');
  const row = listing.match(new RegExp(`<li[^>]*data-listing-id="${live.id}"[\\s\\S]*?</li>`))?.[0] ?? '';
  t.ok(['Photo', 'No text', 'Shelf', 'Posted', 'الأدب', '£12.50'].every((word) => row.includes(word)) &&
    !row.includes('>No shelf<'), 'ISBN search returns the title, shelf, price and four readiness checks');
  t.ok(row.includes('action="/api/admin/books/stock"') && row.includes('data-stock-step="-1"') &&
    row.includes('data-stock-step="1"'), 'both stock steppers use the existing stock form');
  const readBack = `${SITE}/admin/books?stock-row=${live.id}`;
  const stock = await fetch(`${SITE}/api/admin/books/stock`, {
    method: 'POST',
    headers: { ...ORIGIN, Cookie: adminCookie(), Referer: readBack },
    body: new URLSearchParams({ id: live.id, stock: 5 }),
  });
  t.ok(stock.ok && stock.redirected && stock.url === readBack && (await stock.json()).stock === 5 &&
    (await one(`SELECT stock FROM books WHERE id=${live.id}`)).stock === 5,
    'the stock endpoint redirects to the saved row count and persists it');

  const edit = await html(`/admin/books/${live.id}`);
  const nav = edit.match(/<nav[^>]*aria-label="Sections of this listing"[^>]*>[\s\S]*?<\/nav>/)?.[0] ?? '';
  for (const id of ['book', 'price', 'photos', 'description', 'shelves', 'channel', 'sold']) {
    t.ok(new RegExp(`href="#${id}"[^>]*>[\\s\\S]*?data-state="(?:ok|missing)"`).test(nav),
      `section menu includes ${id} with a readiness state`);
  }
  t.ok(visibleText(edit).includes('Ready to sell? 4 of 5'), 'empty description leaves four readiness checks complete');
  t.ok(edit.includes('data-listing-preview') && edit.includes('book-well'), 'the editor renders the shop card');
  t.ok(/<details id="sold"(?![^>]*\bopen\b)/.test(edit), 'the one-item selling panel opens on demand');
  t.ok(edit.includes('data-listing-discard') && edit.includes('aria-live="polite"'), 'the save bar exposes discard and a live summary');

  const linked = await one(`SELECT slug FROM books WHERE id=${draft.id}`);
  await admin(`/api/admin/books/${live.id}/editions`, {
    action: 'save', edition_name: 'Binding', edition_label: 'Hardback', link: linked.slug, link_label: 'Paperback',
  });
  const editionEdit = await html(`/admin/books/${live.id}`);
  t.ok(/<details id="sold"[^>]*\bopen\b/.test(editionEdit), 'linked editions keep the selling panel open');
}
