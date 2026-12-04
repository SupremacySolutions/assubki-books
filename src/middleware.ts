import { defineMiddleware } from 'astro:middleware';
import { env } from 'cloudflare:workers';
import { slugForLegacy } from './lib/db';
import { authenticate, adminLocked, passwordFallbackActive } from './lib/admin-auth';
import { maintenanceNotice } from './lib/maintenance';

/**
 * Old WooCommerce URLs keep working.
 *
 * The Telegram channel has been posting /product/<slug>/ links for months and
 * those messages are permanent, so those links must land on the new page
 * rather than a 404. Slugs were percent-encoded Arabic, which is why each book
 * kept its `legacy_slug`.
 */
export const onRequest = defineMiddleware(async (context, next) => {
  const { pathname } = context.url;

  /*
   * A fresh nonce per request, minted before anything renders so the pages can
   * stamp it on their inline scripts and the header can name it afterwards.
   *
   * This is what lets the policy drop `'unsafe-inline'`. With it, the CSP did
   * not stop injected inline script at all - the header looked like protection
   * without being any. Script that arrives through an injection has no way to
   * know this number, so it does not run.
   */
  context.locals.cspNonce = crypto.randomUUID().replace(/-/g, '');

  /*
   * One canonical address, and only one front door.
   *
   * Several hostnames reach this Worker - the apex, `www`, and the
   * `workers.dev` address it was first deployed to. Left alone, the whole shop
   * exists at each of them, each naming itself canonical, **and so does the
   * portal**. That last part is the reason this is not merely an SEO tidy-up:
   * anything bound to the custom domain - a firewall rule, a rate limit, and
   * Cloudflare Access when it is switched on - is bound to a hostname, and the
   * `workers.dev` address would go on serving `/admin` around all of it.
   *
   * Plain `http://` counts as another front door. Cloudflare hands the Worker
   * the scheme the visitor used, and the zone does not upgrade it, so
   * http://assubkibooks.co.uk/ served the whole shop with a canonical tag
   * naming the http address - a second copy of every page for Google to choose
   * between. The HSTS header only helps a browser that has already been here
   * over https; a crawler arriving from an old link never has.
   *
   * Development hosts are left alone so `localhost` still works.
   */
  const host = context.url.hostname;
  const canonical = 'assubkibooks.co.uk';
  const isDev = host === 'localhost' || host === '127.0.0.1' || host.endsWith('.local');

  if (!isDev && (host !== canonical || context.url.protocol !== 'https:')) {
    return context.redirect(`https://${canonical}${pathname}${context.url.search}`, 301);
  }

  /*
   * One address per page, without a trailing slash.
   *
   * Astro answers `/catalogue/` and `/catalogue` alike, and the canonical tag
   * follows the address asked for, so each page had a second copy that named
   * itself canonical. Every link the shop prints has no slash, so that is the
   * one kept. Reads only: a form posting to a slashed address must not be
   * turned into a GET and lose its body, and the API is never linked to.
   */
  if (
    pathname.length > 1 &&
    pathname.endsWith('/') &&
    (context.request.method === 'GET' || context.request.method === 'HEAD') &&
    !pathname.startsWith('/api/') &&
    // The old WooCommerce addresses all end in a slash; they have their own
    // redirects below and should take one hop, not two.
    !/^\/(product|product-category|shop|my-account|cart)(\/|$)/.test(pathname)
  ) {
    // Leading slashes collapsed too: `//evil.example/` stripped to
    // `//evil.example` is a protocol-relative Location, an open redirect.
    const tidy = `/${pathname.replace(/^\/+|\/+$/g, '')}`;
    return context.redirect(`${tidy}${context.url.search}`, 301);
  }

  // ---------------------------------------------------------------------
  // The portal. Guarded here rather than per-page so a new admin route
  // cannot be added without protection by simply forgetting to add it.
  // ---------------------------------------------------------------------
  if (pathname === '/admin' || pathname.startsWith('/admin/') || pathname.startsWith('/api/admin/')) {
    const isLoginRoute = pathname === '/admin/login' || pathname === '/api/admin/login';

    if (adminLocked()) {
      return new Response(
        'The portal is not configured yet. Set up Cloudflare Access, or set an ADMIN_PASSWORD secret.',
        { status: 503, headers: { 'Content-Type': 'text/plain' } },
      );
    }

    if (!isLoginRoute) {
      const identity = await authenticate(context.request);
      if (!identity) {
        // Access shows its own login screen, so an unauthenticated request can
        // only really reach here on the interim password path.
        if (passwordFallbackActive()) {
          return context.redirect(`/admin/login?next=${encodeURIComponent(pathname)}`, 302);
        }
        return new Response('Not authorised.', { status: 403 });
      }
      context.locals.admin = identity;
    }
  }

  /*
   * The shop can be closed without the portal closing with it.
   *
   * `/order` stays open on purpose: somebody waiting on books they have
   * already paid for should not hit a wall because the shop is being worked
   * on, and the link in their email and their Telegram must keep working. So
   * does `/img`, or the order page would lose its covers.
   *
   * 503 with Retry-After rather than 200, so a crawler treats it as temporary
   * and does not start dropping the shop from its index.
   */
  const stillOpen =
    /*
     * The portal by path, not by whether the request is already signed in.
     * Keying it on `locals.admin` locked the sign-in page itself behind the
     * closed sign - so closing the shop and then signing out left no way back
     * in to open it again.
     */
    pathname === '/admin' ||
    pathname.startsWith('/admin/') ||
    pathname.startsWith('/api/admin/') ||
    pathname.startsWith('/order') ||
    /*
     * The routes an existing order needs - status, cancel, lookup, messages,
     * the proof reader - and not the one that creates a new one.
     *
     * `/api/orders` was allowed by prefix, which meant a stale checkout tab or
     * a scripted client could go on placing orders while the shop was closed:
     * stock reserved and the owner given work, in the window they had shut the
     * shop precisely to avoid.
     */
    pathname.startsWith('/api/orders/') ||
    /*
     * The bot, for the same customers. Closing the shop used to close this
     * too: Telegram got the closed sign, retried it for a day and then threw
     * the updates away - every message and payment screenshot sent while the
     * shop was being worked on, gone without anybody being told.
     */
    pathname.startsWith('/api/telegram/') ||
    // Resend's reports of bounces, which it would otherwise retry and drop.
    pathname === '/api/email-events' ||
    pathname.startsWith('/img/') ||
    pathname.startsWith('/_astro/') ||
    pathname === '/favicon.svg' ||
    pathname === '/robots.txt';

  if (!stillOpen) {
    const notice = await maintenanceNotice();
    if (notice) {
      return new Response(closedPage(notice), {
        status: 503,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Retry-After': '3600',
          'Cache-Control': 'no-store',
        },
      });
    }
  }

  const product = /^\/product\/([^/]+)\/?$/.exec(pathname);
  if (product) {
    // The stored legacy slug is percent-encoded exactly as WooCommerce had it,
    // so try the raw form first and the decoded form as a fallback.
    const raw = product[1];
    let slug = await slugForLegacy(raw);
    if (!slug) {
      try {
        slug = await slugForLegacy(decodeURIComponent(raw));
      } catch {
        /* malformed escape sequence - fall through to the catalogue */
      }
    }
    return context.redirect(slug ? `/book/${slug}` : '/catalogue', 301);
  }

  const category = /^\/product-category\/(.+?)\/?$/.exec(pathname);
  if (category) return context.redirect(`/catalogue/${category[1]}`, 301);

  // The old WooCommerce pages. Note /checkout is deliberately absent: this
  // site has its own /checkout, and redirecting it would swallow the route.
  if (/^\/(shop|my-account)\/?$/.test(pathname)) return context.redirect('/catalogue', 301);
  if (/^\/cart\/?$/.test(pathname)) return context.redirect('/basket', 301);

  /*
   * A database the shop cannot reach becomes a closed sign, not a stack trace.
   *
   * Every customer page reads D1, so when D1 stops answering - it has a daily
   * row-read allowance, and an outage is an outage - every one of them fails
   * at once and the shop serves raw 500s to customers. That reads as broken
   * rather than busy, and a crawler treats it as broken too.
   *
   * The 500 is only turned into a closed sign once the database has been asked
   * directly and refused to answer. A genuine bug still returns its 500 and
   * still gets logged: disguising defects as maintenance is how they survive.
   * The probe costs nothing on the healthy path because nothing reaches it.
   */
  let response: Response;
  try {
    response = await next();
  } catch (err) {
    if (await databaseReachable()) throw err;
    return offlinePage();
  }
  if (response.status === 500 && !(await databaseReachable())) return offlinePage();

  return withSecurityHeaders(response, context.url.protocol === 'https:', context.locals.cspNonce);
});

/**
 * Headers every response carries. There were none at all.
 *
 * **Inline scripts run on a nonce, not on trust.** Every `is:inline` block in
 * this codebase carries the per-request nonce minted above; a script that
 * arrives through an injection cannot know that number, so the browser refuses
 * it. That is the protection `'unsafe-inline'` was quietly giving up.
 *
 * `style-src` keeps `'unsafe-inline'`, which is a far smaller thing: inline
 * *style attributes* cannot take a nonce at all, and the worst an injected one
 * does is make the page ugly.
 *
 * The rest:
 *
 * - `frame-ancestors 'none'` - the site cannot be framed, so it cannot be
 *   clickjacked. This is what replaces X-Frame-Options.
 * - `form-action 'self'` - an injected form cannot post the owner's session
 *   or a customer's address to somebody else's server.
 * - `base-uri 'self'` - a `<base>` tag cannot be used to re-point every
 *   relative URL on the page.
 * - `object-src 'none'` - no plugins, ever.
 * - `default-src`/`connect-src 'self'` - nothing loads or calls out to another
 *   origin, which is true today: the site fetches nothing external.
 *
 */
function withSecurityHeaders(response: Response, secure: boolean, nonce: string): Response {
  // Astro returns immutable responses for some routes; cloning the headers is
  // the only way to add to them without throwing.
  const headers = new Headers(response.headers);

  headers.set(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      /*
       * Our own `is:inline` blocks carry the nonce. Astro's bundles are
       * separate files (see assetsInlineLimit in astro.config), so 'self'
       * covers them - which is why nothing here needs 'unsafe-inline'.
       *
       * `wasm-unsafe-eval` is what lets the portal's background remover run at
       * all. Chromium refuses to compile any WebAssembly module once a CSP is
       * present unless script-src grants this, so onnxruntime-web threw on
       * every attempt and the dialog reported "could not do that here" -
       * while Safari and Firefox, which do not gate wasm on script-src, ran it
       * fine. That is the whole of "it works sometimes".
       *
       * It is far narrower than it sounds: it permits compiling wasm and
       * nothing else. `eval` and `new Function` stay refused, which is the
       * property that matters - a script injected into this site still cannot
       * turn a string into code.
       */
      `script-src 'self' 'nonce-${nonce}' 'wasm-unsafe-eval'`,
      "style-src 'self' 'unsafe-inline'",
      // The 62x30 official attribution image is shown beside Google Books
      // cover results. Candidate covers themselves remain on our id-only proxy.
      "img-src 'self' data: blob: https://books.google.com",
      "font-src 'self'",
      /*
       * `api.postcodes.io` is the one exception, and it is a deliberate one:
       * checkout offers to fill in a town from a UK postcode. It is Ordnance
       * Survey open data, free and keyless, and only a postcode goes out - no
       * name, no address, nothing that identifies anybody. Adding it does not
       * change the site's position on cookies and consent.
       */
      "connect-src 'self' https://api.postcodes.io",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "object-src 'none'",
    ].join('; '),
  );
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');

  // Only over HTTPS - sent on a plain connection it is ignored, and in
  // development it would pin localhost to a scheme it does not serve.
  if (secure) {
    headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Can the database be reached at all?
 *
 * The probe has to read a row, and that is not an oversight. The first version
 * asked `SELECT 1` on the grounds that reading no rows costs nothing - but
 * D1's daily allowance is counted in rows read, so a query that reads none is
 * still answered perfectly happily after the allowance is gone. It reported a
 * healthy database throughout an outage, which is the one moment it existed
 * for. Reading a single row costs one row against the allowance, and only on
 * a path where a page has already failed.
 */
async function databaseReachable(): Promise<boolean> {
  try {
    await env.DB.prepare('SELECT id FROM books WHERE deleted_at IS NULL LIMIT 1').first();
    return true;
  } catch {
    return false;
  }
}

/** The closed sign shown when the database is the thing that is down. */
function offlinePage(): Response {
  return new Response(
    closedPage(
      'We are briefly offline for maintenance and will be back very shortly.\nThank you for your patience.',
    ),
    {
      status: 503,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Retry-After': '900',
        'Cache-Control': 'no-store',
      },
    },
  );
}

/**
 * What a customer sees while the shop is closed.
 *
 * Written out here rather than as a page, because a page would go through the
 * same rendering that may itself be what is being worked on - and a
 * maintenance screen that cannot render is not much of a maintenance screen.
 */
function closedPage(message: string): string {
  const safe = message
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Back shortly - As-Subkī Books</title>
<style>
  body { margin:0; min-height:100vh; display:grid; place-items:center; padding:2rem;
         background:#f5f4f0; color:#1a1a18;
         font-family:ui-serif, Georgia, serif; }
  main { max-width:34rem; text-align:center; }
  h1 { font-size:1.7rem; font-weight:600; margin:0 0 .75rem; }
  p { font-size:1.05rem; line-height:1.65; color:#4a4a45; margin:0 0 1rem;
      font-family:ui-sans-serif, system-ui, sans-serif; white-space:pre-line; }
  a { color:#184485; }
</style>
</head><body><main>
<h1>مكتبة السبكي · As-Subkī Books</h1>
<p>${safe}</p>
<p style="font-size:.95rem">If you have an order with us, the link in your email still works.</p>
</main></body></html>`;
}
