import { env } from 'cloudflare:workers';
import { rate, splitByScript } from './script-split';

/**
 * "From Google search" on the dashboard: clicks, how often the shop was shown,
 * and English against Arabic.
 *
 * The sweeper pulls one day at a time from the Search Console API into
 * `search_console_daily` (Search Console lags about two days, so it asks for
 * three days ago), and the dashboard reads that copy. It needs two secrets on
 * both Workers: `GSC_SERVICE_ACCOUNT`, the JSON key of a Google service account
 * the owner has added to the property as a restricted user, and `GSC_SITE`,
 * the property (e.g. `sc-domain:assubkibooks.co.uk`). Without them nothing is
 * pulled and the panel simply does not appear.
 */

interface ServiceAccount {
  client_email: string;
  private_key: string;
}

const b64url = (bytes: ArrayBuffer | Uint8Array | string): string => {
  const data = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : new Uint8Array(bytes);
  let bin = '';
  for (const b of data) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

async function accessToken(account: ServiceAccount): Promise<string> {
  const pem = account.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(JSON.stringify({
    iss: account.client_email,
    scope: 'https://www.googleapis.com/auth/webmasters.readonly',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  }));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${head}.${claims}`));
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${head}.${claims}.${b64url(sig)}`,
    }),
  });
  if (!res.ok) throw new Error(`google token ${res.status}`);
  return ((await res.json()) as { access_token: string }).access_token;
}

/** Pulls one day into D1. Returns rows stored, or null when not configured. */
export async function pullSearchConsole(
  db: D1Database,
  secrets: { GSC_SERVICE_ACCOUNT?: string; GSC_SITE?: string },
  day: string,
): Promise<number | null> {
  if (!secrets.GSC_SERVICE_ACCOUNT || !secrets.GSC_SITE) return null;
  const token = await accessToken(JSON.parse(secrets.GSC_SERVICE_ACCOUNT) as ServiceAccount);
  const res = await fetch(
    `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(secrets.GSC_SITE)}/searchAnalytics/query`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ startDate: day, endDate: day, dimensions: ['query'], rowLimit: 1000 }),
    },
  );
  if (!res.ok) throw new Error(`search console ${res.status}`);
  const rows = ((await res.json()) as { rows?: { keys: string[]; clicks: number; impressions: number; position: number }[] }).rows ?? [];
  const stmts = rows.map((r) =>
    db.prepare(
      `INSERT INTO search_console_daily (day, query, clicks, impressions, position) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(day, query) DO UPDATE SET clicks = excluded.clicks, impressions = excluded.impressions, position = excluded.position`,
    ).bind(day, r.keys[0].slice(0, 300), Math.round(r.clicks), Math.round(r.impressions), r.position),
  );
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  return rows.length;
}

export interface SearchConsoleSummary {
  clicks: number;
  impressions: number;
  ctr: number;
  englishCtr: number;
  arabicCtr: number;
  topQueries: { query: string; clicks: number }[];
}

let cache: { at: number; days: number; value: SearchConsoleSummary | null } | null = null;

export async function searchConsoleSummary(days: number): Promise<SearchConsoleSummary | null> {
  const now = Date.now();
  if (cache && cache.days === days && now - cache.at < 600_000) return cache.value;
  let value: SearchConsoleSummary | null = null;
  try {
    const since = new Date(now - days * 86_400_000).toISOString().slice(0, 10);
    const { results } = await env.DB.prepare(
      `SELECT query, SUM(clicks) AS clicks, SUM(impressions) AS impressions
         FROM search_console_daily WHERE day >= ? GROUP BY query`,
    ).bind(since).all<{ query: string; clicks: number; impressions: number }>();
    if (results.length) {
      const split = splitByScript(results);
      const clicks = split.english.clicks + split.arabic.clicks;
      const impressions = split.english.impressions + split.arabic.impressions;
      value = {
        clicks,
        impressions,
        ctr: rate({ clicks, impressions }),
        englishCtr: rate(split.english),
        arabicCtr: rate(split.arabic),
        topQueries: [...results].sort((a, b) => b.clicks - a.clicks).slice(0, 5).map((r) => ({ query: r.query, clicks: Number(r.clicks) })),
      };
    }
  } catch {
    value = null;
  }
  cache = { at: now, days, value };
  return value;
}
