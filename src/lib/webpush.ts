/**
 * Web Push, written against WebCrypto.
 *
 * The usual library (`web-push`) is built on Node's `crypto` and `https`, which
 * a Worker does not have. What it does is two small, fully specified pieces:
 *
 *   - RFC 8291: encrypt the message for one browser, using the public key and
 *     secret that browser handed over when it subscribed. The push service
 *     only ever sees ciphertext.
 *   - RFC 8292 (VAPID): sign a short JWT with the shop's own key, so the push
 *     service knows every message for these subscriptions comes from us.
 *
 * The E2E suite ("Order notifications") checks the encryption against the RFC
 * 8291 worked example and verifies the signature with Node's crypto, so a slip
 * in a byte offset shows up there and not as notifications that silently never
 * arrive.
 */

const enc = new TextEncoder();

/** Bytes backed by a plain ArrayBuffer, which is what WebCrypto and fetch accept. */
type Bytes = Uint8Array<ArrayBuffer>;

export function b64urlEncode(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlDecode(text: string): Bytes {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** HKDF extract-and-expand in one call, as WebCrypto offers it. */
async function hkdf(salt: Bytes, ikm: Bytes, info: Bytes, length: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8);
  return new Uint8Array(bits);
}

/** An uncompressed P-256 public key, the only form browsers hand over: 0x04 || X || Y. */
function isP256Point(bytes: Uint8Array): boolean {
  return bytes.length === 65 && bytes[0] === 0x04;
}

export interface Subscription {
  endpoint: string;
  /** The browser's public key, base64url. */
  p256dh: string;
  /** The browser's 16-byte secret, base64url. */
  auth: string;
}

/**
 * RFC 8291 section 3 and 4: one aes128gcm record holding the whole message.
 *
 * `fixed` exists for the test vector only - real sends always take a fresh
 * salt and a fresh key pair, and reusing either would be a serious mistake.
 */
export async function encryptPayload(
  sub: Pick<Subscription, 'p256dh' | 'auth'>,
  plaintext: Uint8Array,
  fixed?: { salt: Bytes; serverPrivate: string; serverPublic: string },
): Promise<Bytes> {
  const uaPublic = b64urlDecode(sub.p256dh);
  const authSecret = b64urlDecode(sub.auth);
  if (!isP256Point(uaPublic)) throw new Error('subscription key is not a P-256 public key');
  if (authSecret.length !== 16) throw new Error('subscription auth secret is not 16 bytes');

  let asPrivate: CryptoKey;
  let asPublic: Bytes;
  if (fixed) {
    const pub = b64urlDecode(fixed.serverPublic);
    asPrivate = await crypto.subtle.importKey(
      'jwk',
      { kty: 'EC', crv: 'P-256', d: fixed.serverPrivate, x: b64urlEncode(pub.slice(1, 33)), y: b64urlEncode(pub.slice(33, 65)), ext: true },
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      ['deriveBits'],
    );
    asPublic = pub;
  } else {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    asPrivate = pair.privateKey;
    asPublic = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
  }

  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey } as EcdhKeyDeriveParams, asPrivate, 256),
  );

  const keyInfo = concat(enc.encode('WebPush: info\0'), uaPublic, asPublic);
  const ikm = await hkdf(authSecret, shared, keyInfo, 32);

  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);

  // One record, so it ends with the last-record delimiter and needs no padding.
  const record = concat(plaintext, new Uint8Array([0x02]));
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, record));

  const rs = 4096;
  const header = concat(
    salt,
    new Uint8Array([(rs >>> 24) & 255, (rs >>> 16) & 255, (rs >>> 8) & 255, rs & 255]),
    new Uint8Array([asPublic.length]),
    asPublic,
  );
  return concat(header, sealed);
}

/** RFC 8292: the Authorization header that says these messages are ours. */
export async function vapidHeader(
  endpoint: string,
  keys: { publicKey: string; privateKey: string; subject: string },
  now = Math.floor(Date.now() / 1000),
): Promise<string> {
  const pub = b64urlDecode(keys.publicKey);
  if (!isP256Point(pub)) throw new Error('VAPID public key is not a P-256 public key');
  const signing = await crypto.subtle.importKey(
    'jwk',
    { kty: 'EC', crv: 'P-256', d: keys.privateKey, x: b64urlEncode(pub.slice(1, 33)), y: b64urlEncode(pub.slice(33, 65)), ext: true },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  const header = b64urlEncode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64urlEncode(
    enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: now + 12 * 3600, sub: keys.subject })),
  );
  const unsigned = `${header}.${claims}`;
  // WebCrypto signs ECDSA as raw r || s, which is exactly the JWS ES256 form.
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signing, enc.encode(unsigned)),
  );
  return `vapid t=${unsigned}.${b64urlEncode(sig)}, k=${keys.publicKey}`;
}

/**
 * Where a subscription may point.
 *
 * The browser chooses the endpoint and the customer's page passes it on, so
 * without a list this would be a way to make the shop's Worker POST to any URL
 * anyone liked. These are the services the browsers that support Web Push use.
 */
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/, // Chrome, Samsung, Opera, Android
  /^android\.googleapis\.com$/, // older Chrome on Android
  /^jmt17\.google\.com$/, // Chromium builds that are not Chrome
  /^updates\.push\.services\.mozilla\.com$/, // Firefox
  /^web\.push\.apple\.com$/, // Safari and iPhone Home Screen apps
  /^[a-z0-9-]+\.push\.apple\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/, // older Edge on Windows
];

export function allowedEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return false;
  return endpoint.length <= 1024 && PUSH_HOSTS.some((re) => re.test(url.hostname));
}

export function validSubscription(sub: unknown): sub is Subscription {
  if (!sub || typeof sub !== 'object') return false;
  const s = sub as Record<string, unknown>;
  if (typeof s.endpoint !== 'string' || !allowedEndpoint(s.endpoint)) return false;
  if (typeof s.p256dh !== 'string' || typeof s.auth !== 'string') return false;
  try {
    return isP256Point(b64urlDecode(s.p256dh)) && b64urlDecode(s.auth).length === 16;
  } catch {
    return false;
  }
}
