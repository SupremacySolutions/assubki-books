import { suite, db, one, admin, html, visibleText, makeBook } from '../lib/e2e-helpers.mjs';

export const name = 'book-parts';

/*
 * A set whose books come in parts.
 *
 * "al Arabiyyah Bayna Yadayk" is eight volumes as four books of two parts. The
 * owner typed 1:1, 1:2, 2:1 ... into the builder's From and To boxes, and the
 * endpoint read them with parseInt: 2:1 to 2:1 became "from 2 to 1" and was
 * refused, and 1:2 to 1:2 slipped through as volumes 1-2. With "Parts per
 * book" filled in, book:part now maps to a plain volume; storage is the same
 * set_from / set_to ranges it always was.
 */
export default async function () {
  const t = suite('44. Sets whose books come in parts');
  const setOf = async (id) => (await one(`SELECT set_id AS s FROM books WHERE id = ${id}`))?.s ?? null;
  const tidy = async (id) => {
    const s = await setOf(id);
    if (!s) return;
    await db(`DELETE FROM books WHERE set_id = ${s} AND id <> ${id}`);
    await db(`UPDATE books SET set_id = NULL, set_from = NULL, set_to = NULL WHERE id = ${id}`);
    await db(`DELETE FROM book_sets WHERE id = ${s}`);
  };

  const REFS = ['1:1', '1:2', '2:1', '2:2', '3:1', '3:2', '4:1', '4:2'];
  const rows = (refs, extra = {}) => ({
    action: 'create', volumes: '8', sets: '10', parts_per_book: '2',
    ...Object.fromEntries(refs.flatMap((ref, i) => [
      [`part_${i}_name`, `Part ${ref}`],
      [`part_${i}_from`, ref],
      [`part_${i}_to`, ref],
      [`part_${i}_price`, '9.50'],
    ])),
    ...extra,
  });

  /* The owner's eight rows, exactly as typed. */
  const book = await makeBook({ title: 'E2E Bayna Yadayk', price: '75.00', stock: '10' });
  const built = await admin(`/api/admin/books/${book.id}/set`, rows(REFS));
  t.ok(built.location.includes('saved=1'), `1:1 to 4:2 builds the set (${built.location})`);
  const sid = await setOf(book.id);
  const made = await db(
    `SELECT id, set_from AS f, set_to AS t, choice_label AS name FROM books
      WHERE set_id = ${sid} AND id <> ${book.id} ORDER BY set_from`,
  );
  t.ok(made.length === 8 && made.every((p, i) => p.f === i + 1 && p.t === i + 1),
    `as eight single-volume parts, volumes 1 to 8 (${made.map((p) => `${p.f}-${p.t}`).join(' ')})`);
  t.ok(made[2].name === 'Part 2:1', 'each keeps the name the owner gave it');
  const header = await one(`SELECT volumes, parts_per_book AS ppb FROM book_sets WHERE id = ${sid}`);
  t.ok(header.volumes === 8 && header.ppb === 2, 'the set remembers it is four books of two parts');
  const whole = await one(`SELECT set_from AS f, set_to AS t FROM books WHERE id = ${book.id}`);
  t.ok(whole.f === 1 && whole.t === 8, 'and the listing itself is still the complete set, volumes 1-8');
  const pool = await one(`SELECT COUNT(*) AS n, MIN(have) AS lo, MAX(have) AS hi FROM book_set_stock WHERE set_id = ${sid}`);
  t.ok(pool.n === 8 && pool.lo === 10 && pool.hi === 10, 'with one shelf count per volume, as before');

  /* The editor of a set already selling shows and takes the same notation. */
  const editor = await html(`/admin/books/${book.id}`);
  t.ok(editor.includes(`name="edit_${made[2].id}_from"`) && new RegExp(`name="edit_${made[2].id}_from"[^>]*value="2:1"|value="2:1"[^>]*name="edit_${made[2].id}_from"`).test(editor),
    'the set editor shows volume 3 as 2:1');
  t.ok(/4 books of 2 parts/.test(visibleText(editor)), 'and says what shape the set is');

  const moved = await admin(`/api/admin/books/${book.id}/set`, {
    action: 'parts',
    [`edit_${made[2].id}_name`]: 'Book 2', [`edit_${made[2].id}_from`]: '2:1',
    [`edit_${made[2].id}_to`]: '2:2', [`edit_${made[2].id}_price`]: '18.00',
    part_0_name: 'Books 3-4', part_0_from: '3:1', part_0_to: '4:2', part_0_price: '36.00',
  });
  t.ok(moved.location.includes('saved=1'), `an existing part can be edited in book:part (${moved.location})`);
  const edited = await one(`SELECT set_from AS f, set_to AS t FROM books WHERE id = ${made[2].id}`);
  t.ok(edited.f === 3 && edited.t === 4, `2:1 to 2:2 is stored as volumes 3-4 (${edited.f}-${edited.t})`);
  const added = await one(`SELECT set_from AS f, set_to AS t FROM books WHERE set_id = ${sid} AND choice_label = 'Books 3-4'`);
  t.ok(added?.f === 5 && added?.t === 8, 'and a part added there in book:part lands on volumes 5-8');

  const pastPart = await admin(`/api/admin/books/${book.id}/set`, {
    action: 'parts', part_0_name: 'Nope', part_0_from: '2:3', part_0_to: '2:3', part_0_price: '1.00',
  });
  t.ok(pastPart.location.includes('e=bookpart'), 'a part above parts per book is refused on an existing set too');
  await tidy(book.id);

  /* Refusals, each in its own words. */
  const tryCreate = async (body) =>
    (await admin(`/api/admin/books/${(await makeBook()).id}/set`, body)).location;

  t.ok((await tryCreate(rows(['2:3']))).includes('e=bookpart'), 'part 3 of a two-part book is refused');
  t.ok((await tryCreate(rows(['5:1']))).includes('e=bookpart'), 'book 5 of four is refused');
  t.ok((await tryCreate(rows(['2:1'], { parts_per_book: '' }))).includes('e=bookpart'),
    'book:part without parts per book is refused rather than read as a number');
  t.ok((await tryCreate(rows(['1:2'], { parts_per_book: '' }))).includes('e=bookpart'),
    'so 1:2 no longer slips through meaning volumes 1-2');
  t.ok((await tryCreate(rows(['1:1'], { parts_per_book: '3' }))).includes('e=partsperbook'),
    'parts per book that does not divide the volumes is refused');
  t.ok((await tryCreate(rows(['2:2'], { part_0_from: '2:2', part_0_to: '2:1' }))).includes('e=range'),
    'a part that ends before it starts is still a range mistake');

  /* Blank or 1 is the flat set, unchanged - and a plain number still works in book:part mode. */
  for (const ppb of ['', '1']) {
    const flat = await makeBook();
    const r = await admin(`/api/admin/books/${flat.id}/set`, {
      action: 'create', volumes: '4', sets: '1', parts_per_book: ppb,
      part_0_name: 'First half', part_0_from: '1', part_0_to: '2', part_0_price: '5.00',
    });
    const fs = await setOf(flat.id);
    const h = await one(`SELECT parts_per_book AS ppb FROM book_sets WHERE id = ${fs}`);
    const p = await one(`SELECT set_from AS f, set_to AS t FROM books WHERE set_id = ${fs} AND id <> ${flat.id}`);
    t.ok(r.location.includes('saved=1') && h?.ppb === null && p?.f === 1 && p?.t === 2,
      `parts per book "${ppb}" builds the ordinary flat set`);
    await tidy(flat.id);
  }
  const mixed = await makeBook();
  const mixedR = await admin(`/api/admin/books/${mixed.id}/set`, rows(['1:1'], { part_0_to: '4' }));
  const mixedP = await one(`SELECT set_from AS f, set_to AS t FROM books WHERE set_id = ${await setOf(mixed.id)} AND id <> ${mixed.id}`);
  t.ok(mixedR.location.includes('saved=1') && mixedP?.f === 1 && mixedP?.t === 4,
    'book:part and a plain volume number can be mixed in one row');
  await tidy(mixed.id);

  /* The refusals have sentences on the page. */
  const words = visibleText(await html(`/admin/books/${book.id}?e=bookpart`));
  t.ok(/names a book or part the set does not have/.test(words), 'a book:part refusal is explained to the owner');
  const words2 = visibleText(await html(`/admin/books/${book.id}?e=partsperbook`));
  t.ok(/has to divide the volumes evenly/.test(words2), 'and so is parts per book that does not fit');
}
