/**
 * What earns a red banner on the dashboard, and what only turns the sidebar's
 * status line amber.
 *
 * A banner is for something that is failing a customer right now and that the
 * owner can fix: email not reaching people, customers not told their books
 * arrived, a customer not told their order changed. Setup gaps (Telegram not
 * connected) and capacity figures live in Settings › Connections and health,
 * because a warning that is always there is furniture.
 *
 * The old "database rows read today" banner is gone: the shop moved to the
 * paid Workers plan on 25 November 2026, which has no daily cap to run into.
 *
 * Pure: the dashboard gathers the inputs, this decides.
 */

export interface WarningInput {
  emailConfigured: boolean;
  /** What the email provider last refused with, or null. */
  emailError: string | null;
  /** Emails refused and kept to be sent again from Connections and health. */
  failedEmails?: number;
  /** The last customer notice that could not be delivered, with when. */
  notifyError: { message: string; at: number } | null;
  /** Customers not told their reserved books arrived. */
  stuckOrders: number;
  stuckError: string | null;
  telegramConfigured: boolean;
  now: number;
}

export interface Banner {
  text: string;
  href: string;
  action: string;
}

/** A failed notice older than this has either been dealt with or been superseded. */
export const NOTIFY_ERROR_FRESH_MS = 24 * 3600_000;

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

export function dashboardBanners(i: WarningInput): Banner[] {
  const out: Banner[] = [];
  if (!i.emailConfigured) {
    out.push({
      text: 'Customers are not being emailed: email is not set up.',
      href: '/admin/settings?s=health',
      action: 'Set it up',
    });
  } else if (i.failedEmails) {
    out.push({
      text:
        `${i.failedEmails} ${plural(i.failedEmails, 'email', 'emails')} did not go` +
        (i.emailError ? `. The provider said: “${i.emailError}”` : '. They can be sent again.'),
      href: '/admin/settings?s=health#failed-emails',
      action: 'See them',
    });
  } else if (i.emailError) {
    out.push({
      text: `Customer emails are failing. The provider said: “${i.emailError}”`,
      href: '/admin/settings?s=health',
      action: 'See what went wrong',
    });
  }
  if (i.stuckOrders > 0) {
    out.push({
      text:
        `${i.stuckOrders} ${plural(i.stuckOrders, 'person has', 'people have')} not been told ` +
        `their reserved books arrived, so those copies stay held.` +
        (i.stuckError ? ` Last error: ${i.stuckError}` : ''),
      href: '/admin/shipments',
      action: 'Open shipments',
    });
  }
  if (i.notifyError && i.now - i.notifyError.at < NOTIFY_ERROR_FRESH_MS) {
    out.push({
      text: `A customer was not told their order changed: ${i.notifyError.message}`,
      href: '/admin/orders',
      action: 'Open orders',
    });
  }
  return out;
}

export interface SystemStatus {
  ok: boolean;
  text: string;
  problems: string[];
}

export function systemStatus(i: WarningInput): SystemStatus {
  const problems: string[] = [];
  if (!i.emailConfigured || i.emailError || i.failedEmails) problems.push('Email');
  if (i.stuckOrders > 0) problems.push('Arrival notices');
  if (i.notifyError && i.now - i.notifyError.at < NOTIFY_ERROR_FRESH_MS) problems.push('Customer notices');
  if (!i.telegramConfigured) problems.push('Telegram');
  if (problems.length === 0) return { ok: true, text: 'All systems normal', problems };
  if (problems.length === 1) return { ok: false, text: `${problems[0]} needs a look`, problems };
  return { ok: false, text: `${problems.length} things to check`, problems };
}
