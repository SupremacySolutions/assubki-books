/**
 * A select's choices as a sheet in the shop's own colours, on a phone.
 *
 * A native <select> on a phone opens the platform's picker - a grey wheel on
 * an iPhone, a plain list on Android - which on the catalogue's subject,
 * publisher and sort controls looked like a different app had taken over.
 * Marked with `data-sheet="<title>"`, a select keeps doing all the work (its
 * value, its form, the `change` that data-go and data-autosubmit listen for);
 * on a phone it is only *shown* as a button, and the button opens this sheet.
 *
 * Without script, or on a wider screen, the select is what it always was.
 */

const PHONE = window.matchMedia('(max-width: 767.98px)');

let sheet: HTMLDialogElement | null = null;
/* The button that opened the sheet, given focus back when it closes: Safari
   does not focus a tapped button, so otherwise VoiceOver lands on the body. */
let opener: HTMLButtonElement | null = null;

/** "  - Hanafi fiqh (12)" -> indented, "Hanafi fiqh", 12. */
function readOption(option: HTMLOptionElement) {
  const raw = option.textContent ?? '';
  const nested = /^ /.test(raw);
  let text = raw.replace(/^[\s ]+-\s*/, '').trim();
  const count = text.match(/\s\((\d[\d,]*)\)$/);
  if (count) text = text.slice(0, count.index).trim();
  return { nested, text, count: count?.[1] ?? null };
}

function labelFor(select: HTMLSelectElement): string {
  const chosen = select.selectedOptions[0];
  return chosen ? readOption(chosen).text : '';
}

function ensureSheet(): HTMLDialogElement {
  if (sheet) return sheet;
  sheet = document.createElement('dialog');
  sheet.className = 'asb-sheet';
  sheet.setAttribute('aria-labelledby', 'asbSheetTitle');
  sheet.innerHTML = `
    <div class="asb-sheet-head">
      <span class="asb-sheet-grip" aria-hidden="true"></span>
      <h2 id="asbSheetTitle"></h2>
      <button type="button" class="asb-sheet-close" aria-label="Close">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
    </div>
    <ul class="asb-sheet-list" role="listbox"></ul>`;
  document.body.appendChild(sheet);
  sheet.querySelector('.asb-sheet-close')!.addEventListener('click', () => sheet!.close());
  // A tap on the dimmed page behind closes it, as any sheet does.
  sheet.addEventListener('click', (event) => {
    if (event.target === sheet) sheet!.close();
  });
  sheet.addEventListener('close', () => opener?.focus({ preventScroll: true }));
  return sheet;
}

function openSheet(select: HTMLSelectElement, trigger: HTMLButtonElement) {
  const dialog = ensureSheet();
  dialog.querySelector('h2')!.textContent = select.dataset.sheet || 'Choose';
  const list = dialog.querySelector('ul')!;
  list.replaceChildren();
  let current: HTMLButtonElement | null = null;

  let group: HTMLOptGroupElement | null = null;
  for (const option of Array.from(select.options)) {
    if (option.disabled) continue;
    // An <optgroup> becomes a heading above its first choice, as the native
    // picker shows it - the catalogue lists editions under one.
    const parent = option.parentElement instanceof HTMLOptGroupElement ? option.parentElement : null;
    if (parent && parent !== group) {
      const heading = document.createElement('li');
      heading.setAttribute('role', 'presentation');
      heading.className = 'asb-sheet-group';
      heading.textContent = parent.label;
      list.appendChild(heading);
    }
    group = parent;
    const { nested, text, count } = readOption(option);
    const li = document.createElement('li');
    li.setAttribute('role', 'none');
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('role', 'option');
    button.className = `asb-sheet-option${nested ? ' is-nested' : ''}`;
    const on = option.selected;
    button.setAttribute('aria-selected', String(on));
    const name = document.createElement('span');
    name.className = 'asb-sheet-name';
    name.dir = 'auto';
    name.textContent = text;
    button.appendChild(name);
    if (count) {
      const n = document.createElement('span');
      n.className = 'asb-sheet-count';
      n.textContent = count;
      button.appendChild(n);
    }
    const tick = document.createElement('span');
    tick.className = 'asb-sheet-tick';
    tick.setAttribute('aria-hidden', 'true');
    button.appendChild(tick);
    button.addEventListener('click', () => {
      dialog.close();
      if (option.selected) return;
      option.selected = true;
      trigger.querySelector('.asb-sheet-value')!.textContent = text;
      trigger.setAttribute('aria-label', `${select.getAttribute('aria-label') || select.dataset.sheet || ''}: ${text}`);
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    li.appendChild(button);
    list.appendChild(li);
    if (on) current = button;
  }

  opener = trigger;
  dialog.showModal();
  /* Long lists (thirty subjects) open where the current choice is. The list
     alone is scrolled: scrollIntoView would move the page behind it too. */
  if (current) list.scrollTop = current.offsetTop - (list.clientHeight - current.offsetHeight) / 2;
  current?.focus({ preventScroll: true });
}

function enhance(field: HTMLSelectElement) {
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = `asb-sheet-trigger ${field.className}`;
  trigger.setAttribute('aria-haspopup', 'dialog');
  const said = field.getAttribute('aria-label') || field.dataset.sheet || '';
  trigger.setAttribute('aria-label', `${said}: ${labelFor(field)}`);
  trigger.innerHTML = `<span class="asb-sheet-value"></span><svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="m6 9 6 6 6-6"/></svg>`;
  trigger.querySelector('.asb-sheet-value')!.textContent = labelFor(field);
  trigger.addEventListener('click', () => openSheet(field, trigger));
  field.insertAdjacentElement('afterend', trigger);
  field.classList.add('has-sheet');

  /* Tapping the visible "Sort" or "Publisher" words opens the sheet, as they
     would have focused the select. Cancelling the label's own click also stops
     it passing one on to the hidden select. */
  field.closest('label')?.addEventListener('click', (event) => {
    if (!PHONE.matches || trigger.contains(event.target as Node) || event.target === field) return;
    event.preventDefault();
    trigger.click();
  });

  /* Back to this page from the next (bfcache), the select still holds the
     choice that navigated away while the page shows the results from before
     it: the button would say one thing and the list another, and picking that
     choice again would do nothing. Put it back to what the page shows. */
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    for (const option of Array.from(field.options)) option.selected = option.defaultSelected;
    const text = labelFor(field);
    trigger.querySelector('.asb-sheet-value')!.textContent = text;
    trigger.setAttribute('aria-label', `${said}: ${text}`);
  });
}
for (const el of document.querySelectorAll<HTMLElement>('select[data-sheet]')) {
  if (el instanceof HTMLSelectElement) enhance(el);
}

/* Turning a phone sideways past the breakpoint should not strand an open sheet. */
PHONE.addEventListener('change', () => {
  if (!PHONE.matches) sheet?.close();
});

export {};
