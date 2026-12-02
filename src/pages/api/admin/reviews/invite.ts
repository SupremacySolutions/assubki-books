import type { APIRoute } from 'astro';
import { notifyReviewInvite } from '../../../../lib/notify';
import { INVITE_BATCH, markAsked, nextToAsk } from '../../../../lib/reviews';

export const prerender = false;

/**
 * "Ask past customers": one batch of finished orders that were never asked.
 *
 * Pressed by the owner, never on a timer, and a batch at a time so a busy
 * afternoon cannot spend the day's email allowance on review requests. An
 * order is marked asked only when something was actually accepted, so a
 * failed send is tried again on the next press.
 */
export const POST: APIRoute = async ({ request }) => {
  const origin = new URL(request.url).origin;
  const batch = await nextToAsk(INVITE_BATCH);
  let asked = 0;
  for (const o of batch) {
    const titles = (o.titles ?? '').split('\u001e').filter(Boolean).slice(0, 4);
    if (!titles.length) continue;
    const sent = await notifyReviewInvite({
      ref: o.ref,
      token: o.access_token,
      name: o.customer_name,
      email: o.email,
      telegramChatId: o.telegram_chat_id,
      titles,
      origin,
    });
    if (sent) {
      await markAsked(o.id);
      asked++;
    }
  }
  const failed = batch.length - asked;
  return new Response(null, {
    status: 302,
    headers: { Location: `/admin/reviews?asked=${asked}${failed ? `&failed=${failed}` : ''}` },
  });
};
