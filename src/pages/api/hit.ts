import type { APIRoute } from 'astro';
import { recordHit } from '../../lib/traffic';

export const prerender = false;

/**
 * One page view, from src/scripts/hit.ts. Always 204: a robot, the owner or a
 * malformed beacon is simply not counted, and nothing about the answer tells a
 * caller which.
 */
export const POST: APIRoute = async ({ request }) => {
  try {
    const text = (await request.text()).slice(0, 2000);
    await recordHit(request, JSON.parse(text || '{}'));
  } catch {
    /* counting is never worth an error */
  }
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
};
