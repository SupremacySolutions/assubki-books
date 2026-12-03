/**
 * One colour language for everything that waits on the owner.
 *
 * Red means overdue: a customer has waited past what the shop promises.
 * Amber means it is waiting on the owner but nothing has gone wrong yet.
 * Green means there is nothing to do. The word always travels with the
 * colour, so the state reads without telling red from green.
 *
 * Kept free of `cloudflare:workers` so `npm run test:portal` can check it.
 */

export type Attention = 'overdue' | 'waiting' | 'clear';

export const ATTENTION_WORD: Record<Attention, string> = {
  overdue: 'Overdue',
  waiting: 'Waiting',
  clear: 'All clear',
};

export type AttentionKind = 'confirm' | 'messages' | 'post' | 'payment' | 'reservations' | 'reviews';

export interface Queue {
  count: number;
  /** Age of the oldest item in hours, or null when there is none or it does not apply. */
  oldestAgeHours: number | null;
  /** Holds or reply-weeks that have already run out. */
  lapsed?: number;
  /** Reservations only: how many still need confirming. */
  waiting?: number;
}

/** Past these, a waiting item is overdue. Holds and reservations use `lapsed` instead. */
const OVERDUE_AFTER_HOURS: Partial<Record<AttentionKind, number>> = {
  messages: 24,
  post: 72,
  payment: 168,
};

export function attentionFor(kind: AttentionKind, q: Queue): Attention {
  if (kind === 'reservations') {
    if ((q.lapsed ?? 0) > 0) return 'overdue';
    return (q.waiting ?? 0) > 0 ? 'waiting' : 'clear';
  }
  if (q.count <= 0) return 'clear';
  if (kind === 'confirm') return (q.lapsed ?? 0) > 0 ? 'overdue' : 'waiting';
  const limit = OVERDUE_AFTER_HOURS[kind];
  if (limit !== undefined && q.oldestAgeHours !== null && q.oldestAgeHours > limit) return 'overdue';
  return 'waiting';
}
