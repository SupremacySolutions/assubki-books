import { count } from './basket';

/**
 * Counts this page view, anonymously and without cookies (src/lib/traffic.ts).
 *
 * One beacon on load, one more on a book page so the portal can show which
 * books are looked at, and one the first time this page adds to the basket.
 * Nothing is stored in the browser.
 */
const send = (k: string, extra: Record<string, unknown> = {}) => {
  try {
    const body = JSON.stringify({
      k,
      p: location.pathname,
      r: document.referrer || null,
      u: new URLSearchParams(location.search).get('utm_source'),
      ...extra,
    });
    if (!navigator.sendBeacon?.('/api/hit', new Blob([body], { type: 'text/plain' }))) {
      void fetch('/api/hit', { method: 'POST', body, keepalive: true }).catch(() => {});
    }
  } catch {
    /* never in the way */
  }
};

send('view');
const bookId = Number(document.querySelector<HTMLElement>('[data-hit-book]')?.dataset.hitBook);
if (Number.isInteger(bookId) && bookId > 0) send('book', { b: bookId });

let lastCount = count();
let added = false;
document.addEventListener('basket:change', (event) => {
  const now = count((event as CustomEvent<Record<string, number>>).detail ?? {});
  if (now > lastCount && !added) {
    added = true;
    send('basket');
  }
  lastCount = now;
});
