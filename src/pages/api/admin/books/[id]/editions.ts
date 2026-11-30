import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { forgetHomeRows } from '../../../../../lib/db';
import { readForm } from '../../../../../lib/request-body';
import { MAX_CHOICE_NAME, MAX_LABEL } from '../../../../../lib/choices';

export const prerender = false;

/**
 * Linking other editions of the same book: the A4 Mushaf and the A5.
 *
 * They stay separate listings - different prices, different stock, colours of
 * their own - and each shows the others as one more row of its picker, "Size:
 * A4 · A5", which takes the customer to that listing. A group is every listing
 * sharing an `edition_group`; the name of what differs ("Size") is the same on
 * all of them and each has its own value of it ("A4").
 *
 * Two actions:
 *
 *   - `save`    this listing's label and the group's name, and optionally a
 *               listing to link, given by its address or slug, with its label;
 *   - `unlink`  take this listing out of its group.
 */

const clean = (v: FormDataEntryValue | null, max: number) =>
  String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max);

/** A slug from whatever was pasted: a slug, a /book/ path or a full address. */
function slugFrom(raw: string): string {
  const text = raw.trim();
  const match = text.match(/\/book\/([^/?#\s]+)/);
  return decodeURIComponent(match ? match[1] : text).replace(/^\/+|\/+$/g, '');
}

export const POST: APIRoute = async ({ params, request }) => {
  const id = Number.parseInt(params.id ?? '', 10);
  if (!Number.isInteger(id)) return new Response('Bad request', { status: 400 });

  const book = await env.DB.prepare(
    `SELECT id, edition_group, set_part FROM books WHERE id = ? AND deleted_at IS NULL`,
  )
    .bind(id)
    .first<{ id: number; edition_group: number | null; set_part: number }>();
  if (!book) return new Response('No such listing', { status: 404 });

  const form = await readForm(request);
  if (!form) return new Response('Bad request', { status: 400 });
  const back = `/admin/books/${id}`;
  const fail = (why: string) =>
    new Response(null, { status: 302, headers: { Location: `${back}?e=${why}#s-editions` } });
  const done = () => {
    forgetHomeRows();
    return new Response(null, { status: 302, headers: { Location: `${back}?saved=1#s-editions` } });
  };

  // A part or a colour is not a listing of its own and has no editions.
  if (book.set_part) return fail('editionpart');

  const action = String(form.get('action') ?? '');

  if (action === 'unlink') {
    if (!book.edition_group) return done();
    const group = book.edition_group;
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE books SET edition_group = NULL, edition_name = NULL, edition_label = NULL,
                          updated_at = unixepoch() WHERE id = ?`,
      ).bind(id),
      /* A group of one is not a group: the last listing left is unlinked too. */
      env.DB.prepare(
        `UPDATE books SET edition_group = NULL, edition_name = NULL, edition_label = NULL,
                          updated_at = unixepoch()
          WHERE edition_group = ?1
            AND (SELECT COUNT(*) FROM books WHERE edition_group = ?1) = 1`,
      ).bind(group),
    ]);
    return done();
  }

  if (action !== 'save') return fail('badaction');

  const name = clean(form.get('edition_name'), MAX_CHOICE_NAME);
  const label = clean(form.get('edition_label'), MAX_LABEL);
  const linkRaw = clean(form.get('link'), 300);
  const linkLabel = clean(form.get('link_label'), MAX_LABEL);

  // Refused rather than guessed: an edition with no label is a blank chip.
  if (!name || !label) return fail('editionhalf');

  let other: { id: number; edition_group: number | null } | null = null;
  if (linkRaw) {
    if (!linkLabel) return fail('editionhalf');
    other = await env.DB.prepare(
      `SELECT id, edition_group FROM books
        WHERE slug = ? AND deleted_at IS NULL AND set_part = 0 AND shipment_id IS NULL`,
    )
      .bind(slugFrom(linkRaw))
      .first<{ id: number; edition_group: number | null }>();
    if (!other) return fail('editionnotfound');
    if (other.id === id) return fail('editionself');
  } else if (!book.edition_group) {
    // Nothing to link and no group yet: a label on its own links nothing.
    return fail('editionnolink');
  }

  /*
   * One group, whichever side already had one. Linking a listing that is in
   * another group brings that whole group along, so A4 ↔ A5 and A5 ↔ Pocket
   * become one row of three rather than two rows that disagree.
   */
  const group = book.edition_group ?? other?.edition_group ?? id;
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE books SET edition_group = ?2, edition_label = ?3, updated_at = unixepoch()
        WHERE id = ?1`,
    ).bind(id, group, label),
  ];
  if (other) {
    if (other.edition_group && other.edition_group !== group) {
      statements.push(
        env.DB.prepare('UPDATE books SET edition_group = ?2 WHERE edition_group = ?1').bind(
          other.edition_group,
          group,
        ),
      );
    }
    statements.push(
      env.DB.prepare(
        `UPDATE books SET edition_group = ?2, edition_label = ?3, updated_at = unixepoch()
          WHERE id = ?1`,
      ).bind(other.id, group, linkLabel),
    );
  }
  // The name of what differs is the group's, so it is written to all of them.
  statements.push(
    env.DB.prepare('UPDATE books SET edition_name = ?2 WHERE edition_group = ?1').bind(group, name),
  );
  await env.DB.batch(statements);
  return done();
};
