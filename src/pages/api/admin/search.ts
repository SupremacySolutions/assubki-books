import type { APIRoute } from 'astro';
import { adminSearch } from '../../../lib/admin-search';

export const prerender = false;

/**
 * The portal search box (⌘K). Signed-in only, which the middleware enforces
 * for everything under /api/admin.
 */
export const GET: APIRoute = async ({ url }) => {
  const q = url.searchParams.get('q') ?? '';
  const hits = await adminSearch(q);
  return new Response(JSON.stringify({ hits }), {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
};
