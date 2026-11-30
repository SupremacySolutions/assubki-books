import type { APIRoute } from 'astro';
import { syncChannelSoon } from '../../../../lib/publish';
import { env } from 'cloudflare:workers';
import { setStock } from '../../../../lib/admin-db';
import { canonicalPublisher, forgetCategoryCounts, forgetHomeRows } from '../../../../lib/db';
import { tellWaiting } from '../../../../lib/stock-alerts';
import { validIsbn, normaliseIsbn } from '../../../../lib/isbn-search';
import { captionToStore } from '../../../../lib/channel-caption';
import { readForm } from '../../../../lib/request-body';
import { cleanArabicField } from '../../../../lib/arabic';
import { plainTextToHtml as toHtml } from '../../../../lib/format';
import { validateOffers, sortOffers, type Offer, type OfferKind } from '../../../../lib/multibuy';

export const prerender = false;

function slugify(str: string): string {
  return str
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[؀-ۿݐ-ݿﭐ-﻿]/g, '')
    .toLowerCase()
    .replace(/['']/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 70)
    .replace(/-+$/, '');
}

async function uniqueSlug(base: string, excludeId: number | null): Promise<string> {
  let candidate = base || 'listing';
  for (let n = 1; n < 60; n++) {
    const clash = await env.DB.prepare(
      'SELECT id FROM books WHERE slug = ? AND (?2 IS NULL OR id != ?2)',
    )
      .bind(candidate, excludeId)
      .first<{ id: number }>();
    if (!clash) return candidate;
    candidate = `${base}-${n + 1}`;
  }
  return `${base}-${Date.now()}`;
}

export const POST: APIRoute = async ({ request, locals }) => {
  const form = await readForm(request);
  if (!form) return new Response('Bad request', { status: 400 });

  const idRaw = String(form.get('id') ?? '').trim();
  const id = idRaw ? Number.parseInt(idRaw, 10) : null;

  const title = String(form.get('title') ?? '').trim();
  /*
   * Arabic and Urdu fields are cleaned on the way in - composed, tatweel and
   * stray leading marks taken out - because both broke the search once they
   * were stored. See `cleanArabicField`.
   */
  const native = (name: string) => cleanArabicField(String(form.get(name) ?? '')) || null;
  const titleAr = native('title_ar');
  /*
   * The Urdu title, on the same terms as the Arabic one: optional, and blank
   * means absent rather than empty. Which one is filled is also what decides
   * the book's language - the database works that out from these two, so there
   * is no third field here to keep in step with them.
   */
  const titleUr = native('title_ur');
  /*
   * The channel post, when the owner has taken it over.
   *
   * Blank means he has not, and the shop goes on writing it - which is also
   * how he hands it back: empty the box and the post starts tracking the
   * price and the stock again. Capped at Telegram's own caption limit, so a
   * post that is too long is refused here where it can be seen rather than by
   * the API where it reads as the channel being broken.
   */
  /*
   * The channel post belongs to the channel form, not this one.
   *
   * `has` rather than a value, and it decides whether the column is written at
   * all. Saving a listing does not carry the caption any more, and treating
   * that silence as an empty box would wipe a post the owner had written every
   * time he corrected a price. A new listing has no channel section to submit
   * one from, so this is null there and the shop writes the post, which is
   * what it does for every listing until he says otherwise.
   */
  const captionOffered = form.has('telegram_caption');
  const telegramCaption = captionOffered ? captionToStore(form) : null;
  const author = String(form.get('author') ?? '').trim() || null;
  /*
   * The author in Arabic script, which is how an Arabic search names them -
   * "الطحاوي", not "Imam Tahawi". Optional, shown on the page and indexed.
   * `has` rather than a value, like the channel post: a form that does not
   * carry the field leaves the stored name alone instead of blanking it.
   */
  const authorArOffered = form.has('author_ar');
  const authorAr = native('author_ar');
  /* Joins an existing spelling that differs only in capitals or spaces, so the
     catalogue's publisher list does not grow a second "Zam Zam". */
  const publisher = await canonicalPublisher(String(form.get('publisher') ?? ''), id);
  /*
   * Refused rather than corrected if it is not a real ISBN.
   *
   * A mistyped number is worse than an empty field: it matches the listing to
   * a different book in Google Shopping, where the shop's price then looks
   * wrong against somebody else's edition.
   */
  const isbnRaw = String(form.get('isbn') ?? '').trim();
  const isbn = isbnRaw ? (validIsbn(isbnRaw) ? normaliseIsbn(isbnRaw) : null) : null;
  if (isbnRaw && !isbn) {
    return new Response(null, {
      status: 302,
      headers: { Location: `/admin/books/${id ?? 'new'}?e=isbn` },
    });
  }
  // Null, not 1: "nobody has said" and "one volume" are different, and only
  // the first should leave the card silent.
  const volumesRaw = Math.round(Number(form.get('volumes')) || 0);
  const volumes = volumesRaw > 1 ? Math.min(volumesRaw, 200) : null;
  const description = toHtml(String(form.get('description') ?? ''));
  const pricePence = Math.max(0, Math.round((Number(form.get('price')) || 0) * 100));
  const stock = Math.max(0, Math.round(Number(form.get('stock')) || 0));
  const statusRaw = String(form.get('status') ?? 'live');
  const status = ['live', 'draft', 'archived'].includes(statusRaw) ? statusRaw : 'live';
  const categoryIds = form
    .getAll('categories')
    .map((v) => Number.parseInt(String(v), 10))
    .filter((n) => Number.isInteger(n));

  if (!title) return new Response('A title is required', { status: 400 });

  /*
   * Multi-buy offers, one row per `mb_kind` / `mb_qty` / `mb_price`.
   *
   * A row left completely blank is simply not an offer. A half-filled one is
   * refused, never completed with a guess - the same rule as the set parts,
   * because a filled-in price is a price on the shop front nobody chose.
   */
  const kinds = form.getAll('mb_kind').map(String);
  const qtys = form.getAll('mb_qty').map((v) => String(v).trim());
  const prices = form.getAll('mb_price').map((v) => String(v).trim());
  const offers: Offer[] = [];
  let offerProblem: string | null = null;
  for (let i = 0; i < Math.max(qtys.length, prices.length); i++) {
    const qtyRaw = qtys[i] ?? '';
    const priceRaw = (prices[i] ?? '').replace(/^£/, '');
    if (!qtyRaw && !priceRaw) continue;
    if (!qtyRaw || !priceRaw) {
      offerProblem = `Multi-buy offer ${i + 1} needs both a number of copies and a price. We will not guess one - fill it in or clear the row.`;
      break;
    }
    const kind: OfferKind = kinds[i] === 'from' ? 'from' : 'bundle';
    offers.push({
      kind,
      qty: Number(qtyRaw),
      pence: Math.round(Number(priceRaw) * 100),
    });
  }
  offerProblem ??= validateOffers(offers, pricePence);
  if (offerProblem) {
    return new Response(null, {
      status: 302,
      headers: {
        Location: `/admin/books/${id ?? 'new'}?e=multibuy&m=${encodeURIComponent(offerProblem)}`,
      },
    });
  }
  const multibuy = offers.length ? JSON.stringify(sortOffers(offers)) : null;

  let bookId = id;

  if (bookId) {
    /*
     * The one case where a slug changes.
     *
     * A slug is fixed at insert on purpose: Telegram has posted `/book/<slug>`
     * links, and a changed address breaks them. The exception is a row that
     * came off a shipment import, whose address is still the `sh12-4` the
     * importer assigned by arithmetic. Such a row has never been publicly
     * reachable - a shipment row has no product page and is not in the sitemap
     * - so nothing anywhere points at the old one.
     *
     * It happens here rather than at promotion because here is where the
     * English title is actually typed. Checked against the shape rather than
     * assumed, so an ordinary listing is never re-addressed.
     */
    const IMPORTED_SLUG = /^sh\d+-\d+$/;
    const current = await env.DB.prepare(
      'SELECT slug, choice_name, set_id, set_part FROM books WHERE id = ?',
    )
      .bind(bookId)
      .first<{ slug: string; choice_name: string | null; set_id: number | null; set_part: number }>();
    /*
     * A listing sold in choices has no stock of its own to edit - each colour
     * has its own, and the listing's figure is their sum, kept by trigger - and
     * no "books in the box" either: four colours are not four volumes.
     */
    const inChoices = Boolean(current?.choice_name);
    const newSlug = current && IMPORTED_SLUG.test(current.slug)
      ? await uniqueSlug(slugify(title), bookId)
      : null;

    // Stock goes through setStock so the change is written to the ledger, and
    // so it cannot be dropped below what open orders have already promised.
    await env.DB.prepare(
      `UPDATE books SET title = ?, title_ar = ?, title_ur = ?, author = ?, publisher = ?,
                        volumes = ?, description_html = ?, price_pence = ?, multibuy = ?,
                        status = ?, isbn = ?,
                        ${authorArOffered ? 'author_ar = ?,' : ''}
                        ${newSlug ? 'slug = ?,' : ''}
                        ${captionOffered ? 'telegram_caption = ?,' : ''}
                        updated_at = unixepoch()
        WHERE id = ?`,
    )
      .bind(title, titleAr, titleUr, author, publisher, inChoices ? null : volumes, description, pricePence,
            multibuy, status, isbn, ...(authorArOffered ? [authorAr] : []),
            ...(newSlug ? [newSlug] : []),
            ...(captionOffered ? [telegramCaption] : []), bookId)
      .run();

    /*
     * The listing's name and visibility, carried down to the rows sold under it.
     *
     * A choice's title is the listing's with its own name after it, because the
     * title is what an order snapshots; renaming the listing renames them. A
     * choice follows the listing's status, so taking the listing down takes its
     * colours with it - into draft rather than archive, because archived is
     * what a removed colour is, and putting the listing back must not revive
     * colours the owner deliberately withdrew.
     *
     * Set parts the builder named get the new title the same way. A part that
     * was a listing in its own right has no label and keeps its own title.
     */
    if (inChoices) {
      await env.DB.prepare(
        `UPDATE books SET title = substr(?1 || ' - ' || choice_label, 1, 300),
                          status = ?2, updated_at = unixepoch()
          WHERE choice_of = ?3 AND status <> 'archived' AND deleted_at IS NULL`,
      )
        .bind(title, status === 'live' ? 'live' : 'draft', bookId)
        .run();
    } else if (current?.set_id && !current.set_part) {
      await env.DB.prepare(
        `UPDATE books SET title = substr(?1 || ' - ' || choice_label, 1, 300), updated_at = unixepoch()
          WHERE set_id = ?2 AND id <> ?3 AND set_part = 1 AND choice_label IS NOT NULL`,
      )
        .bind(title, current.set_id, bookId)
        .run();
    }

    if (!inChoices) await setStock(bookId, stock, 'edited in portal');
    /* Anybody waiting is told once availability has settled - see stock-alerts. */
    await tellWaiting(bookId, new URL(request.url).origin);
    await syncChannelSoon(locals, new URL(request.url).origin, [bookId]);

  /*
   * The delivery. Floored at what customers have already claimed, the same way
   * stock is floored at what is reserved - lowering it below that would strand
   * people holding a promise the shop has withdrawn.
   */
  /*
   * Deliveries are not edited here.
   *
   * `incoming`, and the wording that describes when it lands, belong to the
   * shipment the copies are on: `shipments` carries its own `incoming_vague`
   * and `incoming_month` and copies them down to each listing it creates. This
   * route used to write all three for any listing, with no check that the book
   * was on a shipment - so saving an ordinary edit from the listing editor
   * could quietly lower a shipment's count to whatever customers had already
   * claimed. One owner for a number is the whole point.
   */
  } else {
    const slug = await uniqueSlug(slugify(title), null);
    const created = await env.DB.prepare(
      `INSERT INTO books (slug, title, title_ar, title_ur, author, author_ar, publisher, volumes,
                          description_html, price_pence, multibuy, stock, reserved, status, isbn,
                          telegram_caption)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?) RETURNING id`,
    )
      .bind(slug, title, titleAr, titleUr, author, authorAr, publisher, volumes, description,
            pricePence, multibuy, stock, status, isbn, telegramCaption)
      .first<{ id: number }>();
    bookId = created!.id;

    await env.DB.prepare(
      `INSERT INTO stock_ledger (book_id, delta, field, reason) VALUES (?, ?, 'stock', 'listing created')`,
    )
      .bind(bookId, stock)
      .run();
  }

  await env.DB.prepare('DELETE FROM book_categories WHERE book_id = ?').bind(bookId).run();
  if (categoryIds.length) {
    await env.DB.batch(
      categoryIds.map((cid) =>
        env.DB.prepare(
          'INSERT OR IGNORE INTO book_categories (book_id, category_id) VALUES (?, ?)',
        ).bind(bookId, cid),
      ),
    );
  }

  // The shelf counts are cached for a minute; the owner should see their own
  // change now rather than in a minute.
  forgetCategoryCounts();
  forgetHomeRows();

  return new Response(null, {
    status: 302,
    headers: { Location: `/admin/books/${bookId}?saved=1` },
  });
};
