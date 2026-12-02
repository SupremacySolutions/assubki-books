import type { APIRoute } from 'astro';
import { notifyReviewInvite } from '../../../../lib/notify';
import { INVITE_BATCH, claimToAsk, inviteFailed } from '../../../../lib/reviews';

export const prerender = false;

/**
 * "Ask past customers": one batch of finished orders that were never asked.
 *
 * Pressed by the owner, never on a timer, and a batch at a time so a busy
 * afternoon cannot spend the day's email allowance on review requests.
 *
 * The batch is claimed before anything is sent (claimToAsk), so a double press
 * or a second tab cannot message the same customers twice. A request that
 * does not go is handed back for the next press, and after two failed tries
 * the order is set aside and reported instead of retried for ever.
 */
export const POST: APIRoute = async ({ request }) => {
  const origin = new URL(request.url).origin;
  const batch = await claimToAsk(INVITE_BATCH);
  let sent = 0;
  let failed = 0;
  for (const o of batch) {
    const ok = o.titles.length
      ? await notifyReviewInvite({
          ref: o.ref,
          token: o.access_token,
          name: o.customer_name,
          email: o.email,
          telegramChatId: o.telegram_chat_id,
          titles: o.titles.slice(0, 4),
          origin,
        }).catch(() => false)
      : false;
    if (ok) sent++;
    else {
      failed++;
      await inviteFailed(o.id);
    }
  }
  return new Response(null, {
    status: 302,
    headers: { Location: `/admin/reviews?sent=${sent}&failed=${failed}#ask` },
  });
};
