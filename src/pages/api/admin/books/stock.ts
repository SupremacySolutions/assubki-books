import type { APIRoute } from 'astro';
import { syncChannelSoon } from '../../../../lib/publish';
import { setStock } from '../../../../lib/admin-db';
import { forgetHomeRows } from '../../../../lib/db';
import { tellWaiting } from '../../../../lib/stock-alerts';
import { readForm } from '../../../../lib/request-body';
import { env } from 'cloudflare:workers';

export const prerender = false;

/** The inline stock field on the listings page. */
export const POST: APIRoute = async ({ request, locals }) => {
  const form = await readForm(request);
  if (!form) return new Response('Bad request', { status: 400 });
  const id = Number.parseInt(String(form.get('id') ?? ''), 10);
  const stock = Number.parseInt(String(form.get('stock') ?? ''), 10);

  if (!Number.isInteger(id) || !Number.isInteger(stock) || stock < 0) {
    return new Response('Bad request', { status: 400 });
  }

  /*
   * A listing in choices has no stock of its own to set: the figure is the
   * colours' total, kept by trigger, and writing it would be overwritten on the
   * next sale. Each colour is counted on the listing's page.
   */
  const row = await env.DB.prepare('SELECT choice_name FROM books WHERE id = ?')
    .bind(id)
    .first<{ choice_name: string | null }>();
  if (row?.choice_name) {
    return new Response(null, { status: 302, headers: { Location: `/admin/books/${id}?e=perchoice#s-selling` } });
  }

  await setStock(id, stock, 'quick edit in portal');
  forgetHomeRows();

  /*
   * Anybody who asked to be told is told now, at the end, when availability
   * has settled - a delivery raises stock and then hands copies to the people
   * who reserved them, so a check half way through would announce copies that
   * were already spoken for.
   */
  await tellWaiting(id, new URL(request.url).origin);
  await syncChannelSoon(locals, new URL(request.url).origin, [id]);

  const referer = request.headers.get('Referer');
  const back = referer && referer.includes('/admin/books') ? referer : '/admin/books';
  return new Response(null, { status: 302, headers: { Location: back } });
};
