/**
 * People asking for books the shop does not have.
 *
 * The sibling of `stock-alerts.ts`, and shaped like it on purpose - the same
 * loose validation, the same per-address cap, the same "asking twice is asking
 * once". The difference is what happens next, and it is the whole design:
 *
 * The owner can reply by hand or send a stock notice when the requested title
 * is available. Handled rows are deleted and unanswered rows expire after
 * ninety days. There is no archive of addresses that have been used.
 */

import { env } from 'cloudflare:workers';
import { normalise } from './searches';
import { NOT_A_PART, NOT_DELETED } from './db';
import { groupKey, stripRequestMarks } from './request-groups';
import { button, contactFooter, contactFooterText, deliver, escapeHtml, shell } from './email';

/**
 * How many open requests one address may have.
 *
 * Half the back-in-stock cap of twenty, because that one is bounded by titles
 * the shop actually stocks and this is unbounded free text. Ten is more than
 * any real customer reaches and few enough that the table cannot be filled from
 * one mailbox.
 */
const PER_EMAIL = 10;

/** Long enough to help, short enough not to be an essay to read in the portal. */
const NOTE_MAX = 300;

/** How long an unanswered request is kept. Stated on the privacy page. */
export const KEEP_DAYS = 90;

export type WantResult = 'added' | 'already' | 'toomany' | 'bad';

export interface BookRequest {
  id: number;
  terms: string;
  note: string | null;
  email: string;
  at: number;
}

export async function askForTitle(
  rawTerms: string,
  rawEmail: string,
  rawNote: string,
): Promise<WantResult> {
  /* The same normalising the miss log uses, so the request and the search it
     came from are one string rather than two spellings of one thing. */
  const terms = normalise(stripRequestMarks(rawTerms));
  if (!terms) return 'bad';

  const email = rawEmail.trim().toLowerCase();
  // Deliberately loose, like `askToBeTold` and `checkEmail`: this is an address
  // to write one reply to, not an identity to verify.
  if (!/^[^@\s]+@[^@\s.]+\.[^@\s]+$/.test(email) || email.length > 160) return 'bad';

  const note = rawNote.trim().slice(0, NOTE_MAX) || null;

  // Counted in D1 rather than in memory, for the reason the login throttle is:
  // isolates are plural, and a module-level counter protects nothing.
  const held = await env.DB.prepare('SELECT COUNT(*) AS n FROM book_requests WHERE email = ?')
    .bind(email)
    .first<{ n: number }>();
  if ((held?.n ?? 0) >= PER_EMAIL) return 'toomany';

  const done = await env.DB.prepare(
    'INSERT OR IGNORE INTO book_requests (terms, note, email) VALUES (?, ?, ?)',
  )
    .bind(terms, note, email)
    .run();

  return done.meta.changes ? 'added' : 'already';
}

/** Newest first: what somebody asked for this morning is the actionable one. */
export async function listRequests(limit = 100): Promise<BookRequest[]> {
  const { results } = await env.DB.prepare(
    'SELECT id, terms, note, email, at FROM book_requests ORDER BY at DESC, id DESC LIMIT ?',
  )
    .bind(limit)
    .all<BookRequest>();
  return results;
}

/** How many are waiting, for the dashboard to link through with a number. */
export function requestCountQuery(): D1PreparedStatement {
  return env.DB.prepare('SELECT COUNT(*) AS n FROM book_requests');
}

/** "Done with this" - which is a delete, because that is what was promised. */
export async function deleteRequest(id: number): Promise<boolean> {
  const done = await env.DB.prepare('DELETE FROM book_requests WHERE id = ?').bind(id).run();
  return Boolean(done.meta.changes);
}

/**
 * Forgets requests nobody dealt with.
 *
 * The backstop that makes the ninety days on the privacy page true even when
 * the owner never gets to one. Same shape as `pruneSearches` and `pruneAlerts`,
 * and run beside them by the same sweep.
 */
export async function pruneRequests(db: D1Database, days = KEEP_DAYS): Promise<number> {
  const done = await db
    .prepare('DELETE FROM book_requests WHERE at < unixepoch() - ?1 * 86400')
    .bind(days)
    .run();
  return done.meta.changes ?? 0;
}

interface ListingMatch {
  id: number;
  title: string;
  slug: string;
}

export async function matchingListings(keys: string[]): Promise<Map<string, ListingMatch>> {
  const wanted = new Set(keys.filter(Boolean));
  const matched = new Map<string, ListingMatch>();
  if (!wanted.size) return matched;

  const { results } = await env.DB.prepare(
    `SELECT b.id, b.title, b.title_ar, b.title_ur, b.slug FROM books b
      WHERE b.status = 'live' AND ${NOT_DELETED} AND ${NOT_A_PART} AND b.stock > b.reserved
      ORDER BY b.stock - b.reserved DESC, b.id`,
  ).all<ListingMatch & { title_ar: string | null; title_ur: string | null }>();

  // Compare titles only. A search hit on the author or a close spelling is
  // too loose a match to use for an email saying a particular book is in.
  for (const { id, title, slug, title_ar, title_ur } of results) {
    for (const text of [title, title_ar, title_ur]) {
      const key = groupKey(text ?? '');
      if (wanted.has(key) && !matched.has(key)) matched.set(key, { id, title, slug });
    }
  }
  return matched;
}

export async function matchListing(terms: string): Promise<{ id: number; title: string } | null> {
  const key = groupKey(terms);
  const match = (await matchingListings([key])).get(key);
  return match ? { id: match.id, title: match.title } : null;
}

async function claimRequests(rows: BookRequest[]): Promise<BookRequest[]> {
  const { results } = await env.DB.prepare(
    `DELETE FROM book_requests WHERE id IN (SELECT value FROM json_each(?))
      RETURNING id, terms, note, email, at`,
  ).bind(JSON.stringify(rows.map((r) => r.id))).all<BookRequest>();
  return results;
}

export async function forgetRequestGroup(key: string): Promise<number> {
  const rows = (await listRequests(-1)).filter((r) => groupKey(r.terms) === key);
  return (await claimRequests(rows)).length;
}

export async function notifyRequestGroup(key: string, bookId: number, origin: string) {
  const rows = (await listRequests(-1)).filter((r) => groupKey(r.terms) === key);
  if (!rows.length) return { sent: 0, failed: 0 };
  const listing = (await matchingListings([key])).get(key);
  if (!listing || listing.id !== bookId) return null;

  // Claim the group before the external calls so a second press sends
  // nothing. If a delivery is refused, restore those requests with their
  // original ages so the shop can try again.
  const claimed = await claimRequests(rows);
  const byEmail = new Map<string, BookRequest[]>();
  for (const row of claimed) {
    const email = row.email.toLowerCase();
    const requests = byEmail.get(email) ?? [];
    requests.push(row);
    byEmail.set(email, requests);
  }

  const href = new URL(`/book/${listing.slug}`, origin).href;
  const subject = 'The book you asked for is in stock';
  const footer = 'You asked As-Subkī Books to tell you about this book.';
  const title = escapeHtml(listing.title);
  let sent = 0;
  let failed = 0;

  for (const requests of byEmail.values()) {
    const delivered = await deliver({
      to: requests[0].email,
      subject,
      html: shell(
        subject,
        listing.title,
        `<p style="margin:0 0 16px;font-size:15px">السلام عليكم,</p>
         <p style="margin:0;font-size:15px;line-height:1.6"><strong>${title}</strong> is now in stock.
           Stock is limited and we have not held a copy for you, so order soon if you still want it.</p>
         ${button(href, 'View the book')}
         ${contactFooter(footer)}`,
      ),
      text: `السلام عليكم,\n\n${listing.title} is now in stock. Stock is limited and we have not held a copy for you, so order soon if you still want it.\n${href}${contactFooterText(footer)}`,
    }, { retriesItself: true });
    if (delivered) {
      sent++;
    } else {
      failed++;
      await env.DB.batch(requests.map((r) => env.DB.prepare(
        'INSERT OR IGNORE INTO book_requests (id, terms, note, email, at) VALUES (?, ?, ?, ?, ?)',
      ).bind(r.id, r.terms, r.note, r.email, r.at)));
    }
  }
  return { sent, failed };
}
