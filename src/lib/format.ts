import { IMAGE_VERSION, type PresetName } from './image-presets';

export const SITE = {
  name: 'As-Subkī Books',
  // Absolute, because email has no notion of a relative URL.
  url: 'https://assubkibooks.co.uk',
  nameAr: 'مكتبة السبكي',
  tagline: 'An affordable Islamic bookshop with a vast catalogue',
  telegram: 'https://t.me/alsubkibooks',
  /*
   * The shop's Google Business Profile "ask for reviews" link (Business
   * Profile > Ask for reviews > copy link, usually https://g.page/r/.../review).
   * Reviews of the shop itself belong there: they show beside the shop's name
   * in Google Search and Maps. Empty until set; every "review us on Google"
   * link stays hidden until it is.
   */
  googleReviewUrl: '',
  email: 'subkibooks@gmail.com',
  // Business address supplied by the shop. Collection is by arrangement.
  address: {
    street: '2 Atkinson Street',
    locality: 'Leicester',
    region: '',
    postcode: 'LE5 3QA',
    country: 'GB',
  },
  phone: '07873 546794',
} as const;

/**
 * The phone number in the form machines expect.
 *
 * `+44` and no spaces: schema.org, `tel:` links and Google all want E.164, and
 * a UK mobile written `07873…` is only unambiguous inside the UK.
 */
export const phoneE164 = (): string => `+44${SITE.phone.replace(/\D/g, '').replace(/^0/, '')}`;

/** Whether there is enough of an address to tell Google about. */
/**
 * The returns policy, as Google reads it - what /returns says, and nothing it
 * does not. Fourteen days from delivery to say so, by post, return postage on
 * the customer when nothing is wrong with the books, and no restocking fee.
 * Change /returns and this together: a policy in the markup that the page does
 * not state is the kind of mismatch Merchant Center suspends a shop for.
 *
 * Postage has no counterpart here on purpose. It is quoted per order, so there
 * is no true `shippingDetails` to give.
 */
export const RETURN_POLICY = {
  '@type': 'MerchantReturnPolicy',
  applicableCountry: 'GB',
  returnPolicyCategory: 'https://schema.org/MerchantReturnFiniteReturnWindow',
  merchantReturnDays: 14,
  returnMethod: 'https://schema.org/ReturnByMail',
  returnFees: 'https://schema.org/ReturnFeesCustomerResponsibility',
  merchantReturnLink: `${SITE.url}/returns`,
} as const;

export const hasAddress = (): boolean =>
  Boolean(SITE.address.street && SITE.address.postcode);

export function price(pence: number): string {
  return `£${(pence / 100).toFixed(2)}`;
}

/** Availability as the shop states it, not as the database stores it. */
export function availability(available: number): { label: string; state: 'in' | 'low' | 'out' } {
  if (available <= 0) return { label: 'Out of stock', state: 'out' };
  if (available <= 2) return { label: `Only ${available} left`, state: 'low' };
  return { label: 'In stock', state: 'in' };
}

/**
 * "books/al-nahw-al-wadih/1.webp" → "/img/books/al-nahw-al-wadih/1.webp"
 *
 * With a preset, a primary cover comes back as the shared full-bleed crop at
 * the size that place needs - the home page was serving 800px originals into
 * 84px slots, 28 of them.
 */
export function imageUrl(
  key: string | null | undefined,
  preset?: PresetName,
): string | null {
  if (!key) return null;
  return `/img/${key}${preset ? `?p=${preset}&` : '?'}v=${IMAGE_VERSION}`;
}

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ',
};

/**
 * Flattens to a single line of plain text - for meta descriptions, Telegram
 * blurbs, the feed and the catalogue JSON.
 *
 * Plain text, entities included: the description is stored as HTML, and
 * leaving "&amp;" in here meant every consumer escaped it a second time.
 * Google's snippet for "A Translation & Commentary" read "A Translation
 * &amp; Commentary", and a curly apostrophe came out as "&#8217;".
 */
/**
 * A description as prose: where a heading or a paragraph ends, so does the
 * sentence.
 *
 * `stripTags` turns every tag into a space, so a description written as a
 * heading over a paragraph - "Kitāb al-Nawāzil – 19 Volumes" then "An
 * extensive collection..." - came out as one run-on line, "19 Volumes An
 * extensive", in the snippet under the search result and in the structured
 * data. This keeps the break: a full stop where the block ended without one.
 */
export function readableText(html: string | null | undefined): string {
  const BREAK = '\uE000';
  const marked = (html ?? '').replace(/<\/(?:h[1-6]|p|li|div|tr|blockquote|dt|dd)>|<br\s*\/?>/gi, `$&${BREAK}`);
  return stripTags(marked)
    .split(BREAK)
    .map((part) => part.trim())
    .filter(Boolean)
    .reduce((text, part) => (text ? `${text}${/[.!?:;…،؟)\]»"”'–—-]$/.test(text) ? ' ' : '. '}${part}` : part), '');
}

export function stripTags(html: string | null | undefined): string {
  return (html ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, name: string) => {
      const lower = name.toLowerCase();
      if (lower.startsWith('#x')) return safeChar(Number.parseInt(lower.slice(2), 16)) ?? m;
      if (lower.startsWith('#')) return safeChar(Number.parseInt(lower.slice(1), 10)) ?? m;
      return ENTITIES[lower] ?? m;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

/** A code point worth turning back into text: printable, and not a control. */
function safeChar(code: number): string | null {
  if (!Number.isFinite(code) || code < 32 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return null;
  return String.fromCodePoint(code);
}

/**
 * Reverses the editor's text→HTML conversion, keeping paragraph breaks.
 *
 * `stripTags` cannot be used to populate the edit form: it collapses all
 * whitespace, so two paragraphs come back as one line and re-saving silently
 * merges them. Anything that round-trips through the form must use this.
 */
export function htmlToPlainText(html: string | null | undefined): string {
  if (!html) return '';
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|blockquote)>/gi, '\n\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&([a-z#0-9]+);/gi, (m, name) => ENTITIES[name.toLowerCase()] ?? m)
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .trim();
}

/**
 * Plain text from the owner → the same safe HTML subset the importer produces.
 * The reverse of {@link htmlToPlainText}; every description form saves through it.
 */
export function plainTextToHtml(text: string): string | null {
  const clean = text.replace(/\r\n/g, '\n').trim();
  if (!clean) return null;
  const escape = (s: string) =>
    s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
  return clean
    .split(/\n{2,}/)
    .map((para) => `<p>${escape(para).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, text.lastIndexOf(' ', max) || max).trimEnd()}…`;
}

export function buildQuery(
  base: Record<string, string | number | boolean | null | undefined>,
  patch: Record<string, string | number | boolean | null | undefined> = {},
): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...base, ...patch })) {
    if (v === null || v === undefined || v === '' || v === false) continue;
    params.set(k, String(v));
  }
  const s = params.toString();
  return s ? `?${s}` : '';
}

/**
 * Whether a line is written in Arabic script (Arabic, Urdu, Persian).
 *
 * The `.ar` style sets naskh right-to-left. A shipment's free-typed list mixes
 * both scripts in one column, and an English title given that style fell back
 * to Times (naskh has no Latin glyphs), right-aligned and wrapped mid-cell.
 */
export const isArabicScript = (text: string | null | undefined): boolean =>
  /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/.test(text ?? '');

/**
 * JSON for a `<script type="application/ld+json">` block.
 *
 * Plain JSON.stringify leaves `</script>` as it is, and anything a customer
 * typed - a review now goes in here - could end the block early and run as
 * script on the page. `<`, `>` and `&` are written as escapes, which mean the
 * same to a JSON reader and nothing to an HTML one.
 */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}
