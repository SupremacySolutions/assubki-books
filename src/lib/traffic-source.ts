/**
 * Where a visit came from, from the referrer and any utm_source tag.
 *
 * Pure, so `npm run test:portal` checks it. Our own site counts as typed-in:
 * moving from one page of the shop to the next is not a new arrival.
 */
export type Source = 'google' | 'direct' | 'telegram' | 'instagram' | 'whatsapp' | 'other';

export const SOURCE_LABEL: Record<Source, string> = {
  google: 'Google search',
  direct: 'Typed in or bookmarked',
  telegram: 'Telegram channel',
  instagram: 'Instagram',
  whatsapp: 'WhatsApp shares',
  other: 'Other sites',
};

const OWN = /(^|\.)assubkibooks\.(co\.uk|com)$/;

export function classifySource(referrer: string | null, utmSource: string | null, ownHost = 'assubkibooks.co.uk'): Source {
  const tag = (utmSource ?? '').toLowerCase();
  if (tag) {
    if (tag.includes('google')) return 'google';
    if (tag.includes('telegram') || tag === 'tg') return 'telegram';
    if (tag.includes('insta') || tag === 'ig') return 'instagram';
    if (tag.includes('whatsapp') || tag === 'wa') return 'whatsapp';
  }
  if (!referrer) return 'direct';
  let host = '';
  try {
    host = new URL(referrer).hostname.toLowerCase();
  } catch {
    return 'direct';
  }
  if (!host || host === ownHost || OWN.test(host) || host === 'localhost' || host === '127.0.0.1') return 'direct';
  if (/(^|\.)google\./.test(host)) return 'google';
  if (host === 't.me' || host.endsWith('telegram.org') || host.endsWith('telegram.me')) return 'telegram';
  if (host.endsWith('instagram.com')) return 'instagram';
  if (host.endsWith('whatsapp.com') || host === 'wa.me') return 'whatsapp';
  return 'other';
}

/** Phone or computer, from the user agent alone. Tablets count as phones: they are held, not sat at. */
export function deviceOf(userAgent: string | null): 'phone' | 'computer' {
  return /mobile|iphone|ipad|android|ipod|silk/i.test(userAgent ?? '') ? 'phone' : 'computer';
}
