/**
 * Baskets several people fill and one person sends.
 *
 * The shape follows the rest of the shop: holding the link is the permission,
 * the code is readable aloud, and nothing here reserves stock. Copies are taken
 * off the shelf only when the organiser submits, through the same createCheckout
 * path with the same CHECK constraint behind it - so a group basket cannot
 * promise a copy that a single-customer order then takes.
 */

import { groupSavings, offersForLine } from './multibuy';
import { salePrice } from './sales';
import { env } from 'cloudflare:workers';
import { booksByIds } from './db';

/** A week: long enough for a madrasah to collect its list, short enough to sweep. */
export const GROUP_DAYS = 7;

/** Caps. Generous for a class, mean enough that nobody can fill the table. */
export const MAX_TITLES = 100;
export const MAX_QTY = 99;
export const MAX_PEOPLE = 30;

// Same alphabet as an order reference - no 0/O or 1/I to mishear.
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function randomCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(5));
  let out = '';
  for (const b of bytes) out += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return `GRP-${out}`;
}

function randomToken(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** A person's name as it will be shown to everyone else in the group. */
export function cleanName(raw: unknown): string {
  return String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
}

export interface GroupLine {
  bookId: number;
  slug: string;
  title: string;
  titleAr: string | null;
  pricePence: number;
  available: number;
  reservable: number;
  shipmentId: number | null;
  imageKey: string | null;
  qty: number;
  addedBy: string;
}

export interface GroupView {
  code: string;
  organiser: string;
  expiresAt: number;
  orderRef: string | null;
  lines: GroupLine[];
  /** Total across everyone, at today's prices. */
  subtotalPence: number;
  people: string[];
  /** What the key used to read this basket entitles its holder to do. */
  role: 'organiser' | 'member';
  /** Only ever sent to the organiser: the link they hand round. */
  shareToken?: string;
}

export async function createGroup(
  organiser: string,
  email: string,
): Promise<{ code: string; token: string; ownerToken: string }> {
  // Two keys, two powers. Everyone gets the first; only the organiser gets the
  // second, and the server is what enforces the difference.
  const token = randomToken();
  const ownerToken = randomToken();
  const expires = Math.floor(Date.now() / 1000) + GROUP_DAYS * 86_400;

  // A code clash is a 1-in-33-million event, not an error worth surfacing.
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = randomCode();
    try {
      await env.DB.prepare(
        `INSERT INTO group_baskets (code, token, owner_token, organiser, organiser_email, expires_at)
         VALUES (?,?,?,?,?,?)`,
      )
        .bind(code, token, ownerToken, organiser, email || null, expires)
        .run();
      return { code, token, ownerToken };
    } catch (err) {
      if (String(err).includes('UNIQUE')) continue;
      throw err;
    }
  }
  throw new Error('could not allocate a group code');
}

/**
 * Find a basket by whichever key the caller holds, and say what it entitles
 * them to. `owner` is required for anything that ends in an order.
 */
async function findGroup(code: string, key: string, need: 'any' | 'owner' = 'any') {
  const row = await env.DB.prepare(
    `SELECT id, code, token, owner_token, organiser, organiser_email, expires_at, order_ref
       FROM group_baskets WHERE code = ?`,
  )
    .bind(code)
    .first<{
      id: number;
      code: string;
      token: string;
      owner_token: string;
      organiser: string;
      organiser_email: string | null;
      expires_at: number;
      order_ref: string | null;
    }>();

  if (!row) return null;

  // Compared in full rather than trusted by prefix; a wrong link is not a
  // group. An empty key would otherwise match a column that was never set.
  const isOwner = Boolean(key) && key === row.owner_token;
  const isMember = Boolean(key) && key === row.token;
  if (!isOwner && !isMember) return null;
  if (need === 'owner' && !isOwner) return null;
  if (row.expires_at < Math.floor(Date.now() / 1000) && !row.order_ref) return null;

  return { ...row, role: isOwner ? ('organiser' as const) : ('member' as const) };
}

/**
 * The basket as everyone in the group sees it.
 *
 * Prices and availability come from the catalogue on every read, never from
 * what was stored when the line was added - the same rule the single-customer
 * basket follows, for the same reason.
 */
export async function getGroup(code: string, key: string): Promise<GroupView | null> {
  const group = await findGroup(code, key);
  if (!group) return null;

  const { results } = await env.DB.prepare(
    `SELECT book_id, qty, added_by FROM group_basket_items
      WHERE group_id = ? ORDER BY updated_at`,
  )
    .bind(group.id)
    .all<{ book_id: number; qty: number; added_by: string }>();

  const books = results.length ? await booksByIds([...new Set(results.map((r) => r.book_id))]) : [];
  const byId = new Map(books.map((b) => [b.id, b]));

  const lines: GroupLine[] = [];
  let subtotalPence = 0;

  for (const row of results) {
    const book = byId.get(row.book_id);
    // Delisted since it was added: dropped rather than shown as a broken row.
    if (!book) continue;
    lines.push({
      bookId: book.id,
      slug: book.slug,
      title: book.title,
      titleAr: book.title_ar,
      pricePence: book.price_pence,
      available: Math.max(0, book.available),
      reservable: book.reservable,
      shipmentId: book.shipment_id,
      imageKey: book.image_key,
      qty: row.qty,
      addedBy: row.added_by,
    });
  }

  /*
   * Priced per book across everybody's lines, the way the order will be: three
   * people taking four copies each is twelve copies, and a "10 or more" rate
   * applies to the group's twelve. Sale first, then multi-buy where cheaper -
   * the same arithmetic `createCheckout` runs.
   */
  const perBook = new Map<number, number>();
  for (const line of lines) perBook.set(line.bookId, (perBook.get(line.bookId) ?? 0) + line.qty);
  /* Colours of one listing count together, as `createCheckout` counts them. */
  const savings = groupSavings(
    [...perBook].map(([bookId, qty]) => {
      const book = byId.get(bookId)!;
      const { offers, group } = offersForLine(book);
      return { key: bookId, qty, unitPence: salePrice(book.price_pence, book.sale_percent), offers, group };
    }),
  );
  for (const [bookId, qty] of perBook) {
    const book = byId.get(bookId)!;
    subtotalPence += salePrice(book.price_pence, book.sale_percent) * qty - (savings.get(bookId) ?? 0);
  }

  return {
    code: group.code,
    organiser: group.organiser,
    expiresAt: group.expires_at,
    orderRef: group.order_ref,
    lines,
    subtotalPence,
    people: [...new Set(lines.map((l) => l.addedBy))],
    role: group.role,
    // The organiser needs the *other* link to hand round; nobody else is told
    // a token they do not already have.
    shareToken: group.role === 'organiser' ? group.token : undefined,
  };
}

export type LineResult = 'ok' | 'not-found' | 'sent' | 'full' | 'denied';

/**
 * Set one person's quantity for one book. Zero removes their line.
 *
 * Per person rather than per book: two people each wanting three copies is six
 * copies and two names, not a disagreement about the number three.
 */
export async function setGroupLine(
  code: string,
  key: string,
  bookId: number,
  qty: number,
  person: string,
  memberToken: string,
): Promise<LineResult> {
  const group = await findGroup(code, key);
  if (!group) return 'not-found';
  if (group.order_ref) return 'sent';

  /*
   * Who is allowed to change this line.
   *
   * The link says which group; the member token says which browser put the
   * line there. Without the second, a name was the whole of somebody's
   * identity and anyone with the link could edit anyone's line.
   *
   * The organiser is exempt. They hold the key that sends the order and are
   * answerable for the whole list, so removing a line somebody added and left
   * is part of running it - and a class list with no way to correct it would
   * be worse than one anybody can edit.
   */
  const organiser = group.role === 'organiser' ? 1 : 0;

  /*
   * No key, no edit.
   *
   * The route refuses a request without one, but this is the function that
   * decides who owns a line and it should not depend on a caller having
   * checked. A missing token must be a refusal rather than a null that
   * compares equal to the rows written before tokens existed.
   */
  const mine = typeof memberToken === 'string' && memberToken.length >= 8 ? memberToken : null;
  if (!organiser && !mine) return 'denied';

  if (qty <= 0) {
    const removed = await env.DB.prepare(
      `DELETE FROM group_basket_items
        WHERE group_id = ?1 AND book_id = ?2 AND added_by = ?3
          AND (?5 = 1 OR member_token IS ?4)`,
    )
      .bind(group.id, bookId, person, mine, organiser)
      .run();
    if (removed.meta.changes) return 'ok';

    /* Nothing went. Either it was never there - which is what the caller
       wanted anyway - or it belongs to somebody else. */
    const theirs = await env.DB.prepare(
      `SELECT 1 FROM group_basket_items WHERE group_id = ? AND book_id = ? AND added_by = ?`,
    )
      .bind(group.id, bookId, person)
      .first();
    return theirs ? 'denied' : 'ok';
  }

  const counts = await env.DB.prepare(
    `SELECT COUNT(DISTINCT book_id) AS titles, COUNT(DISTINCT added_by) AS people
       FROM group_basket_items WHERE group_id = ?`,
  )
    .bind(group.id)
    .first<{ titles: number; people: number }>();

  const known = await env.DB.prepare(
    `SELECT 1 FROM group_basket_items WHERE group_id = ? AND book_id = ? LIMIT 1`,
  )
    .bind(group.id, bookId)
    .first();
  const knownPerson = await env.DB.prepare(
    `SELECT 1 FROM group_basket_items WHERE group_id = ? AND added_by = ? LIMIT 1`,
  )
    .bind(group.id, person)
    .first();

  if ((!known && (counts?.titles ?? 0) >= MAX_TITLES) ||
      (!knownPerson && (counts?.people ?? 0) >= MAX_PEOPLE)) {
    return 'full';
  }

  /*
   * The guard rides on the upsert rather than a check before it, so two
   * browsers racing cannot both pass a test and then both write.
   */
  const written = await env.DB.prepare(
    `INSERT INTO group_basket_items (group_id, book_id, qty, added_by, member_token)
     VALUES (?1,?2,?3,?4,?5)
     ON CONFLICT(group_id, book_id, added_by)
       DO UPDATE SET qty = excluded.qty, updated_at = unixepoch()
        WHERE ?6 = 1 OR group_basket_items.member_token IS ?5`,
  )
    .bind(group.id, bookId, Math.min(qty, MAX_QTY), person, mine, organiser)
    .run();
  if (!written.meta.changes) return 'denied';

  return 'ok';
}

/**
 * The group's lines merged into an order, plus who wanted what.
 *
 * The breakdown travels with the order because the organiser has to hand the
 * books out at the other end, and the shop packs one parcel either way.
 */
export async function groupForOrder(
  code: string,
  ownerToken: string,
): Promise<{ items: { bookId: number; qty: number }[]; breakdown: string; organiser: string } | null> {
  // Sending is the organiser's alone, and this is where that is decided: the
  // page hiding a button is a courtesy, not a rule.
  const owner = await findGroup(code, ownerToken, 'owner');
  if (!owner) return null;

  const view = await getGroup(code, ownerToken);
  if (!view || view.orderRef) return null;

  const merged = new Map<number, number>();
  for (const line of view.lines) merged.set(line.bookId, (merged.get(line.bookId) ?? 0) + line.qty);

  const byPerson = new Map<string, string[]>();
  for (const line of view.lines) {
    const list = byPerson.get(line.addedBy) ?? [];
    list.push(`${line.title}${line.qty > 1 ? ` x${line.qty}` : ''}`);
    byPerson.set(line.addedBy, list);
  }

  const breakdown = [...byPerson]
    .map(([person, titles]) => `${person}: ${titles.join(', ')}`)
    .join('\n');

  return {
    items: [...merged].map(([bookId, qty]) => ({ bookId, qty })),
    breakdown,
    organiser: view.organiser,
  };
}

/** Called once the order exists, so nobody adds to a basket already sent. */
/**
 * A value that is never a real reference, held while an order is being made.
 *
 * References are `ASB-XXXX`, so this cannot collide with one - and anything
 * that reads `order_ref IS NULL` to mean "not sent yet" correctly treats a
 * basket mid-submission as already spoken for.
 */
const CLAIMING = 'claiming';

/**
 * Takes the group for this submission, or reports that somebody already has.
 *
 * The old order was: read that `order_ref` was empty, make the order, then
 * write the reference with an unguarded UPDATE. Two submissions - the
 * organiser double-tapping, or a retry after a slow response - both passed the
 * read, and both made a real order holding real stock.
 *
 * The claim happens *first* and in one statement, so exactly one caller can
 * win: `WHERE order_ref IS NULL` is the compare, and `meta.changes` is the
 * answer.
 */
export async function claimGroup(code: string): Promise<boolean> {
  const claimed = await env.DB.prepare(
    `UPDATE group_baskets SET order_ref = ? WHERE code = ? AND order_ref IS NULL`,
  )
    .bind(CLAIMING, code)
    .run();
  return (claimed.meta.changes ?? 0) === 1;
}

/** The order was not made after all; let somebody else try. */
export async function releaseGroup(code: string): Promise<void> {
  await env.DB.prepare(
    `UPDATE group_baskets SET order_ref = NULL WHERE code = ? AND order_ref = ?`,
  )
    .bind(code, CLAIMING)
    .run();
}

/** The order exists: write its real reference over the claim. */
export async function markGroupSent(code: string, orderRef: string): Promise<void> {
  await env.DB.prepare(`UPDATE group_baskets SET order_ref = ? WHERE code = ?`)
    .bind(orderRef, code)
    .run();
}

/**
 * Clears out groups nobody ever sent.
 *
 * Runs on the same cron as the hold sweep - a table of abandoned baskets is not
 * worth a Worker of its own.
 */
export async function expireGroups(): Promise<number> {
  const now = Math.floor(Date.now() / 1000);
  const stale = await env.DB.prepare(
    `SELECT id FROM group_baskets WHERE order_ref IS NULL AND expires_at < ?`,
  )
    .bind(now)
    .all<{ id: number }>();

  if (!stale.results.length) return 0;

  const ids = stale.results.map((r) => r.id);
  const holes = ids.map(() => '?').join(',');
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM group_basket_items WHERE group_id IN (${holes})`).bind(...ids),
    env.DB.prepare(`DELETE FROM group_baskets WHERE id IN (${holes})`).bind(...ids),
  ]);
  return ids.length;
}
