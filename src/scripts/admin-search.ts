/**
 * The portal search box: ⌘K / Ctrl+K or the search buttons open it, typing
 * fetches matches, arrows move, Enter opens.
 */
interface Hit { kind: 'order' | 'book' | 'customer'; title: string; detail: string; href: string }

const dialog = document.querySelector<HTMLDialogElement>('[data-search-dialog]');
const input = dialog?.querySelector<HTMLInputElement>('[data-search-input]');
const list = dialog?.querySelector<HTMLUListElement>('[data-search-results]');
const empty = dialog?.querySelector<HTMLElement>('[data-search-empty]');

const KIND: Record<Hit['kind'], string> = { order: 'Order', book: 'Listing', customer: 'Customer' };

if (dialog && input && list && empty) {
  let active = -1;
  let timer: number | undefined;
  let last = '';
  let controller: AbortController | null = null;

  const open = () => {
    if (!dialog.open) dialog.showModal();
    input.select();
  };

  document.querySelectorAll('[data-search-open]').forEach((b) => b.addEventListener('click', open));
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      open();
    }
  });

  const items = () => [...list.querySelectorAll<HTMLAnchorElement>('a[role="option"]')];
  const mark = (i: number) => {
    const all = items();
    active = Math.max(-1, Math.min(i, all.length - 1));
    all.forEach((a, n) => a.setAttribute('aria-selected', String(n === active)));
    if (active >= 0) {
      all[active].scrollIntoView({ block: 'nearest' });
      input.setAttribute('aria-activedescendant', all[active].id);
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  };

  const render = (hits: Hit[]) => {
    list.replaceChildren();
    hits.forEach((h, i) => {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.href = h.href;
      a.id = `portal-hit-${i}`;
      a.setAttribute('role', 'option');
      a.className = 'search-hit flex items-center gap-3 px-3 py-2.5 rounded-[var(--radius-field)] no-underline text-[var(--color-ink)]';
      const kind = document.createElement('span');
      kind.className = 'shrink-0 w-[68px] text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-soft)]';
      kind.textContent = KIND[h.kind];
      const text = document.createElement('span');
      text.className = 'min-w-0 flex-1';
      const title = document.createElement('span');
      title.className = 'block text-[14.5px] font-medium truncate';
      title.textContent = h.title;
      const detail = document.createElement('span');
      detail.className = 'block text-[12.5px] text-[var(--color-ink-soft)] truncate';
      detail.textContent = h.detail;
      text.appendChild(title); text.appendChild(detail);
      a.appendChild(kind); a.appendChild(text);
      li.appendChild(a);
      list.appendChild(li);
    });
    empty.classList.toggle('hidden', hits.length > 0 || !input.value.trim());
    input.setAttribute('aria-expanded', String(hits.length > 0));
    mark(hits.length ? 0 : -1);
  };

  const search = async () => {
    const q = input.value.trim();
    if (q === last) return;
    last = q;
    if (!q) return render([]);
    controller?.abort();
    controller = new AbortController();
    try {
      const res = await fetch(`/api/admin/search?q=${encodeURIComponent(q)}`, { signal: controller.signal });
      if (!res.ok) return;
      const { hits } = (await res.json()) as { hits: Hit[] };
      if (input.value.trim() === q) render(hits);
    } catch {
      /* aborted by the next keystroke, or offline */
    }
  };

  input.addEventListener('input', () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(search, 160);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); mark(active + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); mark(active - 1); }
    else if (e.key === 'Enter') {
      const target = items()[active];
      if (target) { e.preventDefault(); window.location.href = target.href; }
    }
  });
  dialog.querySelector('[data-search-close]')?.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });
}
