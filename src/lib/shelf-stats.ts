import { env } from 'cloudflare:workers';
import { NOT_A_PART, NOT_DELETED } from './db';

interface ShelfStats {
  live: number;
  out: number;
  soldPence: number;
}

export async function shelfStats(days = 30): Promise<Map<number, ShelfStats>> {
  const from = Math.floor(Date.now() / 1000) - days * 86400;
  const [stock, sales] = await env.DB.batch([
    env.DB.prepare(
      `WITH RECURSIVE ancestry(id, shelf_id) AS (
         SELECT id, id FROM categories
         UNION ALL
         SELECT c.id, a.shelf_id FROM categories c JOIN ancestry a ON c.parent_id = a.id
       )
       SELECT a.shelf_id AS id,
              COUNT(DISTINCT CASE WHEN b.stock > b.reserved THEN b.id END) AS live,
              COUNT(DISTINCT CASE WHEN b.stock <= b.reserved THEN b.id END) AS out
         FROM book_categories bc
         JOIN ancestry a ON a.id = bc.category_id
         JOIN books b ON b.id = bc.book_id
        WHERE b.status = 'live' AND ${NOT_DELETED} AND ${NOT_A_PART}
        GROUP BY a.shelf_id`,
    ),
    // Match the dashboard's shelf attribution and paid/collected date.
    // A book on several shelves contributes each sale to just one top shelf.
    env.DB.prepare(
      `SELECT top.id, SUM(oi.price_pence_snapshot * oi.qty) AS soldPence
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         JOIN categories top ON top.id = (
           SELECT t.id
             FROM book_categories bc
             JOIN categories c ON c.id = bc.category_id
             JOIN categories t ON t.parent_id IS NULL
              AND t.path = CASE WHEN instr(c.path, '/') > 0
                                THEN substr(c.path, 1, instr(c.path, '/') - 1)
                                ELSE c.path END
            WHERE bc.book_id = oi.book_id
            ORDER BY t.sort, t.id
            LIMIT 1
         )
        WHERE o.status IN ('paid','dispatched','completed')
          AND COALESCE(o.paid_at, o.completed_at, o.dispatched_at, o.created_at) > ?
        GROUP BY top.id`,
    ).bind(from),
  ]);

  const stats = new Map(
    (stock.results as { id: number; live: number; out: number }[]).map(
      ({ id, live, out }) => [id, { live, out, soldPence: 0 }],
    ),
  );
  for (const { id, soldPence } of sales.results as { id: number; soldPence: number }[]) {
    stats.set(id, { live: 0, out: 0, ...stats.get(id), soldPence });
  }
  return stats;
}
