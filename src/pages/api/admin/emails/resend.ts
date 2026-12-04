import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { resendFailed, type ResendResult } from '../../../../lib/email';
import { forgetWarningInput } from '../../../../lib/portal-status';
import { readForm } from '../../../../lib/request-body';

export const prerender = false;

/** At most this many per press of "Resend all": a Worker request is not a batch job. */
const PER_PRESS = 25;
/** Resend allows a few requests a second; this stays under it. */
const GAP_MS = 550;

/**
 * Sends kept emails again (Settings › Connections and health › Email).
 *
 * One (`id`) or every one still waiting (`all=1`), oldest first. "All" stops
 * at the first refusal for being over the limit, since every one after it
 * would be refused too and each refusal still costs a request.
 */
export const POST: APIRoute = async ({ request, url }) => {
  const origin = request.headers.get('origin');
  if (origin && origin !== url.origin) return new Response(null, { status: 403 });
  const form = await readForm(request);
  if (!form) return new Response('Bad request', { status: 400 });

  const back = (query: Record<string, string | number>) =>
    new Response(null, {
      status: 302,
      headers: {
        Location: `/admin/settings?${new URLSearchParams({ s: 'health', ...Object.fromEntries(Object.entries(query).map(([k, v]) => [k, String(v)])) })}#failed-emails`,
      },
    });

  let ids: number[];
  if (form.get('all') === '1') {
    /* Not for cancelled orders: those are for the owner to look at one by one. */
    const { results } = await env.DB.prepare(
      `SELECT f.id FROM email_failures f LEFT JOIN orders o ON o.ref = f.order_ref
        WHERE f.resent_at IS NULL AND f.dismissed_at IS NULL AND f.lease_until <= unixepoch()
          -- Refusals only. A delay may yet arrive, and a bounce goes back to
          -- the same address until it is put right: those are resent one at
          -- a time, knowingly.
          AND f.kind = 'refused'
          AND COALESCE(o.status, '') <> 'cancelled'
        ORDER BY f.failed_at, f.id LIMIT ?`,
    )
      .bind(PER_PRESS)
      .all<{ id: number }>();
    ids = results.map((r) => r.id);
  } else {
    const id = Number(form.get('id'));
    if (!Number.isSafeInteger(id) || id <= 0) return new Response('Bad request', { status: 400 });
    ids = [id];
  }
  if (ids.length === 0) return back({ mail_sent: 0 });

  const tally: Record<ResendResult, number> = { sent: 0, failed: 0, over_limit: 0, gone: 0, busy: 0 };
  for (const [i, id] of ids.entries()) {
    if (i > 0) await new Promise((r) => setTimeout(r, GAP_MS));
    const result = await resendFailed(id).catch((err) => {
      console.error('[admin] resend failed email', id, err);
      return 'failed' as const;
    });
    tally[result]++;
    if (result === 'over_limit') break;
  }
  forgetWarningInput();

  return back({
    mail_sent: tally.sent,
    ...(tally.failed ? { mail_failed: tally.failed } : {}),
    ...(tally.over_limit ? { mail_limit: 1 } : {}),
    ...(tally.gone && ids.length === 1 ? { mail_gone: 1 } : {}),
    ...(tally.busy && ids.length === 1 ? { mail_busy: 1 } : {}),
  });
};
