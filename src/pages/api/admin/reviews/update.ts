import type { APIRoute } from 'astro';
import { readForm } from '../../../../lib/request-body';
import { REPLY_MAX, cleanText, deleteReview, setReviewReply, setReviewStatus } from '../../../../lib/reviews';
import { forgetCatalogueVersion } from '../../../../lib/read-cache';

export const prerender = false;

/** Publish, hide, delete or reply to one review, from the portal. */
export const POST: APIRoute = async ({ request }) => {
  const form = await readForm(request);
  if (!form) return new Response('Bad request', { status: 400 });
  const id = Number.parseInt(String(form.get('id') ?? ''), 10);
  if (!Number.isInteger(id)) return new Response('Bad request', { status: 400 });

  const action = String(form.get('action') ?? '');
  if (action === 'publish') await setReviewStatus(id, 'published');
  else if (action === 'hide') await setReviewStatus(id, 'hidden');
  else if (action === 'delete') await deleteReview(id);
  else if (action === 'reply') await setReviewReply(id, cleanText(form.get('reply'), REPLY_MAX));
  else return new Response('Bad request', { status: 400 });

  // Ratings show on cached catalogue pages; this instance sees the change now.
  forgetCatalogueVersion();
  const view = String(form.get('view') ?? '');
  return new Response(null, {
    status: 302,
    headers: { Location: `/admin/reviews?done=${action}${view ? `&view=${encodeURIComponent(view)}` : ''}#r${id}` },
  });
};
