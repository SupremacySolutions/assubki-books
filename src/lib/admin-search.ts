import { env } from 'cloudflare:workers';
import { ftsQuery } from './search-query';
import { portalLabel } from './order-status';

/**
 * The portal's one search box: orders, listings and customers.
 *
 * Listings are matched exactly as the shop matches them (`ftsQuery`, with its
 * Arabic folding), so a title the shop can find is never missing here. Orders
 * match on reference, name, email or the digits of a phone number. Customers
 * are the distinct email addresses behind the matching orders, each opening
 * the orders list filtered to them.
 */
export interface SearchHit {
  kind: 'order' | 'book' | 'customer';
  title: string;
  detail: string;
  href: string;
}

const LIMIT = 8;

export async function adminSearch(raw: string, limit = LIMIT): Promise<SearchHit[]> {
  const q = raw.trim().slice(0, 80);
  if (!q) return [];
  const like = `%${q.replace(/[%_]/g, ' ')}%`;
  const digits = q.replace(/\D/g, '');
  const match = ftsQuery(q);
  const isbn = q.replace(/[\s-]/g, '');

  const [orders, books] = await Promise.all([
    env.DB.prepare(
      `SELECT ref, customer_name, email, status, fulfilment, cash_payment,
              COALESCE(total_pence, subtotal_pence) AS pence
         FROM orders
        WHERE ref LIKE ?1 OR customer_name LIKE ?1 OR email LIKE ?1
           OR (length(?2) >= 6 AND replace(replace(replace(COALESCE(phone, ''), ' ', ''), '+', ''), '-', '') LIKE '%' || ?2 || '%')
        ORDER BY created_at DESC LIMIT ?3`,
    )
      .bind(like, digits, limit * 2)
      .all<{ ref: string; customer_name: string; email: string; status: string; fulfilment: string; cash_payment: number; pence: number }>(),
    env.DB.prepare(
      `SELECT b.id, b.title, b.title_ar, b.stock - b.reserved AS available, b.status
         FROM books b
        WHERE b.deleted_at IS NULL AND b.shipment_id IS NULL AND b.set_part = 0
          AND (${match ? 'b.id IN (SELECT rowid FROM books_fts WHERE books_fts MATCH ?1) OR' : ''}
               b.isbn = ?2 OR b.title LIKE ?3)
        ORDER BY b.status = 'live' DESC, b.updated_at DESC
        LIMIT ?4`,
    )
      .bind(match ?? '', isbn, like, limit)
      .all<{ id: number; title: string; title_ar: string | null; available: number; status: string }>(),
  ]);

  const hits: SearchHit[] = [];
  for (const o of orders.results.slice(0, limit)) {
    hits.push({
      kind: 'order',
      title: `${o.customer_name} · ${o.ref}`,
      detail: `${portalLabel(o.status, o.fulfilment, Boolean(o.cash_payment))} · £${(o.pence / 100).toFixed(2)}`,
      href: `/admin/orders/${encodeURIComponent(o.ref)}`,
    });
  }
  for (const b of books.results) {
    hits.push({
      kind: 'book',
      title: b.title,
      detail: [b.title_ar, b.status === 'live' ? `${Math.max(0, b.available)} in stock` : b.status].filter(Boolean).join(' · '),
      href: `/admin/books/${b.id}`,
    });
  }
  const seen = new Set<string>();
  for (const o of orders.results) {
    const email = o.email.toLowerCase();
    if (seen.has(email) || seen.size >= 3) continue;
    seen.add(email);
    hits.push({
      kind: 'customer',
      title: o.customer_name,
      detail: o.email,
      href: `/admin/orders?q=${encodeURIComponent(o.email)}`,
    });
  }
  return hits;
}
