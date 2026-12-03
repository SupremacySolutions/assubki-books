import { env } from 'cloudflare:workers';
import { isRobot, visitorKey } from './searches';
import { classifySource, deviceOf, type Source } from './traffic-source';

/**
 * Counting visitors without cookies, trackers or anything kept about a person.
 *
 * The shop's pages send one small beacon per page view (src/scripts/hit.ts).
 * Each becomes a data point in Workers Analytics Engine - not D1, so it costs
 * nothing against the database budget - carrying what kind of view it was,
 * the path, where the visitor came from, their country and whether they are
 * on a phone. The only identity is `visitorKey`: a salted hash of address and
 * browser that changes every day, so a person can be counted once a day and
 * never followed from one day to the next. "Visitors" over a period is
 * therefore the sum of each day's visitors.
 *
 * Robots and the signed-in owner are never counted, by the same rules the
 * search log uses.
 */

export type HitKind = 'view' | 'book' | 'basket' | 'request';
const KINDS: readonly HitKind[] = ['view', 'book', 'basket', 'request'];

interface HitsBinding {
  writeDataPoint(point: { blobs?: string[]; doubles?: number[]; indexes?: string[] }): void;
}

interface TrafficEnv {
  HITS?: HitsBinding;
  ADMIN_SESSION_SECRET?: string;
  CLOUDFLARE_API_TOKEN?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
}
const cfg = () => env as unknown as TrafficEnv;

const DATASET = 'assubki_hits';

/** Whether this request is a person on one of our own pages. */
export function countable(request: Request): boolean {
  const h = request.headers;
  if (h.get('sec-fetch-site') !== 'same-origin') return false;
  if (isRobot(h.get('user-agent'))) return false;
  const cookies = h.get('cookie') ?? '';
  if (/(^|;\s*)(asb_admin|CF_Authorization)=/.test(cookies)) return false;
  return true;
}

export async function recordHit(
  request: Request,
  body: { k?: unknown; p?: unknown; r?: unknown; u?: unknown; b?: unknown },
): Promise<boolean> {
  const hits = cfg().HITS;
  if (!hits || !countable(request)) return false;
  const kind = KINDS.includes(body.k as HitKind) ? (body.k as HitKind) : null;
  if (!kind) return false;
  const path = typeof body.p === 'string' ? body.p.slice(0, 200) : '/';
  const referrer = typeof body.r === 'string' ? body.r.slice(0, 500) : null;
  const utm = typeof body.u === 'string' ? body.u.slice(0, 40) : null;
  const bookId = Number.isInteger(body.b) ? (body.b as number) : 0;
  const own = new URL(request.url).hostname;
  const salt = cfg().ADMIN_SESSION_SECRET ?? 'assubki-visits';
  const cf = (request as Request & { cf?: { country?: string } }).cf;
  hits.writeDataPoint({
    blobs: [kind, path, classifySource(referrer, utm, own), cf?.country ?? 'XX', deviceOf(request.headers.get('user-agent'))],
    doubles: [bookId],
    indexes: [await visitorKey(request, salt)],
  });
  return true;
}

export interface TrafficSummary {
  /** Visitors in the period: each day's distinct visitors, added up. */
  uniques: number;
  previousUniques: number;
  daily: { day: string; uniques: number }[];
  sources: { source: Source; uniques: number }[];
  countries: { code: string; uniques: number }[];
  /** Share of visitors on a phone, 0-1. */
  phoneShare: number;
  funnel: { visited: number; openedBook: number; basket: number; request: number };
  /** Book id → views in the period. */
  bookViews: Record<number, number>;
}

async function sql<T>(query: string): Promise<T[]> {
  const { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account } = cfg();
  if (!token || !account) throw new Error('no analytics token');
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/analytics_engine/sql`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: `${query} FORMAT JSON`,
  });
  if (!res.ok) throw new Error(`analytics ${res.status}`);
  const json = (await res.json()) as { data?: T[] };
  return json.data ?? [];
}

const n = (v: unknown) => Number(v ?? 0) || 0;

async function read(days: number): Promise<TrafficSummary> {
  const span = `timestamp > NOW() - INTERVAL '${days}' DAY`;
  const [daily, sources, countries, devices, funnel, books] = await Promise.all([
    sql<{ day: string; u: number }>(
      `SELECT toStartOfDay(timestamp) AS day, count(DISTINCT index1) AS u FROM ${DATASET}
        WHERE blob1 = 'view' AND timestamp > NOW() - INTERVAL '${days * 2}' DAY GROUP BY day ORDER BY day`,
    ),
    sql<{ s: string; u: number }>(
      `SELECT blob3 AS s, count(DISTINCT index1) AS u FROM ${DATASET} WHERE blob1 = 'view' AND ${span} GROUP BY s ORDER BY u DESC`,
    ),
    sql<{ c: string; u: number }>(
      `SELECT blob4 AS c, count(DISTINCT index1) AS u FROM ${DATASET} WHERE blob1 = 'view' AND ${span} GROUP BY c ORDER BY u DESC LIMIT 5`,
    ),
    sql<{ d: string; u: number }>(
      `SELECT blob5 AS d, count(DISTINCT index1) AS u FROM ${DATASET} WHERE blob1 = 'view' AND ${span} GROUP BY d`,
    ),
    sql<{ k: string; u: number }>(
      `SELECT blob1 AS k, count(DISTINCT index1) AS u FROM ${DATASET} WHERE ${span} GROUP BY k`,
    ),
    sql<{ b: number; v: number }>(
      `SELECT double1 AS b, count() AS v FROM ${DATASET} WHERE blob1 = 'book' AND ${span} GROUP BY b ORDER BY v DESC LIMIT 300`,
    ),
  ]);

  const cutoff = Date.now() - days * 86_400_000;
  const dayRows = daily.map((r) => ({ day: String(r.day).slice(0, 10), uniques: n(r.u) }));
  const inPeriod = dayRows.filter((r) => Date.parse(`${r.day}T23:59:59Z`) > cutoff);
  const before = dayRows.filter((r) => Date.parse(`${r.day}T23:59:59Z`) <= cutoff);
  const phone = n(devices.find((d) => d.d === 'phone')?.u);
  const computer = n(devices.find((d) => d.d === 'computer')?.u);
  const kind = (k: string) => n(funnel.find((f) => f.k === k)?.u);

  return {
    uniques: inPeriod.reduce((s, r) => s + r.uniques, 0),
    previousUniques: before.reduce((s, r) => s + r.uniques, 0),
    daily: inPeriod,
    sources: sources.map((s) => ({ source: (s.s || 'other') as Source, uniques: n(s.u) })),
    countries: countries.map((c) => ({ code: c.c || 'XX', uniques: n(c.u) })),
    phoneShare: phone + computer > 0 ? phone / (phone + computer) : 0,
    funnel: { visited: kind('view'), openedBook: kind('book'), basket: kind('basket'), request: kind('request') },
    bookViews: Object.fromEntries(books.map((b) => [n(b.b), n(b.v)])),
  };
}

/** Ten minutes: visitor figures move slowly and each read is six API calls. */
let cache: { at: number; days: number; value: TrafficSummary | null } | null = null;

export async function trafficSummary(days: number): Promise<TrafficSummary | null> {
  const now = Date.now();
  if (cache && cache.days === days && now - cache.at < 600_000) return cache.value;
  let value: TrafficSummary | null = null;
  try {
    value = await read(days);
    if (value.uniques === 0 && value.daily.length === 0) value = null;
  } catch {
    // No token, no dataset yet, or the API having a bad minute. The dashboard
    // says "No visitors counted yet" and carries on.
    value = null;
  }
  cache = { at: now, days, value };
  return value;
}
