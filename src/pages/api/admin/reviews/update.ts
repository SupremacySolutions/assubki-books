import type { APIRoute } from 'astro';
import { readForm } from '../../../../lib/request-body';
import { REPLY_MAX, cleanText, deleteReview, setReviewReply, setReviewStatus } from '../../../../lib/reviews';
import { deleteShopReview, setShopReviewReply, setShopReviewStatus } from '../../../../lib/shop-reviews';
import { forgetCatalogueVersion } from '../../../../lib/read-cache';

export const prerender = false;

/**
 * Publish, hide, delete or reply to one review, from the portal - an order's
 * review of the shop (with its book stars), or a single book review.
 */
export const POST: APIRoute = async ({ request }) => {
  const form = await readForm(request);
  if (!form) return new Response('Bad request', { status: 400 });
  const id = Number.parseInt(String(form.get('id') ?? ''), 10);
  if (!Number.isInteger(id)) return new Response('Bad request', { status: 400 });

  const shop = String(form.get('kind') ?? 'shop') !== 'book';
  const action = String(form.get('action') ?? '');
  const status = action === 'publish' ? 'published' : action === 'hide' ? 'hidden' : null;
  if (status) await (shop ? setShopReviewStatus(id, status) : setReviewStatus(id, status));
  else if (action === 'delete') await (shop ? deleteShopReview(id) : deleteReview(id));
  else if (action === 'reply') {
    const reply = cleanText(form.get('reply'), REPLY_MAX);
    await (shop ? setShopReviewReply(id, reply) : setReviewReply(id, reply));
  } else return new Response('Bad request', { status: 400 });

  // Book stars show on cached catalogue pages; this instance sees the change now.
  forgetCatalogueVersion();
  const view = String(form.get('view') ?? '');
  return new Response(null, {
    status: 302,
    headers: { Location: `/admin/reviews?done=${action}${view && view !== 'all' ? `&view=${encodeURIComponent(view)}` : ''}#${shop ? 's' : 'r'}${id}` },
  });
};
