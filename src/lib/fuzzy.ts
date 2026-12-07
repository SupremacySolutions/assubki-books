/**
 * Close spellings: the search behind the search.
 *
 * Every title in this shop is a transliteration, and there is no agreed way to
 * write one. The same book is "Aqidah Tahawiyyah", "Aqeedah Tahawiya" and
 * "Aqueedah at-Tahawiyya"; "Quduri" is "Kuduri" and "Qudoori"; "Riyadhus
 * Saliheen" is "Riyad al-Salihin". The full-text index matches the letters
 * typed, so each of those found nothing - and the search log showed that about
 * a third of the searches that "found nothing" were for books on the shelf.
 *
 * This folds both sides to a rough skeleton of how the word sounds - long
 * vowels short, digraphs to one letter, articles dropped, Arabic letter
 * variants merged - and compares skeletons. It only runs when the exact search
 * found nothing, so it can be generous without crowding out a precise answer.
 */

import { foldArabic } from './arabic.ts';

const ARABIC_WORD = /[؀-ۿ]/;

/** Words that say nothing about which book: articles and joining particles. */
const PARTICLES = new Set([
  'al', 'el', 'ul', 'il', 'ad', 'ar', 'as', 'ash', 'at', 'an', 'az', 'ud', 'ur', 'us', 'ut', 'un',
  'wa', 'wal', 'bi', 'li', 'lil', 'the', 'of', 'and', 'a', 'و', 'في',
  // "Book", which Arabic and Urdu searches put in front of a title the shop
  // lists without it: "كتاب تذكرة الرشيد" for تذكرة الرشيد. (Folded already,
  // so the Urdu "کتاب" arrives as this too.)
  'كتاب',
  // "With" and "volume", which searches add around a title: "مشكاة المصابيح
  // مع مظاهر الحق", "جلد 8 السمح المحمود". And the Urdu izafat written as a
  // word of its own, "tafseer e usmani".
  'مع', 'جلد', 'e',
]);

/*
 * "Sharh" - commentary, the first word of a great many titles - is written
 * sharh, sharah, shara and sharha, and the fold below would make those
 * "sarh", "sara" and "sarha": four letters apart is too short to forgive, so
 * "shara wiqayah" never reached Sharh al Wiqayah. Spelled one way first.
 */
const SHARH = /^shar(?:a|ah|ha|hu)$/;

/** "riyadus", "nurul", "hayatus" - a word with its article glued to the end. */
const GLUED = /(.{3,})(?:ul|us|ur|ut|ud|un|ush|uz|ud|ul)$/;

/*
 * Five-letter words are only unglued when they are known to be glued. Most
 * five-letter words that end "ul" or "us" are whole words - rasul, nuzul,
 * fusul, fusus, qanun - and cutting them to three letters made rasool miss
 * Sirat Rasul Allah and made Fusus and Fusul the same title.
 */
const GLUED_SHORT = new Set(['nurul', 'darul', 'babul', 'ibnul', 'ummul', 'ruhul', 'ahlus', 'abdul']);

/*
 * The Arabic slips that are typing, not a different word.
 *
 * One letter off in five is as often another word as a typo - تفسير and تيسير
 * are two different books - so only the slips people actually make count:
 * two letters swapped (الماعني), a long vowel added, dropped or traded
 * (تبيان for تبيين), or one letter for another that sounds like it to a
 * reader who learnt the script second (لمهات for لمعات, التنقيه for التنقيح).
 */
const SOUND_ALIKE = ['هحعخء', 'اوي', 'تطة', 'سصث', 'دذضظز', 'قك'];
const LONG_VOWEL = /[اوي]/;

function arabicSlip(a: string, b: string): boolean {
  const x = [...a];
  const y = [...b];
  if (x.length === y.length) {
    const diff = x.flatMap((ch, i) => (ch === y[i] ? [] : [i]));
    if (diff.length === 1) {
      const [i] = diff;
      return SOUND_ALIKE.some((g) => g.includes(x[i]) && g.includes(y[i]));
    }
    return diff.length === 2 && diff[1] === diff[0] + 1 && x[diff[0]] === y[diff[1]] && x[diff[1]] === y[diff[0]];
  }
  const [long, short] = x.length > y.length ? [x, y] : [y, x];
  if (long.length !== short.length + 1) return false;
  for (let i = 0; i < long.length; i++) {
    if (long.slice(0, i).join('') + long.slice(i + 1).join('') === short.join('')) {
      if (LONG_VOWEL.test(long[i])) return true;
    }
  }
  return false;
}

/**
 * One word reduced to its rough sound.
 *
 * Order matters: digraphs before single letters, so "dh" becomes "d" before
 * "h" is considered, and doubled letters are collapsed last, after the
 * substitutions have made new pairs ("tahawiyyah" -> "tahauiiah" -> "tahauia").
 */
function foldLatin(word: string): string {
  let w = word;
  for (const [from, to] of [
    ['aa', 'a'], ['ee', 'i'], ['ii', 'i'], ['oo', 'u'], ['uu', 'u'], ['ou', 'u'],
    ['dh', 'd'], ['th', 't'], ['kh', 'k'], ['gh', 'g'], ['sh', 's'], ['zh', 'z'], ['ph', 'f'],
    ['q', 'k'], ['z', 'd'], ['e', 'i'], ['o', 'u'], ['y', 'i'], ['w', 'u'],
  ] as const) {
    w = w.split(from).join(to);
  }
  w = w.replace(/(.)\1+/g, '$1');
  // The closing "h" of "Binayah", "Tuhfah", "Kifayah" is the ta marbuta, which
  // half of all spellings leave off.
  return w.length > 3 ? w.replace(/([aiu])h$/, '$1') : w;
}

/**
 * One Arabic word without its article. The letters have already been folded by
 * `foldArabic` in lib/arabic.ts - which `foldWords` runs on the whole text
 * first - so only the article is left to deal with here.
 */
function dropArticle(word: string): string {
  // The definite article, alone or behind a joining letter: البناية, والكتاب.
  let w = word;
  if (w.length > 4) w = w.replace(/^(?:[وفبكل])?ال/, '');
  else if (w.length > 3) w = w.replace(/^ال/, '');
  /*
   * Urdu writes a closing ta marbuta as an open ت: "ہدایت القرآن" for هداية
   * القرآن, "تحفت" for تحفة. Both sides end in ه once folded. Only here, in
   * the fallback, and only at the end of a longer word - ت is a letter of its
   * own everywhere else, and the exact index must not confuse them.
   */
  return w.length >= 4 ? w.replace(/ت$/, 'ه') : w;
}

/** The words of a title or a query, each folded, particles dropped. */
export function foldWords(text: string): string[] {
  const out: string[] = [];
  /*
   * Arabic is folded before NFKD, not after. NFKD splits "أ" into "ا" and a
   * combining hamza, and the punctuation filter below turns that mark into a
   * space - so "أصول" became two words, "ا" and "صول", and matched nothing.
   * Folding first leaves NFKD only Latin accents to take apart.
   */
  const words = foldArabic(text)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    // A number typed against a word is two words: "8السمح", "vol2".
    .replace(/(\p{N})(?=\p{L})|(\p{L})(?=\p{N})/gu, '$1$2 ')
    .split(/\s+/)
    .filter(Boolean);
  for (const raw of words) {
    if (PARTICLES.has(raw)) continue;
    let w: string;
    if (/[؀-ۿ]/.test(raw)) {
      w = dropArticle(raw);
    } else {
      const glued = GLUED.exec(raw);
      const unglue = glued && (raw.length > 5 || GLUED_SHORT.has(raw));
      w = foldLatin(SHARH.test(raw) ? 'sharh' : unglue ? glued[1] : raw);
    }
    if (w && !PARTICLES.has(w)) out.push(w);
  }
  return out;
}

/**
 * Edit distance with a ceiling, counting two swapped letters as one slip -
 * "trimizi" for "tirmidhi" is one finger ahead of the other, not two mistakes.
 */
function within(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  let before: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        row[j] = Math.min(row[j], before[j - 2] + 1);
      }
      best = Math.min(best, row[j]);
    }
    if (best > max) return false;
    before = prev;
    prev = row;
  }
  return prev[b.length] <= max;
}

/**
 * How well one query word matches one title word: 3 exact, 2 the start of it,
 * 1 a slip of the keyboard, 0 not at all. Short words must match exactly or as
 * a start - "us" one letter off is half the dictionary.
 */
const ARABIC_SLIP = 0.9;

function wordScore(q: string, t: string): number {
  if (q === t) return 3;
  if (q.length >= 2 && t.startsWith(q)) return 2;
  if (q.length >= 4 && t.length >= 4 && q.startsWith(t)) return 2;
  // Five letters one off is a different word as often as a typo ("sawat",
  // "salat"); from six it is nearly always the same one.
  if (q.length >= 6 && within(q, t, q.length >= 9 ? 2 : 1)) return 1;
  /*
   * Arabic is written without its short vowels, so its words are short: a
   * five-letter Arabic word carries what a nine-letter transliteration does,
   * and the six-letter floor above meant an Arabic typo was never forgiven.
   * "لمهات التنقيح" for لمعات, "روح الماعني" for المعاني, "التبيان الحقائق"
   * for تبيين - each one slip in five letters, each a book on the shelf. Four
   * letters stays exact: one off there is usually another word. And only the
   * slips `arabicSlip` allows, so تيسير never finds تفسير. Scored a shade
   * under a Latin slip: `closest` never lets it carry a match on its own,
   * since الكافية (al-Kafiyah) and الكفاية (al-Kifayah) are a swap apart and
   * two different books.
   */
  if (q.length >= 5 && t.length >= 5 && ARABIC_WORD.test(q) && arabicSlip(q, t)) return ARABIC_SLIP;
  return 0;
}

export interface Folded {
  id: number;
  words: string[];
}

/**
 * The ids that match `query`, best first.
 *
 * Every query word has to land, except that a query of four words or more may
 * drop one in three - "sahih muslim full set" is still asking for Sahih Muslim.
 * Three words must all land: dropping one of "quran made easy" leaves "made
 * easy", which is a different book. Scored by how well the words land, so an
 * exact spelling beats a near one.
 */
export function closest(query: string, index: Folded[], limit = 48): number[] {
  const q = foldWords(query);
  if (!q.length || q.join('').length < 3) return [];
  const needed = q.length <= 3 ? q.length : q.length - Math.floor(q.length / 3);

  const scored: { id: number; score: number }[] = [];
  for (const doc of index) {
    let hits = 0;
    let score = 0;
    // At least one word has to match better than an Arabic slip.
    let firm = false;
    for (const w of q) {
      let best = 0;
      for (const t of doc.words) {
        const s = wordScore(w, t);
        if (s > best) best = s;
        if (best === 3) break;
      }
      if (best) {
        hits++;
        score += best;
        if (best > ARABIC_SLIP) firm = true;
      }
    }
    if (firm && hits >= needed) scored.push({ id: doc.id, score: score * 10 - doc.words.length / 10 });
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s) => s.id);
}

/** The same skeleton as a single key, for grouping spellings of one search. */
export function foldKey(text: string): string {
  return foldWords(text).join(' ');
}
