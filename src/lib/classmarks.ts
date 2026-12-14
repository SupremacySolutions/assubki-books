/**
 * Shelf classmarks.
 *
 * Customers here navigate by discipline, not by mood - 105 of the 226 titles
 * are syllabus texts. So a category is shown as a short code drawn from the
 * discipline's own Arabic name (naḥw, taṣawwuf, rijāl) rather than an English
 * abbreviation. It tells a madrasah student where a book sits in their course
 * at a glance, and it is the one structural device on the page that carries
 * real information.
 */

const CLASSMARKS: Record<string, string> = {
  aqeedah: 'AQD',                            // ʿaqīdah - creed
  'arabic-grammar': 'NHW',                   // naḥw - syntax
  children: 'ATF',                           // aṭfāl - children
  'contemporary-issues': 'MSR',              // muʿāṣir - contemporary
  'dars-nizami': 'DNZ',                      // dars-i niẓāmī
  dictionaries: 'MJM',                       // muʿjam - dictionary
  'duas-supplication-compilations': 'DUA',   // duʿāʾ
  fatawa: 'FTW',                             // fatāwā - legal verdicts
  fiqh: 'FQH',                               // fiqh - jurisprudence
  hadith: 'HDT',                             // ḥadīth
  'hadith-commentaries': 'SHR',              // sharḥ - commentary
  'hadith-narrators': 'RJL',                 // rijāl - narrator criticism
  'hadith-works': 'MTN',                     // matn - primary text
  hanafi: 'HNF',
  history: 'TRK',                            // tārīkh
  'islamic-finance': 'MML',                  // muʿāmalāt - transactions
  logic: 'MNT',                              // manṭiq
  maktab: 'MKT',                             // maktab
  mushaf: 'MSF',                             // muṣḥaf
  quran: 'QRN',                              // qurʾān
  'rasail-compilations': 'RSL',              // rasāʾil - treatises
  seerah: 'SRH',                             // sīrah
  shafi: 'SHF',
  spirituality: 'TSW',                       // taṣawwuf
  stories: 'QSS',                            // qiṣaṣ - stories
  syllabus: 'SYL',
  tafsir: 'TFS',                             // tafsīr
  'tarajim-biographies': 'TRJ',              // tarājim - biographies
  'ulum-al-hadith': 'ULM',                   // ʿulūm al-ḥadīth
  uncategorised: 'GEN',

  // Editions: where a book was printed, or how it is bound. Plain codes,
  // since these say nothing about the discipline.
  'pakistan-india-books': 'P/I',
  'bangladesh-books': 'BGD',
  'south-african-books': 'RSA',
  'leather-bound-books': 'JLD',              // jild - leather binding
};

/*
 * A new shelf without a code here falls back to the first three letters of
 * its address, which is how "South African Books" came to read "SOU". Add one
 * when a shelf is made.
 */
export function classmark(slug: string): string {
  return CLASSMARKS[slug] ?? slug.slice(0, 3).toUpperCase();
}

/**
 * What a top-level shelf is, for where it is listed.
 *
 * Subjects first - they are how customers here look for a book. The shelves
 * ending in "-books" (Pakistan/India Books, Bangladesh Books, Leather Bound
 * Books) say where a copy was printed or how it is bound, not what it is
 * about, so they are listed after the subjects under their own heading rather
 * than among them: by size alone, "Pakistan Books" stood first in "Browse by
 * subject". The same rule already orders a card's marks (lib/db.ts).
 * "Uncategorised" closes the subjects.
 */
export type ShelfKind = 'subject' | 'unsorted' | 'edition';

export function shelfKind(slug: string): ShelfKind {
  if (slug === 'uncategorised') return 'unsorted';
  if (slug.endsWith('-books')) return 'edition';
  return 'subject';
}

const KIND_RANK: Record<ShelfKind, number> = { subject: 0, unsorted: 1, edition: 2 };

/** Subjects, then Uncategorised, then editions; each by size, biggest first. */
export function byShelfKind<T extends { slug: string; count: number }>(a: T, b: T): number {
  return KIND_RANK[shelfKind(a.slug)] - KIND_RANK[shelfKind(b.slug)] || b.count - a.count;
}
