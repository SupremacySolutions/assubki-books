import type { APIRoute } from 'astro';
import { forgetRequestGroup, notifyRequestGroup } from '../../../../lib/book-requests';
import { groupKey } from '../../../../lib/request-groups';
import { readForm, readJson } from '../../../../lib/request-body';

export const prerender = false;

export const POST: APIRoute = async ({ request, url, redirect }) => {
  const json = request.headers.get('content-type')?.startsWith('application/json');
  const body = json ? await readJson(request) : null;
  const form = json ? null : await readForm(request);
  const rawKey = body?.key ?? form?.get('key');
  if (typeof rawKey !== 'string' || rawKey.length > 240 || !groupKey(rawKey)) {
    return new Response('Bad request', { status: 400 });
  }
  const key = groupKey(rawKey);

  if (form?.get('action') === 'forget') {
    const forgotten = await forgetRequestGroup(key);
    return redirect(`/admin/requests?forgotten=${forgotten}`, 303);
  }

  const bookId = Number(body?.bookId ?? form?.get('bookId'));
  if (!Number.isSafeInteger(bookId) || bookId < 1) return new Response('Choose a book', { status: 400 });
  const result = await notifyRequestGroup(key, bookId, url.origin);
  if (json) return Response.json(result ?? { error: 'The book is no longer in stock' }, { status: result ? 200 : 409 });
  return redirect(result
    ? `/admin/requests?sent=${result.sent}&failed=${result.failed}`
    : '/admin/requests?e=stock', 303);
};
