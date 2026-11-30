import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { syncChannelSoon } from '../../../../../lib/publish';
import { forgetCategoryCounts, forgetHomeRows } from '../../../../../lib/db';
import { tellWaiting } from '../../../../../lib/stock-alerts';
import { readForm } from '../../../../../lib/request-body';
import {
  MAX_CHOICES,
  MAX_CHOICE_NAME,
  MAX_LABEL,
  choiceSlug,
  choiceTitle,
} from '../../../../../lib/choices';

export const prerender = false;

/**
 * Selling one listing in choices: colours, sizes, bindings, editions.
 *
 * Each choice is an ordinary `books` row pointing at the listing (migration
 * 0060), the same decision the set builder made for parts: holds, the ledger,
 * cancellation, the sweep and stock alerts keep working without learning what a
 * colour is. Unlike a set nothing is pooled - every choice has its own stock -
 * and the listing's own stock is their sum, kept by trigger.
 *
 * Three actions:
 *
 *   - `save`     start selling in choices, or change them: names, prices,
 *                stock, photo, order, and taking one away;
 *   - `stop`     back to one item with one stock count;
 *   - `fromset`  a set whose parts are one volume each is really a listing in
 *                choices - the Mushaf in four colours - and becomes one.
 */

interface Row {
  label: string;
  pence: number;
  stock: number;
  imageId: number | null;
  sort: number;
}

type Refusal = 'choicehalf' | 'choiceprice' | 'choicelong' | 'choiceimage';

/**
 * One row of the choices table, from its fields.
 *
 * A blank row is not an error - the form offers spare rows - but a row with a
 * price or a count and no name is: something was meant, and a choice with no
 * name would be a blank chip in the shop.
 *
 * A blank price is the listing's price, which is what the field says it is.
 * That is not a guess: it is the default the owner was shown.
 */
function readRow(
  form: FormData,
  prefix: string,
  listingPence: number,
  photos: Set<number>,
): Row | 'empty' | Refusal {
  const label = String(form.get(`${prefix}_label`) ?? '').trim().replace(/\s+/g, ' ');
  const priceRaw = String(form.get(`${prefix}_price`) ?? '').trim().replace(/^£/, '');
  const stockRaw = String(form.get(`${prefix}_stock`) ?? '').trim();
  const imageRaw = String(form.get(`${prefix}_image`) ?? '').trim();
  const sortRaw = String(form.get(`${prefix}_sort`) ?? '').trim();

  if (!label && !priceRaw && !stockRaw) return 'empty';
  if (!label) return 'choicehalf';
  if (label.length > MAX_LABEL) return 'choicelong';

  let pence = listingPence;
  if (priceRaw) {
    const n = Number(priceRaw.replace(/[^0-9.]/g, ''));
    if (!Number.isFinite(n) || n < 0) return 'choiceprice';
    pence = Math.round(n * 100);
  }

  const stock = Math.max(0, Math.min(9999, Math.round(Number(stockRaw) || 0)));

  let imageId: number | null = null;
  if (imageRaw) {
    imageId = Number.parseInt(imageRaw, 10);
    // Only one of this listing's own photos. A form field naming any other
    // row in book_images would put somebody else's cover on this colour.
    if (!photos.has(imageId)) return 'choiceimage';
  }

  return { label, pence, stock, imageId, sort: Number.parseInt(sortRaw, 10) || 0 };
}

/** "Colour", or whatever the owner typed under "Something else". */
function readChoiceName(form: FormData): string | null {
  const picked = String(form.get('choice_name') ?? '').trim();
  const typed = String(form.get('choice_name_other') ?? '').trim().replace(/\s+/g, ' ');
  const name = picked === 'other' ? typed : picked;
  if (!name) return null;
  // Capitalised the way the picker heading reads: "Colour", not "colour".
  return (name.charAt(0).toUpperCase() + name.slice(1)).slice(0, MAX_CHOICE_NAME);
}

export const POST: APIRoute = async ({ params, request, locals }) => {
  const id = Number.parseInt(params.id ?? '', 10);
  if (!Number.isInteger(id)) return new Response('Bad request', { status: 400 });

  const book = await env.DB.prepare(
    `SELECT id, slug, title, status, price_pence, stock, reserved, reserved_incoming,
            set_id, set_part, choice_name, choice_of, shipment_id
       FROM books WHERE id = ? AND deleted_at IS NULL`,
  )
    .bind(id)
    .first<{
      id: number; slug: string; title: string; status: string; price_pence: number;
      stock: number; reserved: number; reserved_incoming: number;
      set_id: number | null; set_part: number; choice_name: string | null;
      choice_of: number | null; shipment_id: number | null;
    }>();
  if (!book) return new Response('No such listing', { status: 404 });

  const form = await readForm(request);
  if (!form) return new Response('Bad request', { status: 400 });
  const action = String(form.get('action') ?? '');
  const back = `/admin/books/${id}`;
  const origin = new URL(request.url).origin;
  const fail = (why: string) =>
    new Response(null, { status: 302, headers: { Location: `${back}?e=${why}#s-selling` } });
  const done = async (changed: number[] = []) => {
    forgetCategoryCounts();
    forgetHomeRows();
    for (const choiceId of changed) await tellWaiting(choiceId, origin);
    await syncChannelSoon(locals, origin, [id]);
    return new Response(null, { status: 302, headers: { Location: `${back}?saved=1#s-selling` } });
  };

  // A choice is edited from its listing, never from its own row.
  if (book.choice_of) return fail('choiceof');

  // -------------------------------------------------------------------- stop
  if (action === 'stop') {
    if (!book.choice_name) return fail('notchoices');

    const held = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM books
        WHERE choice_of = ? AND (reserved > 0 OR reserved_incoming > 0)`,
    )
      .bind(id)
      .first<{ n: number }>();
    if ((held?.n ?? 0) > 0) return fail('heldchoice');

    const stockRaw = String(form.get('stock') ?? '').trim();
    const total = await env.DB.prepare(
      `SELECT COALESCE(SUM(stock), 0) AS n FROM books
        WHERE choice_of = ? AND status <> 'archived' AND deleted_at IS NULL`,
    )
      .bind(id)
      .first<{ n: number }>();
    const stock = stockRaw === ''
      ? (total?.n ?? 0)
      : Math.max(0, Math.min(9999, Math.round(Number(stockRaw) || 0)));

    /*
     * The colours come down; the listing stays and sells on one count.
     *
     * Archived rather than deleted, as unsplitting a set does it: an order that
     * bought the green one still points at its row. They are detached too, and
     * stop being parts, so nothing later mistakes them for choices on offer.
     * The listing is written last, after the triggers have finished with it.
     */
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE books SET status = 'archived', updated_at = unixepoch()
          WHERE choice_of = ?1 AND status <> 'archived'`,
      ).bind(id),
      env.DB.prepare(
        `UPDATE books SET choice_of = NULL, set_part = 0, updated_at = unixepoch()
          WHERE choice_of = ?1`,
      ).bind(id),
      env.DB.prepare(
        `UPDATE books SET choice_name = NULL, choice_count = 0, choice_min_pence = NULL,
                          choice_max_pence = NULL, stock = ?2, updated_at = unixepoch()
          WHERE id = ?1`,
      ).bind(id, stock),
      env.DB.prepare(
        `INSERT INTO stock_ledger (book_id, delta, field, reason)
         VALUES (?1, ?2, 'stock', 'stopped selling in choices')`,
      ).bind(id, stock - book.stock),
    ]);
    return done([id]);
  }

  // ----------------------------------------------------------------- fromset
  if (action === 'fromset') {
    if (!book.set_id) return fail('notaset');
    if (book.set_part) return fail('choiceof');

    const name = readChoiceName(form);
    if (!name) return fail('choicename');

    /*
     * Holds on the complete set cannot become anything. "All four colours for
     * £13" was never a real thing to have sold, but somebody has asked for it,
     * and the owner has to settle that order before the option goes away.
     */
    if (book.reserved > 0 || book.reserved_incoming > 0) return fail('heldset');

    const { results: parts } = await env.DB.prepare(
      `SELECT b.id, b.title, b.choice_label, b.set_from, b.set_to, b.reserved,
              (SELECT v.have FROM book_set_stock v
                WHERE v.set_id = b.set_id AND v.volume = b.set_from) AS have
         FROM books b
        WHERE b.set_id = ?1 AND b.id <> ?2 AND b.deleted_at IS NULL AND b.status <> 'archived'
        ORDER BY b.set_from, b.id`,
    )
      .bind(book.set_id, id)
      .all<{
        id: number; title: string; choice_label: string | null; set_from: number;
        set_to: number; reserved: number; have: number | null;
      }>();
    if (!parts.length) return fail('fromsetempty');

    /*
     * Only a set that is really choices: every part one volume, no two parts
     * the same volume. "Volumes 1-2" is a half of something, not a colour of
     * it, and turning it into a choice would sell half a set as a whole thing.
     */
    const seen = new Set<number>();
    for (const p of parts) {
      if (p.set_from !== p.set_to || seen.has(p.set_from)) return fail('notchoicelike');
      seen.add(p.set_from);
    }

    const labelOf = (p: (typeof parts)[number]) =>
      (p.choice_label?.trim() || p.title.trim()).slice(0, MAX_LABEL);
    const labels = parts.map(labelOf).map((l) => l.toLowerCase());
    if (new Set(labels).size !== labels.length) return fail('choicedupe');

    const statements: D1PreparedStatement[] = [
      // The listing first: out of the set, into choices, holding nothing itself.
      env.DB.prepare(
        `UPDATE books SET set_id = NULL, set_from = NULL, set_to = NULL, volumes = NULL,
                          choice_name = ?2, stock = 0, updated_at = unixepoch()
          WHERE id = ?1 AND reserved = 0 AND reserved_incoming = 0`,
      ).bind(id, name),
    ];
    for (const p of parts) {
      const label = labelOf(p);
      // The shelf count for its volume is the count of this colour. Never below
      // what customers already hold of it.
      const stock = Math.max(p.reserved, p.have ?? 0);
      statements.push(
        // The ledger first, so it reads the stock the row had before.
        env.DB.prepare(
          `INSERT INTO stock_ledger (book_id, delta, field, reason)
           SELECT id, ?2 - stock, 'stock', 'set part made a choice' FROM books WHERE id = ?1`,
        ).bind(p.id, stock),
        env.DB.prepare(
          `UPDATE books SET set_id = NULL, set_from = NULL, set_to = NULL, volumes = NULL,
                            set_part = 1, choice_of = ?2, choice_label = ?3, title = ?4,
                            choice_sort = ?5, stock = ?6,
                            choice_image_id = (SELECT id FROM book_images WHERE book_id = ?1
                                                ORDER BY sort, id LIMIT 1), updated_at = unixepoch()
            WHERE id = ?1`,
        ).bind(p.id, id, label, choiceTitle(book.title, label), p.set_from, stock),
        // The picker and photo editor both read the parent gallery.
        env.DB.prepare(
          `UPDATE book_images SET book_id = ?2,
                  sort = sort + (SELECT COALESCE(MAX(sort), -1) + 1 FROM book_images WHERE book_id = ?2)
            WHERE book_id = ?1`,
        ).bind(p.id, id),
      );
    }
    statements.push(
      env.DB.prepare('DELETE FROM book_set_stock WHERE set_id = ?').bind(book.set_id),
      env.DB.prepare('DELETE FROM book_sets WHERE id = ?').bind(book.set_id),
    );

    await env.DB.batch(statements);
    return done(parts.map((p) => p.id));
  }

  // -------------------------------------------------------------------- save
  if (action !== 'save') return fail('badaction');
  if (book.set_id) return fail('isaset');
  if (book.shipment_id) return fail('onshipment');

  const name = readChoiceName(form);
  if (!name) return fail('choicename');

  const starting = !book.choice_name;
  /*
   * The listing itself stops being something that can be held once it is sold
   * in choices - the colour is what goes in the box. So it cannot start while
   * somebody is already holding a copy of it.
   */
  if (starting && (book.reserved > 0 || book.reserved_incoming > 0)) return fail('heldlisting');

  const { results: photoRows } = await env.DB.prepare(
    'SELECT id FROM book_images WHERE book_id = ?',
  )
    .bind(id)
    .all<{ id: number }>();
  const photos = new Set(photoRows.map((p) => p.id));

  // The choices as they stand, read here rather than trusted from the form.
  const { results: existing } = await env.DB.prepare(
    `SELECT id, choice_label, price_pence, stock, reserved, reserved_incoming
       FROM books
      WHERE choice_of = ? AND status <> 'archived' AND deleted_at IS NULL
      ORDER BY choice_sort, id`,
  )
    .bind(id)
    .all<{
      id: number; choice_label: string | null; price_pence: number; stock: number;
      reserved: number; reserved_incoming: number;
    }>();

  const statements: D1PreparedStatement[] = [];
  const labels = new Set<string>();
  const touched: number[] = [];
  let remaining = 0;

  for (const choice of existing) {
    if (form.get(`c_${choice.id}_remove`) !== null) {
      // Copies somebody is holding cannot be withdrawn from under them.
      if (choice.reserved > 0 || choice.reserved_incoming > 0) return fail('heldchoice');
      statements.push(
        env.DB.prepare(
          `UPDATE books SET status = 'archived', updated_at = unixepoch()
            WHERE id = ?1 AND choice_of = ?2 AND reserved = 0 AND reserved_incoming = 0`,
        ).bind(choice.id, id),
      );
      continue;
    }
    const row = readRow(form, `c_${choice.id}`, book.price_pence, photos);
    if (row === 'empty') return fail('choicehalf');   // a kept choice still needs its name
    if (typeof row === 'string') return fail(row);
    const key = row.label.toLowerCase();
    if (labels.has(key)) return fail('choicedupe');
    labels.add(key);
    remaining += 1;

    // Never below what customers already hold, the rule `setStock` keeps.
    const stock = Math.max(row.stock, choice.reserved);
    if (stock !== choice.stock) {
      touched.push(choice.id);
      statements.push(
        env.DB.prepare(
          `INSERT INTO stock_ledger (book_id, delta, field, reason)
           VALUES (?1, ?2, 'stock', 'edited in portal')`,
        ).bind(choice.id, stock - choice.stock),
      );
    }
    statements.push(
      env.DB.prepare(
        `UPDATE books SET choice_label = ?3, title = ?4, price_pence = ?5, stock = ?6,
                          choice_image_id = ?7, choice_sort = ?8, updated_at = unixepoch()
          WHERE id = ?1 AND choice_of = ?2`,
      ).bind(choice.id, id, row.label, choiceTitle(book.title, row.label), row.pence, stock,
             row.imageId, row.sort),
    );
  }

  const fresh: Row[] = [];
  for (let i = 0; i < MAX_CHOICES; i++) {
    const row = readRow(form, `n_${i}`, book.price_pence, photos);
    if (row === 'empty') continue;
    if (typeof row === 'string') return fail(row);
    const key = row.label.toLowerCase();
    if (labels.has(key)) return fail('choicedupe');
    labels.add(key);
    fresh.push(row);
  }
  remaining += fresh.length;

  if (remaining < 1) return fail('nochoices');
  if (remaining > MAX_CHOICES) return fail('toomany');

  if (fresh.length) {
    // Slugs are UNIQUE and an archived colour keeps its own, so taken ones are
    // read once and a number added - the same as the set builder's parts.
    const { results: taken } = await env.DB.prepare('SELECT slug FROM books WHERE slug LIKE ?')
      .bind(`${book.slug.slice(0, 110)}-%`)
      .all<{ slug: string }>();
    const used = new Set(taken.map((t) => t.slug));
    used.add(book.slug);
    const freeSlug = (label: string) => {
      const base = choiceSlug(book.slug, label);
      let candidate = base;
      for (let n = 2; used.has(candidate); n++) candidate = `${base}-${n}`;
      used.add(candidate);
      return candidate;
    };
    // A choice follows its listing's visibility; see save.ts.
    const status = book.status === 'live' ? 'live' : 'draft';
    for (const row of fresh) {
      const slug = freeSlug(row.label);
      statements.push(
        env.DB.prepare(
          `INSERT INTO books (slug, title, price_pence, stock, reserved, status, set_part,
                              choice_of, choice_label, choice_sort, choice_image_id)
           VALUES (?1, ?2, ?3, ?4, 0, ?5, 1, ?6, ?7, ?8, ?9)`,
        ).bind(slug, choiceTitle(book.title, row.label), row.pence, row.stock, status, id,
               row.label, row.sort, row.imageId),
        env.DB.prepare(
          `INSERT INTO stock_ledger (book_id, delta, field, reason)
           SELECT id, ?2, 'stock', 'listing created' FROM books WHERE slug = ?1`,
        ).bind(slug, row.stock),
      );
    }
  }

  /*
   * The listing's own side, first in the batch when it is starting: its name
   * for the choices, a volume count that no longer applies, and stock that the
   * triggers will now keep as the colours' sum. Its old count goes to the
   * ledger as a movement into the colours, so the books balance.
   */
  const head: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE books SET choice_name = ?2, volumes = NULL, updated_at = unixepoch() WHERE id = ?1`,
    ).bind(id, name),
  ];
  if (starting && book.stock) {
    head.push(
      env.DB.prepare(
        `INSERT INTO stock_ledger (book_id, delta, field, reason)
         VALUES (?1, ?2, 'stock', 'now counted per choice')`,
      ).bind(id, -book.stock),
      env.DB.prepare('UPDATE books SET stock = 0 WHERE id = ?1').bind(id),
    );
  }

  await env.DB.batch([...head, ...statements]);
  return done(touched);
};
