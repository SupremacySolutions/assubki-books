/**
 * Email via Resend.
 *
 * Chosen over Cloudflare Email Sending because it runs on a free tier
 * (3,000/month) with no plan change, and this shop will send a handful a day.
 * The whole surface is one POST, so swapping providers later means rewriting
 * only `deliver()`.
 *
 * Every send fails soft. By the time an email is attempted the order is already
 * in the database and the stock is already held - a bounced notification must
 * never look to the customer like a failed order.
 */

import { lineTotal } from './multibuy';
import { env } from 'cloudflare:workers';
import { SITE } from './format';

interface EmailEnv {
  RESEND_API_KEY?: string;
  EMAIL_DRY_RUN?: string;
  ORDER_FROM?: string;
  OWNER_EMAIL?: string;
}

const cfg = () => env as unknown as EmailEnv;

export interface Message {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
}

/** Configured is not the same as working - see lastEmailError(). */
export function emailConfigured(): boolean {
  return Boolean(cfg().RESEND_API_KEY && cfg().ORDER_FROM);
}

export async function lastEmailError(): Promise<string | null> {
  const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'last_email_error'`)
    .first<{ value: string }>();
  return row?.value ?? null;
}

export function fromAddress(): string | null {
  return cfg().ORDER_FROM ?? null;
}

export function ownerAddress(): string {
  // OWNER_EMAIL is set in wrangler.jsonc, so this fallback should never show.
  // It is the shop's own address rather than the studio's, so a
  // misconfiguration cannot quietly point customers at the wrong inbox.
  return cfg().OWNER_EMAIL ?? 'orders@assubkibooks.co.uk';
}

/**
 * Records why the last send failed, so the portal can report the truth.
 *
 * Having a key and a From address is not the same as being able to send: a
 * domain that is not verified with the provider rejects every message. Without
 * this, the dashboard reports "email configured" while nothing is reaching
 * anyone - which is exactly what happened.
 */
async function recordFailure(reason: string): Promise<void> {
  try {
    await env.DB.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES ('last_email_error', ?, unixepoch())
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = unixepoch()`,
    )
      .bind(reason.slice(0, 500))
      .run();
  } catch {
    /* never let health-reporting break a send path */
  }
}

async function clearFailure(): Promise<void> {
  try {
    await env.DB.prepare(`DELETE FROM settings WHERE key = 'last_email_error'`).run();
  } catch {
    /* ignore */
  }
}

/**
 * Counts the send, and keeps whatever Resend said about the allowance.
 *
 * The free plan stops at 100 emails a day and 3,000 a month, and past either
 * it refuses everything - order confirmations, payment details, arrival
 * notices - until the limit resets. The shop's key is send-only (correctly:
 * a leaked key can then do nothing but send), so it cannot ask Resend how much
 * is left. Two things are recorded instead, for the Health page:
 *
 * - The shop's own count per UTC day, which is when Resend's daily allowance
 *   resets. Always available.
 * - Resend's `x-resend-daily-quota` and `x-resend-monthly-quota` headers, the
 *   amount already used, when a response carries them. Authoritative - they
 *   count anything else sending on the same Resend account too.
 *
 * A quota refusal is kept separately so the page can say plainly that email
 * has stopped, rather than leaving it to the generic last-error line.
 *
 * Never allowed to break a send: every step is wrapped.
 */
async function recordUsage(accepted: boolean, res: Response | null, errorName?: string): Promise<void> {
  try {
    const day = new Date().toISOString().slice(0, 10);
    const statements = [
      env.DB.prepare(
        `INSERT INTO email_usage (day, sent, refused) VALUES (?1, ?2, ?3)
         ON CONFLICT(day) DO UPDATE SET sent = sent + ?2, refused = refused + ?3`,
      ).bind(day, accepted ? 1 : 0, accepted ? 0 : 1),
    ];
    const daily = res?.headers.get('x-resend-daily-quota');
    const monthly = res?.headers.get('x-resend-monthly-quota');
    if (daily || monthly) {
      statements.push(
        env.DB.prepare(
          `INSERT INTO settings (key, value, updated_at) VALUES ('resend_quota', ?, unixepoch())
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = unixepoch()`,
        ).bind(JSON.stringify({ daily: daily ? Number(daily) : null, monthly: monthly ? Number(monthly) : null })),
      );
    }
    if (errorName === 'daily_quota_exceeded' || errorName === 'monthly_quota_exceeded') {
      statements.push(
        env.DB.prepare(
          `INSERT INTO settings (key, value, updated_at) VALUES ('resend_quota_refused', ?, unixepoch())
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = unixepoch()`,
        ).bind(errorName),
      );
    }
    await env.DB.batch(statements);
  } catch {
    /* never let health-reporting break a send path */
  }
}

/**
 * Whether sends are pretend.
 *
 * The test suite places a dozen orders a run and each one emails twice, which
 * is most of a day's free quota. Set EMAIL_DRY_RUN=1 in .dev.vars so working
 * locally costs nothing and the shop keeps its allowance for real customers.
 *
 * It is read from the environment only, and is deliberately not set in
 * wrangler.jsonc - production must never be able to silently stop emailing.
 */
export const emailDryRun = (): boolean => cfg().EMAIL_DRY_RUN === '1';

export interface DeliverOptions {
  /**
   * The caller tries again by itself (a queue with its own attempts, or a
   * button the owner presses and is told the result of), so a failure is not
   * kept for resending from the portal: that would send it twice.
   */
  retriesItself?: boolean;
}

type Attempt = { ok: true } | { ok: false; reason: string; overLimit: boolean };

/** The order an email is about, from the ASB-XXXX in its subject. */
const orderRefOf = (subject: string) => subject.match(/\bASB-[A-Z0-9]{4,}\b/)?.[0] ?? null;

/**
 * A short copy of a customer email Resend took, under Resend's id for it.
 *
 * Taking it is not delivering it: a mistyped address ("hormail.com") is
 * accepted and then never arrives. Resend reports that to /api/email-events,
 * which finds the copy here and puts it in the box of emails that did not go
 * (recordDeliveryProblem). The owner's own copies are not kept, as there.
 */
async function keepSent(msg: Message, resendId: string): Promise<void> {
  if (msg.to.trim().toLowerCase() === ownerAddress().trim().toLowerCase()) return;
  /* Only emails about an order: their address can be put right on the order
     and the email sent again. A mailing (pre-orders, stock alerts) bouncing
     has nothing to correct, and its own queue already counts it sent. */
  const orderRef = orderRefOf(msg.subject);
  if (!orderRef) return;
  try {
    await env.DB.prepare(
      `INSERT OR IGNORE INTO email_sent (resend_id, to_addr, subject, html, body_text, reply_to, order_ref)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(resendId, msg.to, msg.subject, msg.html, msg.text, msg.replyTo ?? null, orderRef)
      .run();
  } catch (err) {
    /* never let the copy break a send path */
    console.error('[email] could not keep a copy of the sent email', err);
  }
}

/** Seven days: Resend reports a bounce or a delay within hours. */
export async function pruneSentEmails(db: D1Database): Promise<number> {
  const done = await db.prepare(`DELETE FROM email_sent WHERE sent_at < unixepoch() - 7 * 86400`).run();
  return done.meta.changes ?? 0;
}

/** In a dry run, mail to this domain fails, so the tests can see a failure kept. */
const DRY_RUN_FAILS = '@fail.invalid';

/** One try at Resend, with the usage and last-error bookkeeping. */
async function attempt(msg: Message): Promise<Attempt> {
  const { RESEND_API_KEY, ORDER_FROM } = cfg();

  if (emailDryRun()) {
    if (msg.to.toLowerCase().endsWith(DRY_RUN_FAILS)) {
      console.log(`[email] dry run, refused → ${msg.to}: ${msg.subject}`);
      return { ok: false, reason: 'Dry run: this test address always fails.', overLimit: false };
    }
    console.log(`[email] dry run → ${msg.to}: ${msg.subject}`);
    // An id of its own, so the tests can report a bounce against it.
    await keepSent(msg, `dry-${crypto.randomUUID()}`);
    return { ok: true };
  }

  if (!RESEND_API_KEY || !ORDER_FROM) {
    console.log(`[email] skipped (no RESEND_API_KEY/ORDER_FROM) → ${msg.to}: ${msg.subject}`);
    const reason = 'No RESEND_API_KEY or ORDER_FROM is set.';
    await recordFailure(reason);
    return { ok: false, reason, overLimit: false };
  }

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: ORDER_FROM,
        to: [msg.to],
        subject: msg.subject,
        html: msg.html,
        text: msg.text,
        ...(msg.replyTo ? { reply_to: msg.replyTo } : {}),
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      console.error(`[email] resend rejected → ${msg.to}:`, res.status, body);
      let reason = `${res.status}: ${body}`;
      let errorName: string | undefined;
      try {
        const parsed = JSON.parse(body) as { message?: string; name?: string };
        if (parsed.message) reason = parsed.message;
        errorName = parsed.name;
      } catch {
        /* keep the raw body */
      }
      await recordFailure(reason);
      await recordUsage(false, res, errorName);
      const overLimit = errorName === 'daily_quota_exceeded' || errorName === 'monthly_quota_exceeded';
      return { ok: false, reason, overLimit };
    }
    await clearFailure();
    await recordUsage(true, res);
    const id = await res
      .json()
      .then((body) => (body as { id?: unknown }).id)
      .catch(() => null);
    if (typeof id === 'string' && id) await keepSent(msg, id);
    return { ok: true };
  } catch (err) {
    console.error(`[email] send threw → ${msg.to}:`, err);
    const reason = String(err);
    await recordFailure(reason);
    return { ok: false, reason, overLimit: false };
  }
}

/**
 * Keeps a refused email whole, to be seen and sent again from the portal
 * (Settings › Connections and health › Email). Thirty days is long enough to
 * notice and short enough not to hoard customers' addresses; older rows go
 * as each new one is added.
 */
async function keepFailed(msg: Message, reason: string, overLimit: boolean): Promise<void> {
  try {
    await pruneEmailFailures(env.DB).catch(() => 0);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO email_failures (to_addr, subject, html, body_text, reply_to, order_ref, reason, over_limit)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        msg.to,
        msg.subject,
        msg.html,
        msg.text,
        msg.replyTo ?? null,
        orderRefOf(msg.subject),
        reason.slice(0, 500),
        overLimit ? 1 : 0,
      ),
    ]);
  } catch (err) {
    /* never let the record of a failure break a send path */
    console.error('[email] could not keep the failed email', err);
  }
}

export async function deliver(msg: Message, opts: DeliverOptions = {}): Promise<boolean> {
  const result = await attempt(msg);
  /* The owner's own copies are not kept: they were told on Telegram or their
     phone as well, and on a day over the limit half the refusals are these -
     resending them would spend the next day's allowance on the shop itself. */
  const toOwner = msg.to.trim().toLowerCase() === ownerAddress().trim().toLowerCase();
  if (!result.ok && !opts.retriesItself && !toOwner) await keepFailed(msg, result.reason, result.overLimit);
  return result.ok;
}

/** Thirty days, then a kept email goes: it holds a customer's address and order link. */
export async function pruneEmailFailures(db: D1Database): Promise<number> {
  const done = await db
    .prepare(`DELETE FROM email_failures WHERE failed_at < unixepoch() - 30 * 86400`)
    .run();
  return done.meta.changes ?? 0;
}

/**
 * A delay is shown only once it is an hour old. Most clear in minutes (a mail
 * server asking Resend to try again later), and one resent while Resend is
 * still trying reaches the customer twice.
 */
export const DELAY_GRACE = 3600;

export interface FailedEmail {
  id: number;
  to_addr: string;
  subject: string;
  order_ref: string | null;
  reason: string;
  over_limit: number;
  /** 'refused' by Resend, 'bounced' by their mail server, or 'delayed' (not arrived yet). */
  kind: 'refused' | 'bounced' | 'delayed';
  failed_at: number;
  attempts: number;
  last_try_at: number;
  /** The order's status now, so a stale email can be dismissed rather than sent. */
  order_status: string | null;
}

/** Emails still waiting to be sent again or dismissed, oldest first. */
export async function failedEmails(limit = 100): Promise<FailedEmail[]> {
  const { results } = await env.DB.prepare(
    `SELECT f.id, f.to_addr, f.subject, f.order_ref, f.reason, f.over_limit, f.kind, f.failed_at,
            f.attempts, f.last_try_at, o.status AS order_status
       FROM email_failures f LEFT JOIN orders o ON o.ref = f.order_ref
      WHERE f.resent_at IS NULL AND f.dismissed_at IS NULL
        AND NOT (f.kind = 'delayed' AND f.failed_at > unixepoch() - ${DELAY_GRACE})
      ORDER BY f.failed_at, f.id
      LIMIT ?`,
  )
    .bind(limit)
    .all<FailedEmail>();
  return results;
}

export async function failedEmailCount(): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM email_failures WHERE resent_at IS NULL AND dismissed_at IS NULL
      AND NOT (kind = 'delayed' AND failed_at > unixepoch() - ${DELAY_GRACE})`,
  ).first<{ n: number }>();
  return row?.n ?? 0;
}

export type ResendResult = 'sent' | 'failed' | 'over_limit' | 'gone' | 'busy';

/**
 * Sends a kept email again, exactly as it was.
 *
 * Held for two minutes first, so a double press or a second tab cannot send
 * it twice. Marked sent only once Resend takes it, so a request cut off
 * part-way leaves it to come back, rather than looking sent when it was not.
 */
export async function resendFailed(id: number): Promise<ResendResult> {
  const row = await env.DB.prepare(
    `UPDATE email_failures SET lease_until = unixepoch() + 120, attempts = attempts + 1, last_try_at = unixepoch()
      WHERE id = ? AND resent_at IS NULL AND dismissed_at IS NULL AND lease_until <= unixepoch()
      RETURNING to_addr, subject, html, body_text, reply_to`,
  )
    .bind(id)
    .first<{ to_addr: string; subject: string; html: string; body_text: string; reply_to: string | null }>();
  if (!row) {
    const still = await env.DB.prepare(
      `SELECT 1 AS held FROM email_failures WHERE id = ? AND resent_at IS NULL AND dismissed_at IS NULL`,
    )
      .bind(id)
      .first<{ held: number }>();
    return still ? 'busy' : 'gone';
  }
  const result = await attempt({
    to: row.to_addr,
    subject: row.subject,
    html: row.html,
    text: row.body_text,
    ...(row.reply_to ? { replyTo: row.reply_to } : {}),
  });
  if (result.ok) {
    await env.DB.prepare(`UPDATE email_failures SET resent_at = unixepoch(), lease_until = 0 WHERE id = ?`)
      .bind(id)
      .run();
    return 'sent';
  }
  await env.DB.prepare(
    `UPDATE email_failures SET lease_until = 0, reason = ?, over_limit = ?, kind = 'refused' WHERE id = ?`,
  )
    .bind(result.reason.slice(0, 500), result.overLimit ? 1 : 0, id)
    .run();
  return result.overLimit ? 'over_limit' : 'failed';
}

/** The owner has dealt with it another way, or it no longer applies. */
export async function dismissFailed(id: number): Promise<boolean> {
  const res = await env.DB.prepare(
    `UPDATE email_failures SET dismissed_at = unixepoch()
      WHERE id = ? AND resent_at IS NULL AND dismissed_at IS NULL AND lease_until <= unixepoch()`,
  )
    .bind(id)
    .run();
  return (res.meta.changes ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// Shared chrome
// ---------------------------------------------------------------------------

export const escapeHtml = (s: string) =>
  String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

/**
 * The letterhead every email is wrapped in.
 *
 * The mark is a hosted PNG rather than the SVG the website uses, because no
 * mail client renders inline SVG. It sits beside a text wordmark on purpose:
 * clients that block remote images by default leave a 28px gap, and the shop's
 * name still has to be the first thing read.
 *
 * Tables and `bgcolor` where a plain div would do, because Outlook renders
 * through Word and drops most block-level styling.
 *
 * The hidden first line is the inbox preview. Gmail and Apple Mail show the
 * opening text of a message under its subject, and without this that was the
 * letterhead - "As-Subkī Books مكتبة السبكي" on every email the shop sends,
 * which tells the reader nothing the From line had not. It defaults to the
 * sub-heading, which is the useful part: the reference, the total, the book.
 *
 * The grey used for small print throughout is #636b7a. The lighter #8b93a1 it
 * replaced fell short of the 4.5:1 contrast small text needs, and footers are
 * exactly what gets read on a phone in daylight.
 */
export function shell(heading: string, sub: string, inner: string, preheader: string = sub): string {
  return `<!doctype html><html><head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="supported-color-schemes" content="light">
  <style>
    /* Phones: the mail app already puts a margin round the message, so the
       outer gutter and the card's padding shrink to give the text its width
       back. Clients that ignore this keep the inline desktop values. */
    @media (max-width: 480px) {
      .mail-wrap { padding: 12px 10px 20px !important; }
      .mail-head { padding: 18px 18px 20px !important; }
      .mail-card { padding: 22px 18px !important; }
    }
  </style>
  </head><body style="margin:0;background:#f5f4f0;font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#101828">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#f5f4f0;opacity:0">${escapeHtml(preheader)}${'&nbsp;&zwnj;'.repeat(40)}</div>
  <div class="mail-wrap" style="max-width:560px;margin:0 auto;padding:28px 22px">
    <div class="mail-head" style="background:#0e2a55;color:#ffffff;padding:20px 24px 22px;border-radius:3px 3px 0 0">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse">
        <tr>
          <td valign="middle" style="padding-right:10px">
            <img src="${SITE.url}/email/mark.png" width="28" height="28" alt=""
                 style="display:block;border:0;outline:none;text-decoration:none">
          </td>
          <td valign="middle" style="line-height:1.25">
            <div style="font-size:15px;font-weight:600;color:#ffffff">${escapeHtml(SITE.name)}</div>
            <div style="font-size:12.5px;color:#8fa3c4;direction:rtl">${escapeHtml(SITE.nameAr)}</div>
          </td>
        </tr>
      </table>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:16px 0 0">
        <tr><td height="1" bgcolor="#2a4a78" style="height:1px;line-height:1px;font-size:0">&nbsp;</td></tr>
      </table>
      <h1 style="margin:16px 0 0;font-size:20px;line-height:1.3;font-weight:600;color:#ffffff">${escapeHtml(heading)}</h1>
      <p style="margin:6px 0 0;color:#c3ccde;font-size:15px;line-height:1.45">${escapeHtml(sub)}</p>
    </div>
    <div class="mail-card" style="background:#fff;border:1px solid #ddd9d1;border-top:none;padding:24px;border-radius:0 0 3px 3px">
      ${inner}
    </div>
    <p style="margin:16px 0 0;font-size:12.5px;color:#636b7a;text-align:center">
      <a href="${SITE.url}" style="color:#636b7a;text-decoration:none">assubkibooks.co.uk</a>
    </p>
  </div></body></html>`;
}

/**
 * The line that turns this address into a doorbell rather than an inbox.
 *
 * Customer mail used to carry `replyTo: ownerAddress()`, so a reply landed in
 * the owner's Gmail - outside the app, with nothing about it attached to the
 * order, and invisible to the portal. Every order now has a thread on it, so
 * email's job is to say that something happened and point back at the site.
 *
 * The link is the customer's own order page when there is one. A group basket
 * has no order yet, so it gets the lookup instead - which is also the route
 * back for anybody whose link has gone missing, and the reason
 * `/api/orders/lookup` is still here.
 */
export function noReply(orderLink?: string | null): string {
  const href = orderLink ?? `${SITE.url}/order`;
  const what = orderLink ? 'your order page' : 'your order';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 0">
    <tr><td height="1" bgcolor="#ddd9d1" style="height:1px;line-height:1px;font-size:0">&nbsp;</td></tr>
  </table>
  <p style="margin:14px 0 0;font-size:13px;color:#636b7a;line-height:1.6">
    This address is not monitored - replies to it are not read.
    <a href="${escapeHtml(href)}" style="color:#184485">Answer on ${escapeHtml(what)}</a>,
    where the shop will see it,
    or message us on <a href="${escapeHtml(SITE.telegram)}" style="color:#184485">Telegram</a>.
  </p>`;
}

/** The same thing for the plain-text part. */
export function noReplyText(orderLink?: string | null): string {
  const href = orderLink ?? `${SITE.url}/order`;
  return (
    `\n\n---\nThis address is not monitored - replies to it are not read.\n` +
    `Answer on your order page: ${href}\n` +
    `Or message us on Telegram: ${SITE.telegram}\n`
  );
}

/**
 * The footer for mail that is not about an order.
 *
 * `noReply` points back at an order page, and a back-in-stock alert or a
 * pre-order update has none. These still need the two things every message
 * from an address nobody reads must say: why it arrived, and where an answer
 * will actually be seen.
 */
export function contactFooter(why: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 0">
    <tr><td height="1" bgcolor="#ddd9d1" style="height:1px;line-height:1px;font-size:0">&nbsp;</td></tr>
  </table>
  <p style="margin:14px 0 0;font-size:13px;color:#636b7a;line-height:1.6">
    ${escapeHtml(why)}
    This address is not monitored - replies to it are not read.
    Message us on <a href="${escapeHtml(SITE.telegram)}" style="color:#184485">Telegram</a>
    with any questions.
  </p>`;
}

/** The same thing for the plain-text part. */
export function contactFooterText(why: string): string {
  return (
    `\n\n---\n${why}\nThis address is not monitored - replies to it are not read.\n` +
    `Message us on Telegram: ${SITE.telegram}\n`
  );
}

/** A quieter second action, for when a message already has its one button. */
export function textLink(href: string, label: string): string {
  return `<p style="margin:14px 0 0;font-size:14.5px"><a href="${escapeHtml(href)}" style="color:#184485">${escapeHtml(label)}</a></p>`;
}

export function button(href: string, label: string): string {
  return `<p style="margin:24px 0 0"><a href="${escapeHtml(href)}" style="background:#184485;color:#fff;padding:11px 20px;border-radius:2px;text-decoration:none;font-size:15px;display:inline-block">${escapeHtml(label)}</a></p>`;
}

export function itemRows(
  items: { title: string; qty: number; pricePence: number; multibuyPence?: number }[],
  subtotalPence: number,
  extra: { label: string; pence: number }[] = [],
  totalLabel?: string,
  totalPence?: number,
): string {
  const money = (p: number) => `£${(p / 100).toFixed(2)}`;
  const rows = items
    .map(
      (i) => `<tr>
        <td style="padding:8px 0;border-bottom:1px solid #ddd9d1">${escapeHtml(i.title)}${
          i.qty > 1 ? ` <span style="color:#636b7a">× ${i.qty}</span>` : ''
        }${
          i.multibuyPence ? `<br><span style="color:#636b7a;font-size:13px">Multi-buy saving ${money(i.multibuyPence)}</span>` : ''
        }</td>
        <td style="padding:8px 0;border-bottom:1px solid #ddd9d1;text-align:right;white-space:nowrap">${money(
          lineTotal(i),
        )}</td></tr>`,
    )
    .join('');

  const extras = extra
    .map(
      (e) => `<tr><td style="padding:6px 0;color:#4a5568">${escapeHtml(e.label)}</td>
        <td style="padding:6px 0;text-align:right;color:#4a5568">${money(e.pence)}</td></tr>`,
    )
    .join('');

  const total =
    totalLabel && totalPence !== undefined
      ? `<tr><td style="padding:10px 0;font-weight:600;border-top:1px solid #ddd9d1">${escapeHtml(
          totalLabel,
        )}</td><td style="padding:10px 0;text-align:right;font-weight:600;border-top:1px solid #ddd9d1">${money(
          totalPence,
        )}</td></tr>`
      : `<tr><td style="padding:10px 0;font-weight:600">Subtotal</td>
         <td style="padding:10px 0;text-align:right;font-weight:600">${money(subtotalPence)}</td></tr>`;

  const subtotalRow =
    totalLabel && totalPence !== undefined
      ? `<tr><td style="padding:6px 0;color:#4a5568">Subtotal</td>
         <td style="padding:6px 0;text-align:right;color:#4a5568">${money(subtotalPence)}</td></tr>`
      : '';

  return `<table role="presentation" style="width:100%;border-collapse:collapse;font-size:15px;line-height:1.45">${rows}${subtotalRow}${extras}${total}</table>`;
}

export type DeliveryEvent = 'email.bounced' | 'email.delivery_delayed' | 'email.delivered';

/**
 * What Resend says happened to an email after it took it.
 *
 * A bounce or a delay puts the kept copy in the box of emails that did not go,
 * once per email: a delay that later bounces becomes a bounce, never a second
 * row. A delivery takes a delay back out, as nothing is wrong any more.
 *
 * Returns what it did, for the webhook's answer and the tests.
 */
export async function recordDeliveryProblem(
  type: DeliveryEvent,
  resendId: string,
  detail?: string | null,
): Promise<'kept' | 'cleared' | 'unknown' | 'nothing'> {
  if (type === 'email.delivered') {
    await env.DB.prepare(`UPDATE email_sent SET delivered_at = COALESCE(delivered_at, unixepoch()) WHERE resend_id = ?`)
      .bind(resendId)
      .run();
    const done = await env.DB.prepare(
      `UPDATE email_failures SET dismissed_at = unixepoch()
        WHERE resend_id = ? AND kind = 'delayed' AND resent_at IS NULL AND dismissed_at IS NULL`,
    )
      .bind(resendId)
      .run();
    return (done.meta.changes ?? 0) > 0 ? 'cleared' : 'nothing';
  }
  const copy = await env.DB.prepare(`SELECT * FROM email_sent WHERE resend_id = ?`)
    .bind(resendId)
    .first<{ to_addr: string; subject: string; html: string; body_text: string; reply_to: string | null; order_ref: string | null; delivered_at: number | null }>();
  if (!copy) return 'unknown';
  /* A delay reported after the delivery (reports can arrive out of order). */
  if (copy.delivered_at && type === 'email.delivery_delayed') return 'nothing';
  /* To the address on the order now: if the owner has already put a typo
     right (api/admin/orders/[ref]/email), Resend should not go back to it. */
  const current = copy.order_ref
    ? await env.DB.prepare(`SELECT email FROM orders WHERE ref = ?`)
        .bind(copy.order_ref)
        .first<{ email: string | null }>()
    : null;
  const to = current?.email?.trim() || copy.to_addr;
  const bounced = type === 'email.bounced';
  const reason = bounced
    ? `Bounced: ${detail?.trim() || 'their mail server would not take it'}. Check the address is spelt right.`
    : 'Not delivered yet: their mail server is not accepting it. Often the address is mistyped - check it.';
  await env.DB.prepare(
    `INSERT INTO email_failures (to_addr, subject, html, body_text, reply_to, order_ref, reason, over_limit, kind, resend_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
     ON CONFLICT (resend_id) WHERE resend_id IS NOT NULL DO UPDATE SET
       kind = CASE WHEN email_failures.kind = 'bounced' THEN 'bounced' ELSE excluded.kind END,
       reason = CASE WHEN email_failures.kind = 'bounced' THEN email_failures.reason ELSE excluded.reason END,
       dismissed_at = CASE WHEN excluded.kind = 'bounced' AND email_failures.kind = 'delayed' THEN NULL ELSE email_failures.dismissed_at END`,
  )
    .bind(to, copy.subject, copy.html, copy.body_text, copy.reply_to, copy.order_ref,
      reason.slice(0, 500), bounced ? 'bounced' : 'delayed', resendId)
    .run();
  return 'kept';
}
