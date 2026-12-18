/*
 * Volume numbers in a set, as the owner writes them.
 *
 * A set is stored as a run of volumes 1..N and every part as a range of them
 * (`set_from`/`set_to`). That never changes. What this adds is a second way of
 * *writing* a volume, for a set whose books each come in parts: "al Arabiyyah
 * Bayna Yadayk" is four books of two parts each, and the owner thinks of its
 * third volume as 2:1 - book 2, part 1 - not as 3.
 *
 * With `partsPerBook` set, `book:part` maps to volume (book - 1) * partsPerBook
 * + part, and a plain number still means a plain volume. Without it, only plain
 * numbers are accepted, exactly as before.
 *
 * The builder's inline script carries a copy of `parseVolumeRef` and
 * `partName` (it cannot import), between `volume-ref:start` and
 * `volume-ref:end` in src/pages/admin/books/[id].astro. The portal tests run
 * both copies through the same cases, so they cannot drift apart unnoticed.
 */

/** Book:part, with the separators a phone keyboard offers: 2:1, 2.1, 2/1. */
const BOOK_PART = /^(\d+)\s*[:./]\s*(\d+)$/;

export type VolumeRef =
  | { ok: true; volume: number }
  | { ok: false; why: 'range' | 'bookpart' };

/**
 * "Parts per book" from the form. Blank, 0 or 1 is the ordinary flat set and
 * comes back as `null`; a number that does not divide the volumes evenly is
 * `'partsperbook'`, because four books of two parts cannot be nine volumes.
 */
export function parsePartsPerBook(raw: unknown, volumes: number): number | null | 'partsperbook' {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  if (!/^\d+$/.test(text)) return 'partsperbook';
  const n = Number(text);
  if (n <= 1) return null;
  if (!(volumes >= 2) || n > volumes || volumes % n !== 0) return 'partsperbook';
  return n;
}

/**
 * One From or To box: a volume number, or book:part when the set has parts
 * per book. `range` is a number outside the set; `bookpart` is book:part that
 * names a book or part the set does not have, or book:part on a set that has
 * no parts per book.
 */
export function parseVolumeRef(raw: unknown, volumes: number, partsPerBook: number | null): VolumeRef {
  const text = String(raw ?? '').trim();
  const pair = text.match(BOOK_PART);
  if (pair) {
    if (!partsPerBook) return { ok: false, why: 'bookpart' };
    const book = Number(pair[1]);
    const part = Number(pair[2]);
    const books = Math.floor(volumes / partsPerBook);
    if (!(book >= 1 && book <= books && part >= 1 && part <= partsPerBook)) {
      return { ok: false, why: 'bookpart' };
    }
    return { ok: true, volume: (book - 1) * partsPerBook + part };
  }
  if (!/^\d+$/.test(text)) return { ok: false, why: 'range' };
  const volume = Number(text);
  if (!(volume >= 1 && volume <= volumes)) return { ok: false, why: 'range' };
  return { ok: true, volume };
}

/** Volume 3 of a set with two parts per book is book 2, part 1. */
export function bookPartOf(volume: number, partsPerBook: number) {
  return { book: Math.ceil(volume / partsPerBook), part: ((volume - 1) % partsPerBook) + 1 };
}

/** How a volume is written in a From or To box: "3", or "2:1". */
export function volumeRefText(volume: number, partsPerBook: number | null): string {
  if (!partsPerBook) return String(volume);
  const { book, part } = bookPartOf(volume, partsPerBook);
  return `${book}:${part}`;
}

/**
 * The name a part gets before the owner types one.
 *
 * Flat: "Volume 3", "Volumes 1-2". With parts per book: "Book 2 Part 1" for
 * one volume, "Book 2" or "Books 1-2" when the range is whole books, and
 * "Book 1 Part 2 - Book 2 Part 1" otherwise.
 */
export function partName(from: number, to: number, partsPerBook: number | null): string {
  if (!partsPerBook) return from === to ? `Volume ${from}` : `Volumes ${from}-${to}`;
  const a = bookPartOf(from, partsPerBook);
  const b = bookPartOf(to, partsPerBook);
  const label = (v: { book: number; part: number }) => `Book ${v.book} Part ${v.part}`;
  if (from === to) return label(a);
  if (a.part === 1 && b.part === partsPerBook) {
    return a.book === b.book ? `Book ${a.book}` : `Books ${a.book}-${b.book}`;
  }
  return `${label(a)} - ${label(b)}`;
}
