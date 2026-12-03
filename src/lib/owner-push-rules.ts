/**
 * When the owner's phone should buzz.
 *
 * Only what needs them: a new order to confirm, a customer message, a payment
 * screenshot, a hold about to run out, and anything customers would notice.
 * Plus one morning summary. Never visitor numbers, takings or stock - those
 * wait on the dashboard.
 *
 * Quiet hours (London time) hold a notification until morning, except a hold
 * about to run out, which is the one thing that cannot wait. Pure, so
 * `npm run test:portal` checks it across the clock changes.
 */

export type OwnerKind = 'new_order' | 'message' | 'payment_proof' | 'hold_ending' | 'customer_problem' | 'summary';

export const OWNER_KINDS: readonly OwnerKind[] = ['new_order', 'message', 'payment_proof', 'hold_ending', 'customer_problem', 'summary'];

export interface OwnerPrefs {
  kinds: Record<OwnerKind, boolean>;
  /** "HH:MM", London time. Equal times mean no quiet hours. */
  quietFrom: string;
  quietTo: string;
  /** While a phone has notifications on, skip the same alerts on Telegram. */
  muteTelegram: boolean;
  /** Add reviews waiting to be published to the morning summary. */
  summaryReviews: boolean;
  /** Add "books that ran out yesterday" to the morning summary. */
  summaryOutOfStock: boolean;
}

export const DEFAULT_PREFS: OwnerPrefs = {
  kinds: { new_order: true, message: true, payment_proof: true, hold_ending: true, customer_problem: true, summary: true },
  quietFrom: '22:00',
  quietTo: '07:00',
  // Off unless the owner chooses it. On by default, turning phone
  // notifications on quietly stopped the Telegram new-order alert the owner
  // relies on - nothing on the switch to the phone said Telegram would go.
  muteTelegram: false,
  summaryReviews: true,
  summaryOutOfStock: false,
};

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Reads stored prefs, falling back to the defaults field by field. */
export function parsePrefs(raw: string | null | undefined): OwnerPrefs {
  let stored: Partial<OwnerPrefs> = {};
  try {
    stored = raw ? (JSON.parse(raw) as Partial<OwnerPrefs>) : {};
  } catch {
    stored = {};
  }
  const kinds = { ...DEFAULT_PREFS.kinds };
  for (const k of OWNER_KINDS) {
    if (typeof stored.kinds?.[k] === 'boolean') kinds[k] = stored.kinds[k];
  }
  return {
    kinds,
    quietFrom: typeof stored.quietFrom === 'string' && TIME.test(stored.quietFrom) ? stored.quietFrom : DEFAULT_PREFS.quietFrom,
    quietTo: typeof stored.quietTo === 'string' && TIME.test(stored.quietTo) ? stored.quietTo : DEFAULT_PREFS.quietTo,
    muteTelegram: typeof stored.muteTelegram === 'boolean' ? stored.muteTelegram : DEFAULT_PREFS.muteTelegram,
    summaryReviews: typeof stored.summaryReviews === 'boolean' ? stored.summaryReviews : DEFAULT_PREFS.summaryReviews,
    summaryOutOfStock: typeof stored.summaryOutOfStock === 'boolean' ? stored.summaryOutOfStock : DEFAULT_PREFS.summaryOutOfStock,
  };
}

/** Minutes past midnight on the London clock. */
export function londonMinutes(at: Date): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return h * 60 + m;
}

/** The London calendar date, YYYY-MM-DD. */
export function londonDate(at: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(at);
}

const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

export function inQuietHours(prefs: OwnerPrefs, at: Date): boolean {
  const from = toMinutes(prefs.quietFrom);
  const to = toMinutes(prefs.quietTo);
  if (from === to) return false;
  const now = londonMinutes(at);
  return from < to ? now >= from && now < to : now >= from || now < to;
}

export function shouldSendNow(kind: OwnerKind, prefs: OwnerPrefs, at: Date): 'send' | 'hold' | 'skip' {
  if (!prefs.kinds[kind]) return 'skip';
  if (kind === 'hold_ending') return 'send';
  return inQuietHours(prefs, at) ? 'hold' : 'send';
}
