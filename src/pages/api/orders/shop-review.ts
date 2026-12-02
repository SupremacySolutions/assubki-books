import type { APIRoute } from 'astro';
import { getOrder } from '../../../lib/orders';
import { readForm } from '../../../lib/request-body';
import { cleanText, reviewableOrder } from '../../../lib/reviews';
import { BODY_MAX, NAME_MAX, cleanTags, submitShopReview } from '../../../lib/shop-reviews';

export const prerender = false;

/**
 * A customer reviewing their order - the shop, not each book - from the
 * order's own page.
 *
 * The same authority as the message box: the order's token, compared in
 * constant time by getOrder. A plain form post, so it works with scripts off;
 * Astro's checkOrigin refuses one sent from another site.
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
      headers: { Location: `/order?ref=${encodeURIComponent(ref)}&t=${encodeURIComponent(token)}${query}#review` },
    });

  if (!reviewableOrder(order.status)) return back('&re=early');

  const rating = Number.parseInt(String(form.get('rating') ?? ''), 10);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return back('&re=stars');

  const anonymous = String(form.get('anonymous') ?? '0') === '1';
  const name = cleanText(form.get('name'), NAME_MAX).replace(/\n/g, ' ');
  if (!name && !anonymous) return back('&re=name');

  const tags = cleanTags(form.getAll('tag').map(String), rating);
  const body = cleanText(form.get('body'), BODY_MAX);

  // One star rating per book on the order, if they gave any. Anything not on
  // the order is ignored by the insert itself.
  const bookRatings: { bookId: number; rating: number }[] = [];
  for (const [key, value] of form.entries()) {
    const m = /^book_(\d+)$/.exec(key);
    const stars = Number.parseInt(String(value), 10);
    if (m && Number.isInteger(stars) && stars >= 1 && stars <= 5) bookRatings.push({ bookId: Number(m[1]), rating: stars });
  }

  const books = order.items.reduce((n, i) => n + i.qty, 0);
  await submitShopReview({
    orderId: order.id,
    rating,
    tags,
    body,
    name: name || 'Customer',
    anonymous,
    books,
    bookRatings: bookRatings.slice(0, 50),
  });
  return back('&reviewed=1');
};
