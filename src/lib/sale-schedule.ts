/**
 * Sales that start and end on their own dates (sales.starts_at / ends_at,
 * migration 0071), run by the quarter-hourly sweep.
 *
 * The same two steps the owner's buttons take (src/pages/api/admin/sales):
 * a live sale past its end is ended; a draft whose start has come goes live,
 * but only when no other sale is running and it has at least one book a
 * customer can buy. One live sale at a time is the database's rule
 * (idx_sales_one_live), so a scheduled sale never pushes a running one off.
 *
 * The site caches the live sale for a minute, so a change here shows within
 * a quarter-hour and a minute of its time.
 */
export interface SaleSchedule {
  ended: number;
  started: number;
}

export async function runSaleSchedule(db: D1Database): Promise<SaleSchedule> {
  const ended = await db
    .prepare(
      `UPDATE sales SET status = 'ended', ended_at = unixepoch()
        WHERE status = 'live' AND ends_at IS NOT NULL AND ends_at <= unixepoch()`,
    )
    .run();

  const started = await db
    .prepare(
      `UPDATE sales SET status = 'live', started_at = unixepoch(), ended_at = NULL
        WHERE id = (
          SELECT s.id FROM sales s
           WHERE s.status = 'draft'
             AND s.starts_at IS NOT NULL AND s.starts_at <= unixepoch()
             AND (s.ends_at IS NULL OR s.ends_at > unixepoch())
             AND EXISTS (SELECT 1 FROM sale_items si JOIN books b ON b.id = si.book_id
                          WHERE si.sale_id = s.id AND b.status = 'live' AND b.deleted_at IS NULL)
           ORDER BY s.starts_at, s.id LIMIT 1)
          AND NOT EXISTS (SELECT 1 FROM sales WHERE status = 'live')`,
    )
    .run();

  return { ended: ended.meta.changes ?? 0, started: started.meta.changes ?? 0 };
}
