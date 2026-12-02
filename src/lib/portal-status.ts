import { env } from 'cloudflare:workers';
import { emailConfigured, lastEmailError } from './email';
import { lastNotifyError } from './notify';
import { stuckNotices } from './shipment-notify';
import { botConfigured } from './telegram';
import type { WarningInput } from './warnings';

/**
 * Everything the warning rules need, gathered once and cached for a minute.
 *
 * The sidebar's status line reads this on every portal page, and the
 * dashboard reads it for its banners; neither needs it fresher than a minute,
 * and three small reads per page view add up on a page opened all day.
 */
let cache: { at: number; value: WarningInput } | null = null;

export async function warningInput(): Promise<WarningInput> {
  const now = Date.now();
  if (cache && now - cache.at < 60_000) return { ...cache.value, now };
  const [emailError, notifyError, stuck] = await Promise.all([
    lastEmailError().catch(() => null),
    lastNotifyError().catch(() => null),
    stuckNotices(env.DB).catch(() => ({ orders: 0, lastError: null })),
  ]);
  const value: WarningInput = {
    emailConfigured: emailConfigured(),
    emailError,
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
