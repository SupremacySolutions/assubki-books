/*
 * When to invite someone to add the shop to their home screen.
 *
 * Asked once, at a moment with a reason behind it, and never nagging:
 *
 *   - Shown right after a request is sent (the order page with ?sent=1), or the
 *     second time this phone opens an order page - someone with an order has a
 *     reason to come back.
 *   - Never on a first visit, in the basket or at checkout, inside the
 *     installed app, on a computer, or in a browser that cannot do it (the
 *     in-app browsers of Instagram, Facebook and the like).
 *   - "Not now" (or closing it) keeps it quiet for 30 days; the second time,
 *     it never asks again on this phone. The footer link stays for anyone who
 *     changes their mind.
 *
 * Remembered in this browser only. Nothing is sent anywhere.
 */

const KEY = 'asb-install';
const QUIET_MS = 30 * 24 * 3600 * 1000;

interface State {
  dismissed: number;
  until: number;
  orderViews: number;
}

interface InstallEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

function load(): State {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return { dismissed: Number(s.dismissed) || 0, until: Number(s.until) || 0, orderViews: Number(s.orderViews) || 0 };
  } catch {
    return { dismissed: 0, until: 0, orderViews: 0 };
  }
}

function save(s: State): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* private mode: it may ask again next time, which is the lesser harm */
  }
}

const standalone =
  matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;
const ua = navigator.userAgent;
const apple = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
// Only Safari itself offers Add to Home Screen with these steps.
const appleSafari = apple && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|GSA|Instagram|FBAN|FBAV|Line\/|Snapchat|TikTok/.test(ua);
const phone = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820;

const dialog = document.querySelector<HTMLDialogElement>('#install-app');
const android = dialog?.querySelector<HTMLElement>('[data-install-android]');
const ios = dialog?.querySelector<HTMLElement>('[data-install-ios]');
const footerLinks = [...document.querySelectorAll<HTMLElement>('[data-install-open]')];

let deferred: InstallEvent | null = null;
let installedNow = false;

/** Which version this phone can use right now, if any. */
function kind(): 'android' | 'ios' | null {
  if (standalone || !phone) return null;
  if (deferred) return 'android';
  if (appleSafari) return 'ios';
  return null;
}

function open(): boolean {
  const k = kind();
  if (!dialog || !k) return false;
  if (android) android.hidden = k !== 'android';
  if (ios) ios.hidden = k !== 'ios';
  dialog.showModal();
  return true;
}

function showFooterLinks(): void {
  const can = kind() !== null;
  for (const link of footerLinks) link.hidden = !can;
}

/** Whether this page view is a good moment to ask. */
function moment(): boolean {
  const s = load();
  if (s.dismissed >= 2 || Date.now() < s.until) return false;
  const onOrder = Boolean(document.querySelector('[data-save-order]'));
  if (!onOrder) return false;
  const justSent = new URLSearchParams(location.search).get('sent') === '1';
  return justSent || s.orderViews >= 2;
}

// Count order-page visits; the second is the moment, unless one just sent.
if (document.querySelector('[data-save-order]')) {
  const s = load();
  s.orderViews += 1;
  save(s);
}

let asked = false;
function maybeAsk(): void {
  if (asked || !moment()) return;
  // A moment after the page settles, so it does not land on top of the
  // "Request sent" confirmation before anyone has read it.
  asked = true;
  setTimeout(() => open(), 2500);
}

window.addEventListener('beforeinstallprompt', (event) => {
  // Hold the browser's own mini-bar back and offer ours at a better moment.
  event.preventDefault();
  deferred = event as InstallEvent;
  showFooterLinks();
  maybeAsk();
});

window.addEventListener('appinstalled', () => {
  installedNow = true;
  deferred = null;
  showFooterLinks();
  if (dialog?.open) dialog.close();
});

dialog?.querySelector('[data-install-go]')?.addEventListener('click', async () => {
  if (!deferred) return;
  const event = deferred;
  deferred = null;
  await event.prompt();
  const choice = await event.userChoice.catch(() => ({ outcome: 'dismissed' as const }));
  if (choice.outcome === 'accepted') installedNow = true;
  dialog.close();
});

for (const later of dialog?.querySelectorAll<HTMLButtonElement>('[data-install-later]') ?? []) {
  later.addEventListener('click', () => dialog?.close());
}

// However it was put away - Not now, Got it, the cross, the backdrop, Esc -
// that counts as "not now", unless they installed.
dialog?.addEventListener('close', () => {
  if (installedNow) return;
  const s = load();
  s.dismissed += 1;
  s.until = Date.now() + QUIET_MS;
  save(s);
});

for (const link of footerLinks) {
  link.addEventListener('click', (event) => {
    event.preventDefault();
    open();
  });
}

showFooterLinks();
// iPhone Safari never sends the install event, so its moment is decided now.
if (appleSafari) maybeAsk();

export {};
