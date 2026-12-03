/*
 * 41. Portal layout at phone and desktop widths.
 *
 * Opt-in: runs only when ASSUBKI_E2E_CHROME names a Chrome binary and
 * PORTAL_LAYOUT_SHOTS names a folder for screenshots. Named to run last, so
 * the pages carry the other suites' data rather than empty states.
 *
 * Each portal page is opened at 390 px and 1440 px. The check fails when the
 * page scrolls sideways, or when text in a table cell or flex row spills
 * out of its box; the screenshots are for a person to look at.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { suite, one, adminCookie, SITE } from '../lib/e2e-helpers.mjs';
import { managed } from '../lib/managed-process.mjs';

export const name = 'portal-layout';

const WIDTHS = [
  { label: 'phone', width: 390, height: 844, mobile: true },
  { label: 'desktop', width: 1440, height: 900, mobile: false },
];

async function pages() {
  const order = await one("SELECT ref FROM orders ORDER BY id DESC LIMIT 1");
  const book = await one("SELECT id FROM books WHERE deleted_at IS NULL AND shipment_id IS NULL ORDER BY id DESC LIMIT 1");
  const shipment = await one('SELECT id FROM shipments ORDER BY id DESC LIMIT 1');
  const preorder = await one('SELECT id FROM preorders ORDER BY id DESC LIMIT 1');
  const sale = await one('SELECT id FROM sales ORDER BY id DESC LIMIT 1');
  return [
    '/admin', '/admin/orders', order.ref && `/admin/orders/${order.ref}`, '/admin/messages',
    order.ref && `/admin/messages?open=${order.ref}`, '/admin/books', book.id && `/admin/books/${book.id}`,
    '/admin/shelves', '/admin/front-page', '/admin/shipments', shipment.id && `/admin/shipments/${shipment.id}`,
    '/admin/preorders', preorder.id && `/admin/preorders?id=${preorder.id}`, '/admin/sales', sale.id && `/admin/sales/${sale.id}`,
    '/admin/requests', '/admin/reviews', '/admin/invoices',
    ...['shop', 'payments', 'messages', 'notifications', 'signin', 'health'].map((s) => `/admin/settings?s=${s}`),
  ].filter(Boolean);
}

/* Runs in the page: what spills, if anything. */
const PROBE = `(() => {
  const doc = document.documentElement;
  const out = [];
  if (!document.querySelector('#main')) return ['the page did not load: ' + document.title];
  if (doc.scrollWidth > window.innerWidth + 1) out.push('page scrolls sideways: ' + doc.scrollWidth + 'px in ' + window.innerWidth + 'px');
  const name = (el) => (el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + ' "' + (el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 40) + '"');
  for (const el of document.querySelectorAll('td, th, li, a, button, span, p, h1, h2, h3, dd, dt, label')) {
    if (!el.offsetParent || el.closest('[hidden], .sr-only, .skip, [aria-hidden="true"], [inert], nav, dialog, [role="dialog"]')) continue;
    /* Navigation and the More sheet are checked by eye in the screenshots; wholly
     * off screen is a closed drawer or a skip link, by design. */
    const box = el.getBoundingClientRect();
    if (box.right <= 0 || box.left >= window.innerWidth) continue;
    const scroller = el.closest('.overflow-x-auto, .overflow-auto, [data-scroll-x]');
    const style = getComputedStyle(el);
    if (style.overflowX !== 'visible' || style.textOverflow === 'ellipsis') continue;
    if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0 && !scroller) out.push('text spills out of ' + name(el));
    const r = el.getBoundingClientRect();
    if (!scroller && r.width > 0 && (r.right > window.innerWidth + 1 || r.left < -1)) out.push('off screen: ' + name(el));
  }
  return [...new Set(out)].slice(0, 12);
})()`;

export default async function () {
  const t = suite('41. Portal layout at 390 and 1440 px');
  const chrome = process.env.ASSUBKI_E2E_CHROME;
  const dir = process.env.PORTAL_LAYOUT_SHOTS;
  if (!chrome || !dir) {
    t.note('Set ASSUBKI_E2E_CHROME and PORTAL_LAYOUT_SHOTS to check every portal page at phone and desktop width.');
    return;
  }
  await mkdir(dir, { recursive: true });

  const profile = `${process.cwd()}/portal-layout-chrome`;
  const browser = managed(chrome, [
    '--headless', '--disable-background-networking', '--no-first-run', '--hide-scrollbars',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
  ], { stdio: 'ignore' });
  let socket;
  try {
    const port = await Promise.race([
      browser.exited.then((code) => { throw new Error(`Chrome exited (${code})`); }),
      (async () => {
        for (let attempt = 0; attempt < 100; attempt++) {
          try { return (await readFile(`${profile}/DevToolsActivePort`, 'utf8')).split('\n')[0]; }
          catch (error) { if (error.code !== 'ENOENT') throw error; }
          await delay(100);
        }
        throw new Error('Chrome DevTools did not become ready');
      })(),
    ]);
    const tabs = await fetch(`http://127.0.0.1:${port}/json/list`).then((res) => res.json());
    socket = new WebSocket(tabs.find((tab) => tab.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', () => reject(new Error('Chrome DevTools connection failed')), { once: true });
    });
    let id = 0;
    const call = (method, params = {}) => new Promise((resolve, reject) => {
      const requestId = ++id;
      const timeout = setTimeout(() => { socket.removeEventListener('message', onMessage); reject(new Error(`${method} timed out`)); }, 30000);
      const onMessage = ({ data }) => {
        const message = JSON.parse(data);
        if (message.id !== requestId) return;
        clearTimeout(timeout);
        socket.removeEventListener('message', onMessage);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      };
      socket.addEventListener('message', onMessage);
      socket.send(JSON.stringify({ id: requestId, method, params }));
    });

    await call('Page.enable');
    await call('Network.enable');
    await call('Network.setExtraHTTPHeaders', { headers: { Cookie: adminCookie() } });

    for (const path of await pages()) {
      for (const w of WIDTHS) {
        await call('Emulation.setDeviceMetricsOverride', { width: w.width, height: w.height, deviceScaleFactor: 1, mobile: w.mobile });
        await call('Page.navigate', { url: `${SITE}${path}` });
        for (let i = 0; i < 50; i++) {
          const ready = await call('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true });
          if (ready.result.value === 'complete') break;
          await delay(100);
        }
        /* Wait out the loading splash (global.css .page-transition). */
        for (let i = 0; i < 40; i++) {
          const busy = await call('Runtime.evaluate', {
            expression: "!!document.querySelector('.page-transition.is-loading, .page-transition.is-active')", returnByValue: true });
          if (!busy.result.value) break;
          await delay(100);
        }
        await delay(500);
        const { result } = await call('Runtime.evaluate', { expression: PROBE, returnByValue: true });
        const problems = result.value ?? [];
        t.ok(problems.length === 0, `${path} fits at ${w.width}px`, problems.join(' | '));
        const { result: h } = await call('Runtime.evaluate', { expression: 'document.documentElement.scrollHeight', returnByValue: true });
        const height = Math.min(Number(h.value) || w.height, w.mobile ? 4200 : 2600);
        const shot = await call('Page.captureScreenshot', {
          format: 'png', captureBeyondViewport: true,
          clip: { x: 0, y: 0, width: w.width, height, scale: 1 },
        });
        const file = `${w.label}-${path.replace(/^\/admin\/?/, 'dashboard ').replace(/[^\w-]+/g, '_').replace(/^_|_$/g, '')}.png`;
        await writeFile(`${dir}/${file}`, Buffer.from(shot.data, 'base64'));
      }
    }
  } finally {
    socket?.close();
    await browser.stop?.();
  }
}
