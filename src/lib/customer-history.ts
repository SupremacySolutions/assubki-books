import { env } from 'cloudflare:workers';

/** The number of orders this customer had placed by the order being viewed. */
export async function customerOrderCount(email: string, throughOrderId: number): Promise<number> {
  const row = await env.DB.prepare(
    'SELECT COUNT(*) AS n FROM orders WHERE email = ? COLLATE NOCASE AND id <= ?',
  ).bind(email, throughOrderId).first<{ n: number }>();
  return row?.n ?? 0;
}
