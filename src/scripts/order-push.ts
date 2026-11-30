/*
 * "Get a notification when this order changes", on the order page.
 *
 * The card arrives hidden and is shown only once this browser is known to be
 * able to do it. Permission is asked on the button press and never on page
 * load: a prompt nobody asked for is the one everybody blocks.
 *
 * Whether this order is "on" in this browser is remembered locally against the
 * subscription's endpoint, because the same browser subscription can follow
 * several orders and the server is not asked on every page view.
 */

/** A refusal the server explained in words meant for the customer. */
class Refused extends Error {}

const card = document.querySelector<HTMLElement>('[data-push]');
if (card) void setUp(card);

function remember(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* private mode: the card just forgets between visits */
  }
}

function recall(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const b64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false;
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
}

async function setUp(card: HTMLElement) {
  const key = card.dataset.pushKey ?? '';
  const ref = card.dataset.ref ?? '';
  const token = card.dataset.t ?? '';
  const title = card.querySelector<HTMLElement>('[data-push-title]')!;
  const note = card.querySelector<HTMLElement>('[data-push-note]')!;
  const button = card.querySelector<HTMLButtonElement>('[data-push-toggle]')!;
  const stored = `asb-push-${ref}`;

  const say = (heading: string, detail: string) => {
    title.textContent = heading;
    note.textContent = detail;
  };

  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if (!supported) {
    // Safari on an iPhone or iPad has notifications only for Home Screen apps.
    const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const standalone = matchMedia('(display-mode: standalone)').matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true;
    if (apple && !standalone) {
      say(
        'Notifications on iPhone',
        `In Safari, tap Share, then Add to Home Screen. Open As-Subkī Books from your Home Screen, find this order with its reference ${ref}, and turn them on there.`,
      );
      card.hidden = false;
    }
    return;
  }

  if (Notification.permission === 'denied') {
    say('Notifications are off here', 'This browser is not allowing notifications from this site - in a private window it cannot. If you blocked them, you can allow them in its settings.');
    card.hidden = false;
    return;
  }

  let registration: ServiceWorkerRegistration;
  try {
    registration = await navigator.serviceWorker.register('/sw.js');
  } catch {
    return; // Leave the card hidden: the button could not work.
  }

  const serverKey = keyBytes(key);
  const existing = await registration.pushManager.getSubscription().catch(() => null);
  let on = Boolean(existing && Notification.permission === 'granted' && recall(stored) === existing.endpoint);

  const render = () => {
    if (on) {
      say('Notifications are on for this order', 'This device will tell you when anything changes, or when we write to you.');
      button.textContent = 'Turn off';
      button.classList.replace('btn-primary', 'btn-ghost');
    } else {
      say('Get a notification when this order changes', 'No app needed - it arrives like a message.');
      button.textContent = 'Turn on';
      button.classList.replace('btn-ghost', 'btn-primary');
    }
    button.hidden = false;
  };

  const send = async (body: Record<string, unknown>) => {
    const res = await fetch('/api/orders/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ ref, t: token, ...body }),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok || !data.ok) throw data.error ? new Refused(data.error) : new Error('failed');
  };

  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      if (!on) {
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') {
          if (permission === 'denied') {
            say('Notifications are off here', 'This browser is not allowing notifications from this site - in a private window it cannot. If you blocked them, you can allow them in its settings.');
            button.hidden = true;
          } else {
            note.textContent = 'Not turned on. Press the button again if you change your mind.';
          }
          return;
        }
        let subscription = await registration.pushManager.getSubscription();
        // A subscription made for a different key cannot carry our messages.
        if (subscription && !sameKey(subscription.options.applicationServerKey, serverKey)) {
          await subscription.unsubscribe();
          subscription = null;
        }
        subscription ??= await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: serverKey,
        });
        await send({ action: 'on', subscription: subscription.toJSON() });
        remember(stored, subscription.endpoint);
        on = true;
      } else {
        const subscription = await registration.pushManager.getSubscription();
        if (subscription) await send({ action: 'off', endpoint: subscription.endpoint });
        remember(stored, null);
        on = false;
      }
      render();
    } catch (err) {
      note.textContent = err instanceof Refused ? err.message : 'That did not work. Please try again in a moment.';
    } finally {
      button.disabled = false;
    }
  });

  render();
  card.hidden = false;
}
