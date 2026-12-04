/**
 * The order page, kept up to date without a reload.
 *
 * This owns **the** poll. There used to be an inline one on the page that
 * watched only the status; the thread needs the same request, so it was moved
 * here and given a second job rather than a second timer. Everything that made
 * the original careful is kept: it runs only while the tab is visible, only on
 * an order that is still live, never twice at once, and never for more than an
 * hour.
 *
 * Everything here is an enhancement. With this file removed the page still
 * works: the compose box is a plain form that posts and reloads, and the
 * customer sees the thread on the way back.
 */

import { linkPieces, isExternal } from '../lib/linkify';

const root = document.querySelector<HTMLElement>('[data-order-status]');
const section = document.querySelector<HTMLElement>('[data-thread]');

if (root) {
  const status = root.getAttribute('data-order-status') ?? '';
  /*
   * Looked up when it is needed, never captured.
   *
   * A thread that starts empty renders a paragraph and no list, so a constant
   * taken here was null for the life of the page - `ensureList()` builds one on
   * the first message but could not write it back. `newest()` then stayed at
   * zero and every poll asked the server for the whole conversation again,
   * every five seconds for an hour.
   */
  const listNow = () => section?.querySelector<HTMLOListElement>('[data-thread-list]') ?? null;
  const form = section?.querySelector<HTMLFormElement>('[data-thread-form]') ?? null;

  /*
   * Which side's routes to use, read from the markup rather than assumed.
   *
   * This file used to hard-code the customer's endpoints, which is why the
   * portal - the side actually expected to answer - had no live thread at all
   * and reloaded to see a reply the customer had already seen. Both pages
   * render the same component, so the component carries the addresses and this
   * drives either.
   *
   * No poll address means no polling, which is what a finished order wants.
   */
  const pollUrl = section?.dataset.pollUrl ?? null;
  const proofBase = section?.dataset.proofUrl ?? null;

  /*
   * Two speeds.
   *
   * Five seconds is what a conversation needs and twenty is what a status bar
   * needs, so the page pays the faster rate only while the thread is actually
   * being looked at - in the viewport, or with the cursor in the box. Someone
   * reading the top of a long order page is not in a conversation and should
   * not be polling like one. The group basket already polls at 5 s, so the
   * faster rate is a known cost rather than a new one.
   */
  const SLOW = 20000;
  const FAST = 5000;
  const UNTIL = Date.now() + 3600000;

  const live = ['requested', 'awaiting_payment', 'paid', 'dispatched'];
  const watching = Boolean(pollUrl) && live.includes(status);

  let attending = false;
  let every = SLOW;
  let timer: number | null = null;
  let checking = false;

  /**
   * The newest message already on the page, so the poll asks for less.
   *
   * The id, not the time it was written. `created_at` is whole seconds, and two
   * messages inside one second - a Telegram media group is the easy way to get
   * there - made the cursor ambiguous: the server read it as "you are already
   * up to date" and the second message stayed invisible until a reload.
   */
  const newest = () => {
    const items = listNow()?.querySelectorAll<HTMLElement>('[data-message-id]') ?? [];
    let id = 0;
    for (const el of items) id = Math.max(id, Number(el.dataset.messageId ?? 0));
    return id;
  };

  /*
   * How far the *server* has brought this page, which is not the same thing as
   * the newest message on it.
   *
   * A message this page sends is drawn straight from the send's own reply, and
   * it can be newer than one from the other side that the poll has not fetched
   * yet. Asking from the newest id on the page then skipped that one: the
   * owner answers, the customer sends something of their own before the next
   * poll, and the owner's answer stayed invisible - and unread - until a
   * reload. So the cursor moves only on what the page was given by the server,
   * on render or by the poll, and a send never moves it. The overlap that
   * leaves is the page's own message coming back once, which `append`
   * already ignores.
   */
  let cursor = newest();

  /*
   * Open at the newest message, the way every conversation does.
   *
   * The list scrolls inside its pane, and it opened at the top - so the owner
   * landed on the first question of a long thread with the reply they came to
   * read out of sight below it. Again once the photos have loaded, since each
   * one makes the list taller after this first pass.
   */
  const toNewest = () => {
    const list = listNow();
    if (list) list.scrollTop = list.scrollHeight;
  };
  toNewest();
  for (const img of listNow()?.querySelectorAll('img') ?? []) {
    if (!img.complete) img.addEventListener('load', toNewest, { once: true });
  }

  /** The poll address with its cursor, whichever side's route it is. */
  const asked = () => `${pollUrl}${pollUrl!.includes('?') ? '&' : '?'}since=${cursor}`;

  const check = async () => {
    if (checking || document.visibilityState !== 'visible') return;
    checking = true;
    try {
      const res = await fetch(asked());
      const data = await res.json() as {status?:string;messages?:Incoming[]};

      // A status move rewrites the whole page - the journey bar, the payment
      // panel, what the customer is being asked to do - so it is a reload
      // rather than something to patch in.
      if (data.status && data.status !== status) {
        location.reload();
        return;
      }
      if (Array.isArray(data.messages) && data.messages.length) {
        for (const message of data.messages) {
          append(message);
          cursor = Math.max(cursor, message.id);
        }
      }
    } catch {
      /* offline or blocked: leave the page exactly as it is */
    } finally {
      checking = false;
    }
  };

  const stop = () => {
    if (timer !== null) clearInterval(timer);
    timer = null;
  };

  const start = () => {
    if (!watching || Date.now() > UNTIL) return;
    stop();
    timer = window.setInterval(() => (Date.now() > UNTIL ? stop() : check()), every);
  };

  const setPace = (fast: boolean) => {
    const wanted = fast ? FAST : SLOW;
    if (wanted === every) return;
    every = wanted;
    if (timer !== null) start();
  };

  // Coming back to the tab is the likeliest moment for something to have
  // happened, so ask straight away rather than waiting out the interval.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      check();
      start();
    } else stop();
  });

  if (section && 'IntersectionObserver' in window) {
    const observer = new IntersectionObserver(
      (entries) => {
        attending = entries.some((e) => e.isIntersecting);
        setPace(attending);
      },
      { threshold: 0.1 },
    );
    observer.observe(section);
  }

  form?.addEventListener('focusin', () => setPace(true));

  start();

  // -------------------------------------------------------------------------
  // Drawing a message
  // -------------------------------------------------------------------------

  interface Incoming {
    id: number;
    sender: 'customer' | 'owner';
    via: 'web' | 'telegram';
    body: string | null;
    image_key: string | null;
    had_image: number;
    created_at: number;
  }

  const side = section?.dataset.side ?? 'customer';

  /* The same clock and wording as Thread.astro: a time on each bubble, the
     day once on the line above the day's first message. */
  const when = (at: number) =>
    new Date(at * 1000).toLocaleTimeString('en-GB', {
      timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit',
    });
  const dayKey = (at: number) =>
    new Date(at * 1000).toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  const dayLabel = (at: number) => {
    const key = dayKey(at);
    const now = Math.floor(Date.now() / 1000);
    if (key === dayKey(now)) return 'Today';
    if (key === dayKey(now - 86_400)) return 'Yesterday';
    return new Date(at * 1000).toLocaleDateString('en-GB', {
      timeZone: 'Europe/London', weekday: 'short', day: 'numeric', month: 'short',
    });
  };

  function divider(at: number): HTMLLIElement {
    const item = document.createElement('li');
    item.className = 'flex items-center gap-3 py-1';
    item.dataset.day = dayKey(at);
    item.setAttribute('aria-hidden', 'true');
    const rule = () => {
      const line = document.createElement('span');
      line.className = 'h-px flex-1 bg-[var(--color-rule-faint)]';
      return line;
    };
    const label = document.createElement('span');
    label.className = 'text-[11.5px] font-medium tracking-wide text-[var(--color-ink-faint)]';
    label.textContent = dayLabel(at);
    item.appendChild(rule());
    item.appendChild(label);
    item.appendChild(rule());
    return item;
  }

  /**
   * Builds the bubble node for node, matching Thread.astro.
   *
   * Built with `textContent` throughout rather than a template string: a
   * message is somebody else's words, and the one thing this must never do is
   * hand them to the parser as markup.
   */
  function bubble(message: Incoming): HTMLLIElement {
    const ours = message.sender === side;
    const item = document.createElement('li');
    item.className = `flex ${ours ? 'justify-end' : 'justify-start'}`;
    item.dataset.messageId = String(message.id);
    item.dataset.messageAt = String(message.created_at);

    const box = document.createElement('div');
    box.className =
      'max-w-[85%] sm:max-w-[75%] rounded-[12px] px-3.5 py-2.5 ' +
      (ours
        ? 'bg-[var(--color-navy)] text-white'
        : 'bg-[var(--color-paper-raised)] border border-[var(--color-rule-soft)]');

    if (message.body) {
      const p = document.createElement('p');
      p.className = 'text-[14.5px] leading-relaxed whitespace-pre-line break-words';
      // Text nodes and anchors, never innerHTML: these are somebody else's words.
      for (const piece of linkPieces(message.body)) {
        if (!piece.href) {
          p.appendChild(document.createTextNode(piece.text));
          continue;
        }
        const a = document.createElement('a');
        a.href = piece.href;
        a.textContent = piece.text;
        if (isExternal(piece.href, location.origin)) {
          a.target = '_blank';
          a.rel = 'noopener noreferrer nofollow';
        }
        a.className =
          'underline underline-offset-2 break-all ' +
          (ours ? 'text-white decoration-white/60 hover:decoration-white' : 'text-[var(--color-navy)] hover:decoration-2');
        p.appendChild(a);
      }
      box.appendChild(p);
    }

    if (message.image_key && proofBase) {
      const href = `${proofBase}${proofBase.includes('?') ? '&' : '?'}id=${message.id}`;
      const link = document.createElement('a');
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener';
      link.className = message.body ? 'block mt-2' : 'block';
      const img = document.createElement('img');
      img.src = href;
      img.alt = 'Photo sent with this message';
      img.className = 'rounded-[8px] max-h-64 w-auto bg-[var(--color-paper)]';
      link.appendChild(img);
      box.appendChild(link);
    }

    if (!message.image_key && message.had_image === 1) {
      const gone = document.createElement('p');
      gone.className = `text-[13px] italic opacity-75${message.body ? ' mt-1.5' : ''}`;
      gone.textContent = 'Photo removed - this order closed over six months ago.';
      box.appendChild(gone);
    }

    const stamp = document.createElement('p');
    stamp.className = `mt-1.5 text-[11.5px] tabular-nums ${
      ours ? 'text-white/65' : 'text-[var(--color-ink-faint)]'
    }`;
    /*
     * A message that has only just landed on this page cannot have been read
     * yet, whichever way it got here - the cursor is behind it by definition -
     * so this is the one receipt the browser can state without asking.
     */
    stamp.textContent =
      when(message.created_at) +
      (message.via === 'telegram' ? ' · via Telegram' : '') +
      (ours && section?.dataset.readState ? ' · Sent, not read yet' : '');
    box.appendChild(stamp);

    item.appendChild(box);
    return item;
  }

  /** Appends, unless it is already there - the poll and the send can race. */
  function append(message: Incoming): void {
    const target = ensureList();
    if (!target) return;
    if (target.querySelector(`[data-message-id="${message.id}"]`)) return;
    // "No reply needed" belonged to the message before this one.
    target.querySelector('[data-dismiss-last]')?.remove();
    const days = target.querySelectorAll<HTMLElement>('[data-day]');
    const lastDay = days.length ? days[days.length - 1].dataset.day : null;
    if (lastDay !== dayKey(message.created_at)) target.appendChild(divider(message.created_at));
    target.appendChild(bubble(message));
    target.scrollTop = target.scrollHeight;
    paintReadNote(message);
  }

  /*
   * The line above the thread, moved by what just arrived.
   *
   * Owner side only, and it only ever moves on something it can prove. We have
   * just said something they cannot have seen yet; or they have written from
   * the order page, which is the page whose cursor this reports, so they have
   * read it. A message that came in through Telegram proves neither - they may
   * not have opened the order at all - so the line is left exactly as the
   * server drew it rather than being guessed at.
   */
  function paintReadNote(message: Incoming): void {
    const note = section?.querySelector<HTMLElement>('[data-thread-note]');
    if (!note || !section?.dataset.readState) return;
    if (message.sender === side) {
      note.textContent = 'They have not read your last message yet';
    } else if (message.via === 'web') {
      // Read: each message already says so, so the line simply goes.
      note.textContent = '';
      note.classList.add('hidden');
      return;
    } else {
      return;
    }
    note.classList.remove('hidden');
  }

  /**
   * The list to append into, made if the thread was empty.
   *
   * An empty thread renders a paragraph rather than a list, so the first
   * message to arrive has nowhere to go until that paragraph is replaced.
   */
  function ensureList(): HTMLOListElement | null {
    const existing = listNow();
    if (existing) return existing;
    /*
     * Named, not "the first div in the section".
     *
     * The thread grew a header row above the panel - the line saying whether
     * the customer is up to date - and a positional lookup quietly started
     * building the list inside that instead, where no message would ever be
     * seen.
     */
    const panel = section?.querySelector<HTMLElement>('[data-thread-panel]');
    if (!panel) return null;
    panel.querySelector('p')?.remove();
    const made = document.createElement('ol');
    // Written by Thread.astro, so the pane the portal gives the conversation
    // and the panel everywhere else cannot fall out of step with this.
    made.className =
      section?.dataset.listClass ?? 'max-h-[26rem] overflow-y-auto p-4 space-y-3';
    made.setAttribute('data-thread-list', '');
    panel.insertBefore(made,panel.firstChild);
    return made;
  }

  // -------------------------------------------------------------------------
  // Sending
  // -------------------------------------------------------------------------

  const box = form?.querySelector<HTMLTextAreaElement>('textarea[name="body"]') ?? null;
  const send = form?.querySelector<HTMLButtonElement>('[data-thread-send]') ?? null;
  const problem = section?.querySelector<HTMLElement>('[data-thread-error]') ?? null;
  const picker = form?.querySelector<HTMLInputElement>('[data-thread-image]') ?? null;
  const preview = form?.querySelector<HTMLElement>('[data-thread-preview]') ?? null;

  const say = (text: string | null) => {
    if (!problem) return;
    problem.textContent = text ?? '';
    problem.classList.toggle('hidden', !text);
  };

  /*
   * Shrinks the screenshot before it leaves the phone.
   *
   * A phone screenshot is 1170px wide and often two or three megabytes, and a
   * modern Android hands back HEIC, which the server does not accept. Drawing
   * it through a canvas solves both at once: the decode does the format
   * conversion, and the re-encode does the size. The listing editor does the
   * same thing to the owner's camera photos.
   *
   * Bigger than the 800px used for covers - the whole point of this image is
   * that a payment reference stays legible in it.
   *
   * A failure here returns the original untouched rather than refusing it: a
   * screenshot that reaches the shop large is worth far more than one that did
   * not go at all, and the server still has the 8 MB cap behind it.
   */
  const MAX_EDGE = 1400;

  async function shrink(file: File): Promise<File> {
    if (!('createImageBitmap' in window)) return file;
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      const scale = Math.min(MAX_EDGE / bitmap.width, MAX_EDGE / bitmap.height, 1);

      // Already small enough and already a format the server takes: leave it be.
      if (scale === 1 && file.size < 1_500_000 && file.type !== 'image/heic') return file;

      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      canvas.getContext('2d')?.drawImage(bitmap, 0, 0, w, h);

      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/webp', 0.85));
      return blob ? new File([blob], 'screenshot.webp', { type: 'image/webp' }) : file;
    } catch {
      return file;
    }
  }

  /** What will actually be sent, once it has been through the canvas. */
  let prepared: File | null = null;

  const chosen = section?.querySelector<HTMLElement>('[data-thread-chosen]') ?? null;
  const clear = section?.querySelectorAll<HTMLButtonElement>('[data-thread-clear]') ?? [];

  /** Puts the box back to empty-handed, from either the button or a send. */
  const dropAttachment = () => {
    if (picker) picker.value = '';
    prepared = null;
    preview?.classList.add('hidden');
    preview?.classList.remove('flex');
    const img = preview?.querySelector('img');
    if (img) img.removeAttribute('src');
    if (chosen) {
      chosen.textContent = '';
      chosen.classList.add('hidden');
    }
  };

  for (const button of clear) button.addEventListener('click', dropAttachment);

  /* A local preview needs no upload and no round trip - `img-src` allows
     `blob:` for exactly this. The paperclip gives no other sign it took
     something, so this is the only confirmation the customer gets. */
  picker?.addEventListener('change', () => {
    const file = picker.files?.[0] ?? null;
    if (!file) {
      dropAttachment();
      return;
    }
    void take(file);
  });

  /** Shows and prepares a photo, from the paperclip, a paste or a drop. */
  async function take(file: File): Promise<void> {
    // The original stands in until the smaller copy is ready, so pressing Send
    // straight after a paste still sends the photo.
    prepared = file;
    const img = preview?.querySelector('img');
    if (preview && img) {
      img.src = URL.createObjectURL(file);
      img.onload = () => URL.revokeObjectURL(img.src);
      preview.classList.remove('hidden');
      preview.classList.add('flex');
    } else if (chosen) {
      // No preview element to draw into: say the name at least.
      chosen.textContent = file.name;
      chosen.classList.remove('hidden');
    }

    const smaller = await shrink(file);
    // Only if it is still the photo in the box - it may have been removed.
    if (prepared === file) prepared = smaller;
  }

  /*
   * Paste and drop, wherever the box can take a photo.
   *
   * The owner works at a desk with a screenshot or a photo already on the
   * clipboard; reaching for the paperclip and digging through Downloads for
   * the same picture was three steps for nothing. Only images are taken -
   * pasted text goes into the box as it always did.
   */
  const imageFrom = (items: DataTransferItemList | null | undefined): File | null => {
    for (const item of items ?? []) {
      if (item.kind === 'file' && item.type.startsWith('image/')) return item.getAsFile();
    }
    return null;
  };

  if (picker && form) {
    box?.addEventListener('paste', (event) => {
      const file = imageFrom(event.clipboardData?.items);
      if (!file) return;
      event.preventDefault();
      void take(file);
    });
    form.addEventListener('dragover', (event) => {
      if (![...(event.dataTransfer?.items ?? [])].some((i) => i.kind === 'file')) return;
      event.preventDefault();
      form.classList.add('bg-[var(--color-wash-soft)]');
    });
    form.addEventListener('dragleave', (event) => {
      if (!form.contains(event.relatedTarget as Node | null)) form.classList.remove('bg-[var(--color-wash-soft)]');
    });
    form.addEventListener('drop', (event) => {
      form.classList.remove('bg-[var(--color-wash-soft)]');
      const file = imageFrom(event.dataTransfer?.items);
      if (!file) return;
      event.preventDefault();
      void take(file);
    });
  }

  /*
   * Saved replies go into the box, not straight out. The owner reads them
   * before they go, and can add a line - which a one-tap send would not allow.
   */
  for (const chip of section?.querySelectorAll<HTMLButtonElement>('[data-quick-reply]') ?? []) {
    chip.addEventListener('click', () => {
      if (!box) return;
      const text = chip.dataset.quickReply ?? '';
      const start = box.selectionStart ?? box.value.length;
      const end = box.selectionEnd ?? box.value.length;
      const before = box.value.slice(0, start);
      const joiner = before && !/\s$/.test(before) ? ' ' : '';
      box.value = before + joiner + text + box.value.slice(end);
      const caret = (before + joiner + text).length;
      box.focus();
      box.setSelectionRange(caret, caret);
    });
  }

  /* Ctrl or Cmd + Enter sends; plain Enter is still a new line, because a
     message about an order often has a list in it. */
  box?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && form) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  form?.addEventListener('submit', async (event) => {
    if (!box) return;
    event.preventDefault();
    say(null);

    const typed = box.value;
    const data = new FormData(form);

    // FormData took whatever the input holds; swap in the re-encoded copy so a
    // three-megabyte HEIC is not what actually goes up. A pasted or dropped
    // photo never reached the input at all, so it is added the same way.
    if (prepared) data.set('image', prepared, prepared.name);
    if (!typed.trim() && !prepared && !picker?.files?.length) return;

    if (send) send.disabled = true;

    try {
      const res = await fetch(form.action, {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body: data,
      });
      const result = await res.json().catch(() => null) as {ok?:boolean;error?:string;message:Incoming}|null;

      if (!res.ok || !result?.ok) {
        /*
         * The words stay in the box. This page gets used on a phone in a shop
         * with bad signal, and a message that did not go must not take what
         * somebody wrote with it.
         */
        say(result?.error ?? 'That did not send. Your words are still here - please try again.');
        return;
      }

      append(result.message);
      box.value = '';
      dropAttachment();
    } catch {
      box.value = typed;
      say('That did not send. Your words are still here - please try again.');
    } finally {
      if (send) send.disabled = false;
    }
  });
}
