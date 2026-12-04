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

const PHONE = window.matchMedia('(max-width: 767px)');

let sheet: HTMLDialogElement | null = null;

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
  return sheet;
}

function openSheet(select: HTMLSelectElement, trigger: HTMLButtonElement) {
  const dialog = ensureSheet();
  dialog.querySelector('h2')!.textContent = select.dataset.sheet || 'Choose';
  const list = dialog.querySelector('ul')!;
  list.replaceChildren();
  let current: HTMLButtonElement | null = null;

  for (const option of Array.from(select.options)) {
    if (option.disabled) continue;
    const { nested, text, count } = readOption(option);
    const li = document.createElement('li');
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
      select.value = option.value;
      trigger.querySelector('.asb-sheet-value')!.textContent = text;
      trigger.setAttribute('aria-label', `${select.getAttribute('aria-label') || select.dataset.sheet || ''}: ${text}`);
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    li.appendChild(button);
    list.appendChild(li);
    if (on) current = button;
  }

  dialog.showModal();
  // Long lists (thirty subjects) open where the current choice is.
  current?.scrollIntoView({ block: 'center' });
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

  /* Back from the next page (bfcache), the field may hold an older value. */
  window.addEventListener('pageshow', () => {
    trigger.querySelector('.asb-sheet-value')!.textContent = labelFor(field);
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
