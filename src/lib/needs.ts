import { attentionFor, ATTENTION_WORD, type Attention, type AttentionKind } from './attention.ts';

/**
 * The dashboard's six "Needs you now" boxes, decided from plain figures.
 *
 * Each box names the oldest thing waiting and links straight to it when there
 * is exactly one, so the next tap lands on the work rather than on a list.
 * Pure, so `npm run test:portal` can hold the wording and the colours.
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
  label: string;
  state: Attention;
  word: string;
  value: string;
  line1: string;
  line2: string;
  /** line2 is the reason the box is red. */
  urgent: boolean;
  cta: string;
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

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function needBoxes(d: NeedsInput): NeedBox[] {
  const box = (kind: AttentionKind, rest: Omit<NeedBox, 'kind' | 'word' | 'state'>, state: Attention): NeedBox => ({
    kind,
    state,
    word: ATTENTION_WORD[state],
    ...rest,
  });

  const confirmState = attentionFor('confirm', { count: d.toConfirm, oldestAgeHours: d.oldest.confirm?.ageHours ?? null, lapsed: d.lapsed });
  const c = d.oldest.confirm;
  const holdBits = [
    d.lapsed > 0 ? `${plural(d.lapsed, 'hold')} ran out` : null,
    d.soonestHoldHours !== null ? `${d.soonestHoldHours}h left on the next` : null,
  ].filter(Boolean);

  const messagesState = attentionFor('messages', { count: d.unread.messages, oldestAgeHours: d.oldestUnreadHours });
  const postState = attentionFor('post', { count: d.toPost, oldestAgeHours: d.oldest.post?.ageHours ?? null });
  const payState = attentionFor('payment', { count: d.awaitingPayment, oldestAgeHours: d.oldest.payment?.ageHours ?? null });
  const resState = attentionFor('reservations', {
    count: d.reservations, oldestAgeHours: null, lapsed: d.reservationsLapsed, waiting: d.reservationsToConfirm,
  });
  const revState = attentionFor('reviews', { count: d.reviewsWaiting, oldestAgeHours: d.oldestReviewHours });

  return [
    box('confirm', {
      label: 'To confirm',
      value: String(d.toConfirm),
      line1: c ? `Oldest: ${c.name} · ${money(c.pence)}` : 'Nothing waiting to confirm',
      line2: d.toConfirm ? holdBits.join(' · ') || `waiting ${ago(c?.ageHours ?? 0)}` : 'New requests appear here',
      urgent: d.lapsed > 0,
      cta: d.toConfirm ? 'Confirm the oldest' : 'Open orders',
      href: c ? `/admin/orders/${encodeURIComponent(c.ref)}` : '/admin/orders?bucket=confirm',
    }, confirmState),
    box('messages', {
      label: 'Messages',
      value: String(d.unread.messages),
      line1: d.unread.newest
        ? d.unread.orders === 1 ? `From ${d.unread.newest.name}` : `${d.unread.orders} conversations, newest from ${d.unread.newest.name}`
        : 'Nothing unread',
      line2: d.oldestUnreadHours !== null ? `oldest ${ago(d.oldestUnreadHours)}` : 'Replies go by email and Telegram',
      urgent: messagesState === 'overdue',
      cta: d.unread.messages ? 'Reply' : 'Open messages',
      href: d.unread.orders === 1 && d.unread.newest ? `/admin/orders/${encodeURIComponent(d.unread.newest.ref)}#thread` : '/admin/messages',
    }, messagesState),
    box('post', {
      label: 'To post',
      value: String(d.toPost),
      line1: d.toPost ? `${plural(d.toPost, 'parcel')} paid, not sent` : 'Nothing to post',
      line2: d.oldest.post ? `Oldest paid ${ago(d.oldest.post.ageHours)}` : 'Paid orders to post appear here',
      urgent: postState === 'overdue',
      cta: d.toPost ? 'Pack and mark posted' : 'Open orders',
      href: d.toPost === 1 && d.oldest.post ? `/admin/orders/${encodeURIComponent(d.oldest.post.ref)}` : '/admin/orders?bucket=post',
    }, postState),
    box('payment', {
      label: 'Awaiting payment',
      value: money(d.awaitingPence),
      line1: d.awaitingPayment ? `${plural(d.awaitingPayment, 'order')} confirmed, not yet paid` : 'Nothing unpaid',
      line2: d.oldest.payment ? `Oldest asked ${ago(d.oldest.payment.ageHours)}` : 'Confirmed orders wait here for payment',
      urgent: payState === 'overdue',
      cta: d.awaitingPayment ? 'See who to remind' : 'Open orders',
      href: d.awaitingPayment === 1 && d.oldest.payment ? `/admin/orders/${encodeURIComponent(d.oldest.payment.ref)}` : '/admin/orders?bucket=payment',
    }, payState),
    box('reservations', {
      label: 'Reservations',
      value: String(d.reservations),
      line1: d.reservations
        ? d.reservationsToConfirm ? `${d.reservationsToConfirm} to confirm` : 'All confirmed, waiting on a delivery'
        : d.reservationsLapsed ? 'Books in, waiting on the customer' : 'None waiting on a delivery',
      line2: d.reservationsLapsed ? `${d.reservationsLapsed} past the week to reply` : 'Reserved books wait for their shipment',
      urgent: d.reservationsLapsed > 0,
      cta: 'Open reservations',
      href: '/admin/orders?kind=reservations',
    }, resState),
    box('reviews', {
      label: 'Reviews',
      value: String(d.reviewsWaiting),
      line1: d.reviewsWaiting ? `${plural(d.reviewsWaiting, 'review')} waiting to publish` : 'Nothing waiting to publish',
      line2: d.oldestReviewHours !== null ? `Oldest ${ago(d.oldestReviewHours)}` : 'New reviews wait here for you',
      urgent: false,
      cta: d.reviewsWaiting ? 'Publish or reply' : 'Open reviews',
      href: '/admin/reviews',
    }, revState),
  ];
}

/** "Nothing needs you today", "1 thing needs you today", "5 things need you today". */
export function needsHeadline(boxes: NeedBox[]): string {
  const n = boxes.filter((b) => b.state !== 'clear').length;
  if (n === 0) return 'Nothing needs you today';
  return n === 1 ? '1 thing needs you today' : `${n} things need you today`;
}
