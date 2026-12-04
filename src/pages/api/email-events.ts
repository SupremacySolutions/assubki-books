import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { recordDeliveryProblem, type DeliveryEvent } from '../../lib/email';
import { forgetDashboard } from '../../lib/dashboard';

export const prerender = false;

/**
 * Resend's reports of what happened to an email after it took it.
 *
 * Set up in Resend under Webhooks, pointing here, for email.bounced,
 * email.delivery_delayed and email.delivered. Each report is signed (Svix);
 * the signing secret is the RESEND_WEBHOOK_SECRET secret, and without it
 * nothing is accepted. A bounce or a delay puts the email in the box of
 * emails that did not go (lib/email recordDeliveryProblem); a delivery
 * clears a delay.
 *
 * Answers 200 to anything it has read, including events it ignores, so
 * Resend does not retry them. Only a bad signature or a failure to record is
 * answered otherwise, and Resend tries those again.
 */

const TOLERANCE_SECONDS = 5 * 60;
const HANDLED: DeliveryEvent[] = ['email.bounced', 'email.delivery_delayed', 'email.delivered'];

function decodeBase64(text: string): ArrayBuffer | null {
  try {
    return Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer as ArrayBuffer;
  } catch {
    return null;
  }
}

/** Constant-time, so a forger cannot learn the signature a byte at a time. */
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifySignature(
  secret: string,
  id: string,
  timestamp: string,
  body: string,
  header: string,
  now = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  const sent = Number(timestamp);
  if (!id || !Number.isFinite(sent) || Math.abs(now - sent) > TOLERANCE_SECONDS) return false;
  const key = decodeBase64(secret.startsWith('whsec_') ? secret.slice(6) : secret);
  if (!key?.byteLength) return false;
  const hmac = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', hmac, new TextEncoder().encode(`${id}.${timestamp}.${body}`));
  const expected = btoa(String.fromCharCode(...new Uint8Array(mac)));
  return header
    .split(' ')
    .map((part) => part.split(','))
    .some(([version, signature]) => version === 'v1' && Boolean(signature) && same(signature, expected));
}

export const POST: APIRoute = async ({ request }) => {
  const secret = (env as unknown as { RESEND_WEBHOOK_SECRET?: string }).RESEND_WEBHOOK_SECRET;
  if (!secret) return new Response('Not set up', { status: 503 });

  const body = await request.text();
  const ok = await verifySignature(
    secret,
    request.headers.get('svix-id') ?? '',
    request.headers.get('svix-timestamp') ?? '',
    body,
    request.headers.get('svix-signature') ?? '',
  );
  if (!ok) return new Response('Bad signature', { status: 401 });

  let event: { type?: string; data?: { email_id?: string; bounce?: { message?: string } } };
  try {
    event = JSON.parse(body);
  } catch {
    return new Response('Bad request', { status: 400 });
  }
  const type = event.type as DeliveryEvent;
  const resendId = event.data?.email_id;
  if (!HANDLED.includes(type) || typeof resendId !== 'string' || !resendId) {
    return Response.json({ ignored: true });
  }

  try {
    const done = await recordDeliveryProblem(type, resendId, event.data?.bounce?.message ?? null);
    if (done === 'kept' || done === 'cleared') forgetDashboard();
    return Response.json({ done });
  } catch (err) {
    console.error('[email-events] could not record', type, resendId, err);
    return new Response('Could not record', { status: 500 });
  }
};
