import { plainTextToHtml, price } from '../lib/format';
import { readiness, readyCount } from '../lib/listing-ready';

const form = document.querySelector<HTMLFormElement>('#bookForm[data-existing-listing]');

if (form) {
  const hint = form.querySelector<HTMLElement>('#saveHint');
  const save = form.querySelector<HTMLButtonElement>('#saveBtn');
  const discard = form.querySelector<HTMLButtonElement>('[data-listing-discard]');
  const post = form.querySelector<HTMLButtonElement>('#postBtn');
  const postEdit = form.querySelector<HTMLButtonElement>('#postEditBtn');
  const postHint = form.querySelector<HTMLElement>('#postHint');
  const preview = form.querySelector<HTMLElement>('[data-listing-preview]');
  const gallery = form.querySelector<HTMLElement>('#photoGrid');
  const sold = form.querySelector<HTMLDetailsElement>('#sold');
  const bar = form.querySelector<HTMLElement>('[data-listing-save]');
  const tabs = document.querySelector<HTMLElement>('nav[aria-label="Portal shortcuts"]');

  if (tabs && bar) {
    const fitSaveBar = () => bar.style.setProperty('--listing-tabs-height', `${tabs.offsetHeight}px`);
    new ResizeObserver(fitSaveBar).observe(tabs);
    fitSaveBar();
  }

  const groups = new Map<string, string>();
  for (const node of form.querySelectorAll<HTMLElement>('[name]')) {
    if (!(node instanceof HTMLInputElement || node instanceof HTMLSelectElement || node instanceof HTMLTextAreaElement)) continue;
    if (node.form !== form || node.name === 'id') continue;
    const part = node.closest<HTMLElement>('[data-listing-fields]')?.dataset.listingFields;
    const group = { price: 'price', stock: 'stock', status: 'visibility' }[node.name as 'price' | 'stock' | 'status']
      ?? (node.name.startsWith('mb_') ? 'multi-buy offers' : part ?? 'listing');
    groups.set(node.name, group);
  }

  const initial = new FormData(form);
  const value = (data: FormData, name: string) => String(data.get(name) ?? '');
  const inputPence = (data: FormData) => Math.max(0, Math.round(Number(value(data, 'price') || 0) * 100));
  let saving = false;

  function markDot(section: string, ok: boolean) {
    const dot = form?.querySelector<HTMLElement>(`[data-listing-dot="${section}"]`);
    const label = dot?.querySelector<HTMLElement>('[data-dot-label]');
    if (dot) dot.dataset.state = ok ? 'ok' : 'missing';
    if (label) label.textContent = ok ? 'Complete' : 'Missing';
  }

  function paintPreview(data: FormData, cover: string | undefined) {
    if (!preview) return;
    const title = value(data, 'title').trim() || 'Untitled listing';
    const heading = preview.querySelector<HTMLHeadingElement>('article h3');
    if (heading) {
      heading.textContent = title;
      heading.title = title;
      const ar = value(data, 'title_ar').trim();
      const ur = value(data, 'title_ur').trim();
      let native = heading.parentElement?.querySelector<HTMLElement>('p[lang]');
      if (!native && (ar || ur)) {
        native = document.createElement('p');
        native.className = 'ar self-start mt-0.5 text-[14.5px] text-[var(--color-ink-soft)]';
        heading.parentElement?.insertBefore(native, heading.nextSibling);
      }
      if (native) {
        native.hidden = !(ar || ur);
        native.lang = ar ? 'ar' : 'ur';
        native.textContent = ar || ur;
      }
    }

    const img = preview.querySelector<HTMLImageElement>('.book-well img');
    if (img) {
      img.alt = title;
      if (cover && img.getAttribute('src') !== cover) img.src = cover;
    }

    if (preview.dataset.choices === 'true') return;
    const pence = inputPence(data);
    const discount = Number(preview.dataset.off);
    const shownPrice = preview.querySelector<HTMLElement>('.price');
    const beforeDiscount = shownPrice?.nextElementSibling;
    if (shownPrice) shownPrice.textContent = price(Math.round(pence * (100 - discount) / 100));
    if (discount > 0 && beforeDiscount) beforeDiscount.textContent = price(pence);

    const stock = Number(value(data, 'stock'));
    const stockChanged = stock !== Number(preview.dataset.stock);
    const available = stockChanged ? stock - Number(preview.dataset.reserved) : Number(preview.dataset.available);
    const stockLine = preview.querySelector<HTMLElement>('[data-preview-stock]');
    if (stockLine) stockLine.textContent = available > 0 ? `${available} left` : 'Out of stock';

    // The card's saved stock banners are superseded by the live stock line
    // while typing. Keep the sale badge and restore the stock banners on revert.
    for (const badge of preview.querySelectorAll<HTMLElement>('.book-well > span, .book-well > div > span')) {
      if (!badge.textContent?.includes('% off')) badge.hidden = stockChanged;
    }
  }

  function paint() {
    if (!form) return;
    const data = new FormData(form);
    const changes = new Set<string>();
    for (const [name, group] of groups) {
      if (JSON.stringify(initial.getAll(name)) !== JSON.stringify(data.getAll(name))) changes.add(group);
    }
    const dirty = changes.size > 0;
    form.toggleAttribute('data-listing-changed', dirty);

    if (save) save.disabled = saving || !dirty;
    if (discard) discard.hidden = !dirty;
    if (hint) {
      const text = saving ? 'Saving…' : dirty ? `Unsaved changes: ${[...changes].join(', ')}` : 'No unsaved changes.';
      if (hint.textContent !== text) hint.textContent = text;
    }
    if (post) {
      post.disabled = dirty || post.dataset.blocked === '1';
      if (postEdit) postEdit.disabled = dirty;
      if (postHint) postHint.textContent = dirty ? 'Save your changes first, then post them.' : post.dataset.reason ?? '';
    }

    const cover = gallery?.querySelector<HTMLImageElement>('li img[data-preview-cover]')?.dataset.previewCover;
    const checks = readiness({
      image_key: cover ?? null,
      description_html: plainTextToHtml(value(data, 'description')),
      subject_count: data.getAll('categories').length,
      telegram_message_id: form.dataset.announced === 'true' ? 1 : null,
      price_pence: inputPence(data),
    });

    if (value(data, 'description') === value(initial, 'description')) {
      checks.text = form.dataset.readyText === 'true';
    }

    markDot('book', Boolean(value(data, 'title').trim()));
    markDot('price', checks.price);
    markDot('photos', checks.photo);
    markDot('description', checks.text);
    markDot('shelves', checks.shelf);

    const count = form.querySelector<HTMLElement>('[data-ready-count]');
    if (count) count.textContent = `${readyCount(checks)} of 5`;
    const missing = form.querySelector<HTMLElement>('[data-description-missing]');
    if (missing) missing.hidden = checks.text;
    for (const row of form.querySelectorAll<HTMLElement>('[data-ready-check]')) {
      const key = row.dataset.readyCheck as keyof typeof checks;
      row.dataset.state = checks[key] ? 'ok' : 'missing';
      const label = row.querySelector<HTMLElement>('[data-ready-label]');
      if (label) label.textContent = checks[key] ? '' : ' missing';
    }

    paintPreview(data, cover);
  }

  function openSellingAnchor() {
    // Existing endpoints and bookmarked links use these anchors. Open their
    // wrapper first so the original destination is visible after a redirect.
    const hash = location.hash;
    if (!sold || !['#s-selling', '#s-parts', '#s-editions'].includes(hash)) return;
    sold.open = true;
    document.getElementById(hash.slice(1))?.scrollIntoView();
  }

  form.addEventListener('input', paint);
  form.addEventListener('change', paint);
  form.addEventListener('submit', (event) => {
    if (event.defaultPrevented) return;
    saving = true;
    paint();
  });
  window.addEventListener('pageshow', () => {
    saving = false;
    paint();
  });
  discard?.addEventListener('click', () => location.reload());
  if (gallery) new MutationObserver(paint).observe(gallery, { childList: true });
  window.addEventListener('hashchange', openSellingAnchor);
  openSellingAnchor();
  paint();
}
