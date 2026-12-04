import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { readForm } from '../../../../../lib/request-body';
import { SPARE_ROW } from '../../../../../lib/shipments';

export const prerender = false;

/**
 * A shipment's leftovers, handed over to the ordinary listing screen.
 *
 * This used to ask for an English title here and publish the book on the spot,
 * which left the job split across two screens: half of it - the title - typed
 * on the shipment, and the other half, the photos and the description without
 * which the listing is not fit to show anybody, only reachable by going to
 * Listings afterwards and finding the row again.
 *
 * So it does the one thing that has to happen here and nothing else: the book
 * leaves the shipment, keeping the copies nobody claimed, and stays a draft.
 * The owner lands on its listing page and finishes it there - English title,
 * cover, description - and publishes when it is actually ready.
 *
 * `shipment_id` is what kept the row out of Listings and off `/book`, so
 * clearing it is what lets the listing exist at all; it is also what stops the
 * arrival logic touching the row again. It stays `draft`, so nothing is
 * publicly reachable in the meantime - and the slug it was imported with is
 * replaced when a real title is saved, in `books/save.ts`.
 *
 * It takes a selection rather than a single book, because a box of three
 * hundred titles leaves spare copies on dozens of them and a button per row
 * meant a page of dozens of buttons. One book still lands on its listing page,
 * which is the point of the whole route; several cannot, so they are detached
 * together and the owner is told once where they went.
 */
export const POST: APIRoute = async ({ params, request }) => {
  const shipmentId = Number.parseInt(params.id ?? '', 10);
  const form = await readForm(request);
  if (!form) return new Response('Bad request', { status: 400 });
  if (!Number.isInteger(shipmentId)) return new Response('Bad request', { status: 400 });

  const back = (query: string) =>
    new Response(null, {
      status: 302,
      headers: { Location: `/admin/shipments/${shipmentId}${query}` },
    });

  /*
   * "Every spare title" as well as a ticked selection.
   *
   * A box of 185 titles is eight pages of twenty-five, and ticking each page
   * in turn is not a job anybody finishes. The ids are read here rather than
   * posted, so the button cannot carry a stale list; the UPDATE below still
   * re-checks every row.
   */
  const everySpare = form.get('all') === '1';
  const ids = everySpare
    ? (
        await env.DB.prepare(
          `SELECT id FROM books WHERE shipment_id = ? AND ${SPARE_ROW}
            ORDER BY shipment_sort, id LIMIT 200`,
        )
          .bind(shipmentId)
          .all<{ id: number }>()
      ).results.map((r) => r.id)
    : [
        ...new Set(
          form
            .getAll('book')
            .map((v) => Number.parseInt(String(v), 10))
            .filter((n) => Number.isSafeInteger(n) && n > 0),
        ),
      ].slice(0, 200);

  if (!ids.length) {
    if (everySpare) return back('?e=' + encodeURIComponent('There are no spare copies left to list'));
    return new Response('Bad request', { status: 400 });
  }

  /*
   * One book keeps its own refusals, because there is a person looking at one
   * row and a specific reason it cannot move. A selection cannot say six
   * different things at once, so it reports what moved and what did not.
   */
  if (ids.length === 1 && !everySpare) {
    const book = await env.DB.prepare(
      'SELECT id, stock, reserved, incoming FROM books WHERE id = ? AND shipment_id = ?',
    )
      .bind(ids[0], shipmentId)
      .first<{ id: number; stock: number; reserved: number; incoming: number }>();
    if (!book) return new Response('No such book on this shipment', { status: 404 });
    if (book.incoming > 0)
      return back(
        '?e=' +
          encodeURIComponent('Receive the remaining copies before moving this title to listings.'),
      );
    if (book.stock - book.reserved <= 0)
      return back(
        '?e=' + encodeURIComponent('every copy of that is spoken for, so there is nothing to list'),
      );
  }

  const updated = await env.DB.prepare(
    `UPDATE books SET shipment_id = NULL, updated_at = unixepoch()
      WHERE id IN (SELECT value FROM json_each(?1))
        AND shipment_id = ?2 AND incoming = 0 AND stock > reserved
        /*
         * Any shipment that has had a delivery, not only an 'arrived' one.
         *
         * A shipment stays open until nothing is still expected, so a part-load
         * left every copy that did come stuck: unsellable on the shipment and
         * unmovable off it, for as long as one title was outstanding. The row's
         * own "incoming = 0" is the real test - nothing more of this title is
         * coming - and "stock > reserved" means some of it is actually here.
         */
        AND EXISTS (SELECT 1 FROM shipments
                     WHERE id = books.shipment_id
                       AND (status IN ('arrived','closed')
                            OR (status = 'open' AND delivery_version > 0)))
      RETURNING id`,
  )
    .bind(JSON.stringify(ids), shipmentId)
    .all<{ id: number }>();

  /* Counted from the rows themselves. `meta.changes` also counts what the
     books triggers touched (the search index), and reported 6 titles moved
     when 3 had been. */
  const moved = updated.results.length;
  if (!moved)
    return back('?e=' + encodeURIComponent('This shipment changed. Reload and try again.'));

  /*
   * Straight to the listing, with a note saying what it still needs and a way
   * back to the shipment - the owner is usually working down a list of them.
   */
  if (ids.length === 1 && !everySpare) {
    return new Response(null, {
      status: 302,
      headers: { Location: `/admin/books/${ids[0]}?from_shipment=${shipmentId}` },
    });
  }
  return back(`?promoted=${moved}&asked=${ids.length}`);
};
