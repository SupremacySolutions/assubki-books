import type { APIRoute } from 'astro';
import { getOrderByRef } from '../../../../../lib/admin-db';
import { buildQuery } from '../../../../../lib/format';
import { markNoReplyNeeded } from '../../../../../lib/messages';
import { readForm } from '../../../../../lib/request-body';

export const prerender = false;

export const POST: APIRoute = async ({ params, request }) => {
  const form = await readForm(request);
  const through = Number(form?.get('through'));
  if (!form || !Number.isSafeInteger(through) || through < 1) {
    return new Response('Bad request', { status: 400 });
  }

  const order = await getOrderByRef(params.ref ?? '');
  if (!order) return new Response('No such order', { status: 404 });

  const dismissed = await markNoReplyNeeded(order.id, through);
  /* From the order page, back to the order. */
  if (form.get('from') === 'order') {
    return new Response(null, {
      status: 303,
      headers: { Location: `/admin/orders/${order.ref}${dismissed ? '?noreply=1' : '?stale=1'}#thread` },
    });
  }
  const view = form.get('view');
  const query = buildQuery({
    view: view === 'open' || view === 'all' ? view : null,
    q: String(form.get('q') ?? '').trim().slice(0, 40) || null,
    open: dismissed ? null : order.ref,
    stale: dismissed ? null : '1',
  });

  return new Response(null, { status: 303, headers: { Location: `/admin/messages${query}` } });
};
