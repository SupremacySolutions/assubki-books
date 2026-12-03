import { attentionFor, ATTENTION_WORD, type Attention, type AttentionKind } from './attention.ts';

/**
 * The dashboard's six "Needs you now" boxes, decided from plain figures.
 *
 * Each box is a count and a few words ("1 to confirm") in its state's colour,
 * and opens the list that holds them. Pure, so `npm run test:portal` can hold
 * the wording and the colours.
 */

export interface Oldest {
  ref: string;
  name: string;
  pence: number;
  ageHours: number;
}

export interface NeedsInput {
  toConfirm: number;
  lapsed: number;
  soonestHoldHours: number | null;
  awaitingPayment: number;
  awaitingPence: number;
  toPost: number;
  reservations: number;
  reservationsToConfirm: number;
  reservationsLapsed: number;
  unread: { messages: number; orders: number; newest: { ref: string; name: string } | null };
  oldestUnreadHours: number | null;
  reviewsWaiting: number;
  oldestReviewHours: number | null;
  oldest: { confirm: Oldest | null; payment: Oldest | null; post: Oldest | null };
}

export interface NeedBox {
  kind: AttentionKind;
  state: Attention;
  /** The state as a word, for screen readers; the card's edge colour shows it. */
  word: string;
  count: number;
  /** What follows the count: "to confirm", "new messages". */
  text: string;
  /** The list it opens, never a single order. */
  href: string;
}

export const money = (pence: number): string =>
  `£${(pence / 100).toLocaleString('en-GB', { minimumFractionDigits: pence % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

/** "20 min ago", "5h ago", "yesterday", "9 days ago". */
export function ago(hours: number): string {
  if (hours < 1) return 'within the hour';
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

const noun = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many);

export function needBoxes(d: NeedsInput): NeedBox[] {
  const box = (kind: AttentionKind, count: number, text: string, href: string, state: Attention): NeedBox => ({
    kind, state, word: ATTENTION_WORD[state], count, text, href,
  });

  const confirmState = attentionFor('confirm', { count: d.toConfirm, oldestAgeHours: d.oldest.confirm?.ageHours ?? null, lapsed: d.lapsed });
  const messagesState = attentionFor('messages', { count: d.unread.messages, oldestAgeHours: d.oldestUnreadHours });
  const postState = attentionFor('post', { count: d.toPost, oldestAgeHours: d.oldest.post?.ageHours ?? null });
  const payState = attentionFor('payment', { count: d.awaitingPayment, oldestAgeHours: d.oldest.payment?.ageHours ?? null });
  const resState = attentionFor('reservations', {
    count: d.reservations, oldestAgeHours: null, lapsed: d.reservationsLapsed, waiting: d.reservationsToConfirm,
  });
  const revState = attentionFor('reviews', { count: d.reviewsWaiting, oldestAgeHours: d.oldestReviewHours });

  return [
    box('confirm', d.toConfirm, 'to confirm', '/admin/orders?bucket=confirm', confirmState),
    box('messages', d.unread.messages, `new ${noun(d.unread.messages, 'message')}`, '/admin/messages', messagesState),
    box('post', d.toPost, 'to post', '/admin/orders?bucket=post', postState),
    box('payment', d.awaitingPayment, 'awaiting payment', '/admin/orders?bucket=payment', payState),
    box('reservations', d.reservations, noun(d.reservations, 'reservation'), '/admin/orders?kind=reservations', resState),
    box('reviews', d.reviewsWaiting, `new ${noun(d.reviewsWaiting, 'review')}`, '/admin/reviews', revState),
  ];
}

/** "Nothing needs you today", "1 thing needs you today", "5 things need you today". */
export function needsHeadline(boxes: NeedBox[]): string {
  const n = boxes.filter((b) => b.state !== 'clear').length;
  if (n === 0) return 'Nothing needs you today';
  return n === 1 ? '1 thing needs you today' : `${n} things need you today`;
}
