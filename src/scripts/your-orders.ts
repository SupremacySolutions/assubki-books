/**
 * "Your orders", remembered on this device.
 *
 * There are no accounts, and the order page is reached by a private link in
 * the confirmation email. Customers who had lost that email had to type a
 * reference and an address. Every order page this browser opens is now noted
 * here - its reference, its private link, what it is waiting on - the same
 * way the basket is kept, so the Orders tab can list them and reopen any of
 * them in one tap.
 *
 * Only what the page already put in its own URL is stored, on the customer's
 * own device, and it can be cleared from the list. Nothing is sent anywhere.
 */

const KEY = 'asb-your-orders';
const MAX = 20;

export interface SavedOrder {
  ref: string;
  t: string;
  /** The heading the order page showed, e.g. "Awaiting payment". */
  label: string;
  /** Short line under it: "3 books · £18.95". */
  summary: string;
  /** Whether the customer has something to do: pay, reply, collect. */
  action: string | null;
  tone: string;
  at: number;
  /** The order's status when this was saved, to notice when it has moved. */
  status?: string;
  /** Whether `action` is something the customer must do (pay, collect, read). */
  todo?: boolean;
}

function read(): SavedOrder[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((o) => o && typeof o.ref === 'string' && typeof o.t === 'string') : [];
  } catch {
    return [];
  }
}

function write(list: SavedOrder[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX)));
  } catch {
    /* private browsing: the list is a convenience, the email link still works */
  }
}

/* An order page announces itself with [data-save-order]. */
const here = document.querySelector<HTMLElement>('[data-save-order]');
if (here?.dataset.ref && here.dataset.t) {
  const entry: SavedOrder = {
    ref: here.dataset.ref,
    t: here.dataset.t,
    label: here.dataset.label ?? '',
    summary: here.dataset.summary ?? '',
    action: here.dataset.action || null,
    tone: here.dataset.tone ?? 'wait',
    at: Date.now(),
    status: here.dataset.status,
    todo: here.dataset.todo === '1',
  };
  write([entry, ...read().filter((o) => o.ref !== entry.ref)]);
}

/* The badge on the Orders tab: orders waiting on the customer to do something.
   "Track the parcel" is on the list but is not a to-do. Entries saved before
   `todo` existed fall back to whether they had an action. */
function badge(): void {
  const waiting = read().filter((o) => (o.todo ?? Boolean(o.action))).length;
  for (const el of document.querySelectorAll<HTMLElement>('[data-orders-count]')) {
    el.textContent = String(waiting);
    el.hidden = waiting === 0;
  }
}
badge();

/* The list itself, on the order look-up page. */
const mount = document.querySelector<HTMLElement>('[data-your-orders]');
if (mount) {
  paint(mount);
  void refresh(mount);
}

/*
 * Each entry is what the order looked like on the last visit, so a list opened
 * days later would still say "Pay £16.95" after the payment arrived. Opening
 * the list asks the order's own status endpoint - the same one the order page
 * polls - once per saved order, and marks the ones that have moved since.
 * Without `since`, that endpoint reads nothing and marks nothing read.
 */
async function refresh(root: HTMLElement): Promise<void> {
  const list = read();
  if (!list.length) return;
  const answers = await Promise.all(
    list.map(async (o) => {
      try {
        const res = await fetch(`/api/orders/status?ref=${encodeURIComponent(o.ref)}&t=${encodeURIComponent(o.t)}`);
        if (!res.ok) return undefined;
        return (await res.json()) as { status: string | null; unread?: number };
      } catch {
        return undefined; // Offline: keep what we have.
      }
    }),
  );
  const next: SavedOrder[] = [];
  for (const [i, o] of list.entries()) {
    const answer = answers[i];
    if (answer && answer.status === null) continue; // gone, or the link no longer works
    if (answer?.status && o.status && answer.status !== o.status) {
      next.push({ ...o, status: answer.status, label: 'Updated since your last visit', action: 'See what changed', todo: false, tone: 'wait' });
    } else if (answer && (answer.unread ?? 0) > 0) {
      next.push({ ...o, action: 'Read the new message', todo: true });
    } else {
      next.push(o);
    }
  }
  write(next);
  paint(root);
  badge();
}

function paint(root: HTMLElement): void {
  const list = read();
  root.hidden = list.length === 0;
  const ul = root.querySelector<HTMLElement>('[data-your-orders-list]');
  if (!ul) return;
  ul.replaceChildren(
    ...list.map((o) => {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.href = `/order?ref=${encodeURIComponent(o.ref)}&t=${encodeURIComponent(o.t)}`;
      a.className = `your-order your-order--${o.tone}`;

      const top = document.createElement('span');
      top.className = 'your-order-top';
      const label = document.createElement('span');
      label.className = 'your-order-label';
      label.textContent = o.label || 'Order';
      const ref = document.createElement('span');
      ref.className = 'your-order-ref';
      ref.textContent = o.ref;
      top.appendChild(label);
      top.appendChild(ref);

      const summary = document.createElement('span');
      summary.className = 'your-order-summary';
      summary.textContent = o.summary;

      a.appendChild(top);
      a.appendChild(summary);
      if (o.action) {
        const next = document.createElement('span');
        next.className = 'your-order-action';
        next.textContent = `${o.action} →`;
        a.appendChild(next);
      }
      li.appendChild(a);
      return li;
    }),
  );
  root.querySelector('[data-your-orders-clear]')?.addEventListener('click', () => {
    write([]);
    paint(root);
    for (const badge of document.querySelectorAll<HTMLElement>('[data-orders-count]')) badge.hidden = true;
  });
}
