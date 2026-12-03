export {};

/**
 * Turning the owner's phone notifications on and off, from the dashboard's
 * prompt and from Settings › Phone notifications (src/lib/owner-push.ts).
 *
 * Uses the shop's one service worker (/sw.js), which already shows a
 * notification and opens its link when tapped.
 */
const keyBytes = (base64url: string): Uint8Array<ArrayBuffer> => {
  const b64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false;
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
}

const label = (): string => {
  const ua = navigator.userAgent;
  const device = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) ? 'iPad'
    : /Android/.test(ua) ? 'Android phone' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows computer' : 'This device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return browser && !/iPhone|iPad/.test(device) ? `${device} · ${browser}` : device;
};

const post = (body: unknown) =>
  fetch('/api/admin/push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const apple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = () => matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

async function current(): Promise<PushSubscription | null> {
  if (!supported()) return null;
  const reg = await navigator.serviceWorker.register('/sw.js').catch(() => null);
  return reg ? reg.pushManager.getSubscription().catch(() => null) : null;
}

async function turnOn(key: string): Promise<'on' | 'denied' | 'unsupported' | 'failed'> {
  if (!supported()) return 'unsupported';
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return 'denied';
  try {
    const reg = await navigator.serviceWorker.register('/sw.js');
    const serverKey = keyBytes(key);
    /*
     * A subscription made with another key - before the key changed - can
     * never be delivered to, so it is replaced rather than reused.
     */
    let sub = await reg.pushManager.getSubscription();
    if (sub && !sameKey(sub.options.applicationServerKey, serverKey)) {
      await sub.unsubscribe().catch(() => {});
      sub = null;
    }
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: serverKey });
    const res = await post({ action: 'on', subscription: sub.toJSON(), label: label() });
    return res.ok ? 'on' : 'failed';
  } catch {
    return 'failed';
  }
}

/* The dashboard's one-time prompt. */
const prompt = document.querySelector<HTMLElement>('[data-push-prompt]');
if (prompt) {
  void (async () => {
    const sub = await current();
    if (sub && Notification.permission === 'granted') return; // already on here
    if (!supported() && !(apple() && !standalone())) return;
    prompt.hidden = false;
    const note = prompt.querySelector<HTMLElement>('[data-push-note]');
    if (!supported() && note) {
      note.textContent = 'On iPhone, tap Share then Add to Home Screen, open the portal from its icon, and turn them on there.';
      prompt.querySelector<HTMLElement>('[data-push-on]')?.setAttribute('hidden', '');
    }
    prompt.querySelector('[data-push-on]')?.addEventListener('click', async () => {
      const result = await turnOn(prompt.dataset.key ?? '');
      if (note) note.textContent = result === 'on' ? 'Done - this device will hear about new orders and messages.'
        : result === 'denied' ? 'This browser is not allowing notifications. You can allow them in its settings.'
        : 'That did not work. Try again from Settings › Phone notifications.';
      if (result === 'on') window.setTimeout(() => (prompt.hidden = true), 2500);
    });
    prompt.querySelector('[data-push-dismiss]')?.addEventListener('click', async () => {
      prompt.hidden = true;
      await post({ action: 'dismiss' }).catch(() => {});
    });
  })();
}

/* Settings › Phone notifications. */
const panel = document.querySelector<HTMLElement>('[data-owner-push]');
if (panel) {
  const status = panel.querySelector<HTMLElement>('[data-push-status]');
  const onBtn = panel.querySelector<HTMLButtonElement>('[data-push-on]');
  const offBtn = panel.querySelector<HTMLButtonElement>('[data-push-off]');
  const testBtn = panel.querySelector<HTMLButtonElement>('[data-push-test]');
  const say = (text: string) => { if (status) status.textContent = text; };

  const render = async () => {
    if (!supported()) {
      say(apple() && !standalone()
        ? 'On iPhone: tap Share, then Add to Home Screen, and open the portal from its icon to turn notifications on.'
        : 'This browser cannot show notifications.');
      onBtn?.setAttribute('hidden', '');
      offBtn?.setAttribute('hidden', '');
      return;
    }
    const sub = await current();
    /* On only if the shop has this device's subscription, not merely if the browser has one. */
    let known: string[] = [];
    try { known = JSON.parse(panel.dataset.endpoints ?? '[]'); } catch { known = []; }
    const on = Boolean(sub && Notification.permission === 'granted' && known.includes(sub.endpoint));
    say(on ? `On for this ${label()}.` : Notification.permission === 'denied' ? 'Blocked in this browser’s settings.' : 'Off for this device.');
    onBtn?.toggleAttribute('hidden', on);
    offBtn?.toggleAttribute('hidden', !on);
    testBtn?.toggleAttribute('hidden', !on);
  };
  void render();

  onBtn?.addEventListener('click', async () => {
    const result = await turnOn(panel.dataset.key ?? '');
    if (result !== 'on') say(result === 'denied' ? 'This browser is not allowing notifications.' : 'That did not work - try again.');
    else location.reload();
  });
  offBtn?.addEventListener('click', async () => {
    const sub = await current();
    /*
     * Forgotten by the shop, but the browser's subscription is left alone: the
     * same one may be carrying this device's customer order updates.
     */
    if (sub) await post({ action: 'off', endpoint: sub.endpoint }).catch(() => {});
    location.reload();
  });
  testBtn?.addEventListener('click', async () => {
    const res = await post({ action: 'test' });
    const body = (await res.json().catch(() => ({}))) as { sent?: number };
    say(body.sent ? 'Sent - it should arrive in a few seconds.' : 'Nothing could be sent. Turn notifications off and on again.');
  });

  /* Each switch saves at once; the form is the no-script fallback's shape. */
  const form = panel.querySelector<HTMLFormElement>('[data-push-prefs]');
  const save = async () => {
    if (!form) return;
    const kinds: Record<string, boolean> = {};
    form.querySelectorAll<HTMLInputElement>('input[data-kind]').forEach((i) => (kinds[i.dataset.kind!] = i.checked));
    const val = (name: string) => form.querySelector<HTMLInputElement>(`[name="${name}"]`);
    await post({
      action: 'prefs',
      prefs: {
        kinds,
        quietFrom: val('quietFrom')?.value,
        quietTo: val('quietTo')?.value,
        muteTelegram: val('muteTelegram')?.checked,
        summaryReviews: val('summaryReviews')?.checked,
        summaryOutOfStock: val('summaryOutOfStock')?.checked,
      },
    });
    const saved = form.querySelector<HTMLElement>('[data-saved]');
    if (saved) {
      saved.hidden = false;
      window.setTimeout(() => (saved.hidden = true), 1600);
    }
  };
  form?.addEventListener('change', () => void save());
  form?.addEventListener('submit', (e) => { e.preventDefault(); void save(); });

  panel.querySelectorAll<HTMLButtonElement>('[data-device-remove]').forEach((b) =>
    b.addEventListener('click', async () => {
      await post({ action: 'remove', id: Number(b.dataset.deviceRemove) });
      b.closest('li')?.remove();
    }),
  );
}
