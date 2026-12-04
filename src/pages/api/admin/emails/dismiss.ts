import type { APIRoute } from 'astro';
import { dismissFailed } from '../../../../lib/email';
import { forgetWarningInput } from '../../../../lib/portal-status';
import { readForm } from '../../../../lib/request-body';

export const prerender = false;

/** A kept email the owner has dealt with another way, or that no longer applies. */
export const POST: APIRoute = async ({ request, url }) => {
  const origin = request.headers.get('origin');
  if (origin && origin !== url.origin) return new Response(null, { status: 403 });
  const form = await readForm(request);
  if (!form) return new Response('Bad request', { status: 400 });
  const id = Number(form.get('id'));
  if (!Number.isSafeInteger(id) || id <= 0) return new Response('Bad request', { status: 400 });
  const done = await dismissFailed(id);
  forgetWarningInput();
  return new Response(null, {
    status: 302,
    headers: { Location: `/admin/settings?s=health&${done ? 'mail_dismissed=1' : 'mail_gone=1'}#failed-emails` },
  });
};
