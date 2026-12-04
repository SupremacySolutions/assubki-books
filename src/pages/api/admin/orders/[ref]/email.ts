import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { readForm } from '../../../../../lib/request-body';
import { checkEmail } from '../../../../../lib/validate';
import { forgetDashboard } from '../../../../../lib/dashboard';

export const prerender = false;

/**
 * Put a customer's email address right.
 *
 * On 4 December 2026 a customer typed "hormail.com": every email to him was
 * accepted and none arrived, and the address could only be changed in the
 * database. Now the owner corrects it on the order. Emails for this order
 * waiting in the box of emails that did not go are moved to the new address
 * too, so Resend sends them where they will arrive.
 *
 * Nothing is sent. Admin-only, guarded in src/middleware.ts.
 */
export const POST: APIRoute = async ({ params, request, url }) => {
  const origin = request.headers.get('origin');
  if (origin && origin !== url.origin) return new Response(null, { status: 403 });
  const ref = String(params.ref ?? '').toUpperCase();
  const form = await readForm(request);
  if (!form) return new Response('Bad request', { status: 400 });
  const email = String(form.get('email') ?? '').trim();

  const back = (query: string) =>
    new Response(null, {
      status: 302,
      headers: { Location: `/admin/orders/${encodeURIComponent(ref)}${query}` },
    });

  const before = await env.DB.prepare(`SELECT email FROM orders WHERE ref = ?`)
    .bind(ref)
    .first<{ email: string | null }>();
  if (!before) return new Response('No such order', { status: 404 });
  if (checkEmail(email)) return back('?e=bademail#customer-email');
  if ((before.email ?? '').trim().toLowerCase() === email.toLowerCase()) return back('?saved=email');

  await env.DB.batch([
    env.DB.prepare(`UPDATE orders SET email = ?, updated_at = unixepoch() WHERE ref = ?`).bind(email, ref),
    env.DB.prepare(
      `UPDATE email_failures SET to_addr = ?
        WHERE order_ref = ? AND resent_at IS NULL AND dismissed_at IS NULL`,
    ).bind(email, ref),
  ]);
  forgetDashboard();
  return back('?saved=email');
};
