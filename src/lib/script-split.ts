/**
 * Arabic and English searches, told apart by their letters.
 *
 * The November baseline: Arabic searches rank on the first page about as well
 * as English ones but are clicked a fifth as often (1.6% against 7.8%), which
 * is a titles-and-snippets problem worth watching on its own line. Pure, so
 * `npm run test:portal` checks it.
 */
export const isArabicQuery = (q: string): boolean => /[؀-ۿݐ-ݿ]/.test(q);

export interface Totals { clicks: number; impressions: number }

export function splitByScript(rows: { query: string; clicks: number; impressions: number }[]): { english: Totals; arabic: Totals } {
  const out = { english: { clicks: 0, impressions: 0 }, arabic: { clicks: 0, impressions: 0 } };
  for (const r of rows) {
    const side = isArabicQuery(r.query) ? out.arabic : out.english;
    side.clicks += Number(r.clicks) || 0;
    side.impressions += Number(r.impressions) || 0;
  }
  return out;
}

/** Clicks over impressions, as a fraction; 0 when nothing was shown. */
export const rate = (t: Totals): number => (t.impressions > 0 ? t.clicks / t.impressions : 0);
