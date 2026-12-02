import type { APIRoute } from 'astro';
import { getOrder } from '../../../lib/orders';
import { readForm } from '../../../lib/request-body';
import {
  BODY_MAX,
  NAME_MAX,
  cleanText,
  reviewableOrder,
  submitReview,
} from '../../../lib/reviews';

export const prerender = false;

/**
 * A customer reviewing a book from their own order.
 *
 * The same authority as the message box: the order's token, compared in
 * constant time by getOrder, so a wrong token looks exactly like a wrong
 * reference. A plain form post, so it works with scripts off; Astro's
 * checkOrigin refuses one sent from another site.
 */
export const POST: APIRoute = async ({ request }) => {
  const form = await readForm(request);
  if (!form) return new Response('Bad request', { status: 400 });

  const ref = String(form.get('ref') ?? '').trim();
  const token = String(form.get('t') ?? '');
  const order = await getOrder(ref, token);
  if (!order) return new Response('Not found', { status: 404 });

  const back = (query: string) =>
    new Response(null, {
      status: 302,
      headers: {
        Location: `/order?ref=${encodeURIComponent(ref)}&t=${encodeURIComponent(token)}${query}#reviews`,
      },
    });

  if (!reviewableOrder(order.status, order.fulfilment)) return back('&re=early');

  const bookId = Number.parseInt(String(form.get('book_id') ?? ''), 10);
  const rating = Number.parseInt(String(form.get('rating') ?? ''), 10);
  if (!Number.isInteger(bookId)) return new Response('Bad request', { status: 400 });
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return back(`&re=stars&rb=${bookId}`);

  const name = cleanText(form.get('name'), NAME_MAX).replace(/\n/g, ' ');
  if (!name) return back(`&re=name&rb=${bookId}`);
  const body = cleanText(form.get('body'), BODY_MAX);

  const result = await submitReview({ orderId: order.id, bookId, rating, body, name });
  if (result === 'not-on-order') return new Response('Bad request', { status: 400 });
  return back(`&reviewed=${bookId}`);
};
