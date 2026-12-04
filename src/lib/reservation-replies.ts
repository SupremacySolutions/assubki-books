/*
 * The order page's two one-tap answers, kept free of the runtime so they can
 * be tested on their own.
 */
/**
 * The two answers a customer owes once their reserved books arrive, as the
 * order page's buttons post them.
 */
export const RESERVATION_REPLIES = {
  confirm:
    'Yes please - I still want the books I reserved. Send me the total and how to pay when you can.',
  longer:
    'Could I have a little longer to reply? I still want the books I reserved - please do not put them back on the shelf yet.',
} as const;
export type ReservationReply = keyof typeof RESERVATION_REPLIES;

/**
 * Whether an answer pings the owner (Telegram, their phone, or the email that
 * stands in when Telegram is down).
 *
 * "Yes please" does not. After a shipment lands it is what nearly everybody
 * presses - twelve on 4 December 2026, one after another - and it asks nothing
 * of the owner that the reservations list does not already show: the order is
 * still to be confirmed either way. It stays in the thread and counts as
 * unread in the portal. "Could I have longer" does ping: it asks for
 * something, against a deadline.
 */
export function alertsOwner(reply: ReservationReply): boolean {
  return reply !== 'confirm';
}

/** How long a press of the same answer counts as the same press. */
const SAME_ANSWER_WITHIN = 12 * 3600;

/**
 * Which of the two answers the customer has just given, if the shop has not
 * written since.
 *
 * "Just" is twelve hours. The shop can answer without writing - Extend moves
 * the deadline and says nothing in the thread - so a customer who needs longer
 * again next week has to be heard again, not told they already asked.
 *
 * The buttons stayed on the page after a press - the "Told" note lived only in
 * the address - so a customer who came back, or reloaded, pressed again: on
 * 4 December 2026 ASB-63GK sent "Yes please" twice, 34 seconds apart, and the
 * owner was alerted twice. Once the shop answers, the slate is clean and the
 * same button means something new.
 */
export function reservationAnswer(
  messages: { sender: string; body: string | null; created_at: number }[],
  now = Math.floor(Date.now() / 1000),
): ReservationReply | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.sender === 'owner') return null;
    if (m.created_at < now - SAME_ANSWER_WITHIN) return null;
    for (const key of Object.keys(RESERVATION_REPLIES) as ReservationReply[]) {
      if (m.body === RESERVATION_REPLIES[key]) return key;
    }
  }
  return null;
}
