import { env } from 'cloudflare:workers';
import { emailConfigured, failedEmailCount, lastEmailError } from './email';
import { lastNotifyError } from './notify';
import { stuckNotices } from './shipment-notify';
import { botConfigured } from './telegram';
import type { WarningInput } from './warnings';

/**
 * Everything the warning rules need, gathered once and cached for a minute.
 *
 * The sidebar's status line reads this on every portal page and does not need
 * it fresher than a minute. The dashboard asks for it fresh: its red banners
 * are the one place a problem has to show the moment it exists, and it is one
 * page load, not every page.
 */
let cache: { at: number; value: WarningInput } | null = null;

export async function warningInput(opts: { fresh?: boolean } = {}): Promise<WarningInput> {
  const now = Date.now();
  if (!opts.fresh && cache && now - cache.at < 60_000) return { ...cache.value, now };
  const [emailError, failedEmails, notifyError, stuck] = await Promise.all([
    lastEmailError().catch(() => null),
    failedEmailCount().catch(() => 0),
    lastNotifyError().catch(() => null),
    stuckNotices(env.DB).catch(() => ({ orders: 0, lastError: null })),
  ]);
  const value: WarningInput = {
    emailConfigured: emailConfigured(),
    emailError,
    failedEmails,
    notifyError,
    stuckOrders: stuck.orders,
    stuckError: stuck.lastError,
    telegramConfigured: botConfigured(),
    now,
  };
  cache = { at: now, value };
  return value;
}

export function forgetWarningInput(): void {
  cache = null;
}
