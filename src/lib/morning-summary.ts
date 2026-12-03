import { londonDate, londonMinutes } from './owner-push-rules.ts';

/**
 * The one notification a day that is not about a single order: what is
 * waiting, sent at eight on the London clock, and only when there is
 * something in it. Pure, so `npm run test:portal` checks the wording and the
 * timing across the clock changes.
 */
export interface SummaryInput {
  toPost: number;
  unpaidPence: number;
  unpaidOrders: number;
  reviewsWaiting: number;
  /** Null when the owner has not asked for it. */
  ranOut: { title: string; views: number }[] | null;
}

const money = (pence: number) =>
  `£${(pence / 100).toLocaleString('en-GB', { minimumFractionDigits: pence % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

export function morningSummary(i: SummaryInput): { title: 'Good morning'; body: string } | null {
  const bits: string[] = [];
  if (i.toPost > 0) bits.push(`${i.toPost} to post`);
  if (i.unpaidOrders > 0) bits.push(`${money(i.unpaidPence)} unpaid across ${i.unpaidOrders} ${i.unpaidOrders === 1 ? 'order' : 'orders'}`);
  if (i.reviewsWaiting > 0) bits.push(`${i.reviewsWaiting} ${i.reviewsWaiting === 1 ? 'review' : 'reviews'} to publish`);
  if (i.ranOut && i.ranOut.length > 0) bits.push(`${i.ranOut.length} ${i.ranOut.length === 1 ? 'book' : 'books'} ran out yesterday`);
  return bits.length ? { title: 'Good morning', body: bits.join(' · ') } : null;
}

/** Eight o'clock London or later, and not already sent today. */
export function isSummaryDue(now: Date, sentOn: string | null): boolean {
  return londonMinutes(now) >= 8 * 60 && sentOn !== londonDate(now);
}
