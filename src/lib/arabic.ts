/**
 * Arabic as it is typed, against Arabic as it is stored.
 *
 * One title reaches the shop spelled several ways. A supplier's list arrives
 * fully pointed; the owner types the bare letters; a customer copies the
 * spelling Google showed them, which usually has its hamzas, while most of the
 * catalogue was entered without. On the live site in November 2026, "أصول
 * الشاشي" found nothing and "اصول الشاشي" found three books - the same title,
 * one keystroke apart.
 *
 * So both sides of every comparison are folded the same way. Vowel marks and
 * tatweel go; the letters that are written either way become one:
 *
 * - the alef family (أ إ آ ٱ) is ا
 * - ta marbuta (ة, and Urdu ۃ) is ه, as are Urdu ہ and ھ
 * - alef maqsura (ى) and Persian/Urdu ی ے are ي, and ئ (hamza on ya) is ي
 * - Persian/Urdu ک is ك, and ؤ (hamza on waw) is و
 *
 * This table is the only definition. `foldArabic` applies it in TypeScript;
 * `foldArabicSql` writes the same thing as SQL, for the queries that compare
 * inside the database and for `books.native_folded` (migration 0059). Their
 * agreement is checked in scripts/test-arabic-search.mjs, so a change here
 * that the migration has not caught up with fails a test rather than quietly
 * splitting the shop's search in two.
 */

/**
 * Removed outright: tanwin, harakat, shadda, sukun and the extended marks
 * (U+064B-U+065F, which includes the hamza above and below that NFKD splits
 * off a letter), the dagger alif (U+0670), Quranic annotation marks
 * (U+06D6-U+06ED) and tatweel (U+0640), which only stretches a word for show.
 */
const MARK_CODES: readonly number[] = [
  ...range(0x064b, 0x065f),
  0x0670,
  ...range(0x06d6, 0x06ed),
  0x0640,
];

/** Each pair is [written, searched as]. */
export const ARABIC_FOLDS: readonly (readonly [string, string])[] = [
  ['أ', 'ا'], ['إ', 'ا'], ['آ', 'ا'], ['ٱ', 'ا'],
  ['ة', 'ه'], ['ۃ', 'ه'], ['ہ', 'ه'], ['ھ', 'ه'],
  ['ى', 'ي'], ['ی', 'ي'], ['ے', 'ي'], ['ئ', 'ي'],
  ['ک', 'ك'], ['ؤ', 'و'],
];

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

const MARKS = new RegExp(`[${MARK_CODES.map((c) => String.fromCodePoint(c)).join('')}]`, 'g');
const FOLD_MAP = new Map(ARABIC_FOLDS);
const FOLD_LETTERS = new RegExp(`[${ARABIC_FOLDS.map(([from]) => from).join('')}]`, 'g');

/**
 * Text with its Arabic folded. Latin and everything else pass through as
 * they are, so this is safe to run on any search or title.
 *
 * NFC first: "أ" can also arrive as "ا" followed by a combining hamza, and
 * composing it means the fold sees one letter however it was typed. (The mark
 * removal would catch the decomposed form anyway; this keeps the order of
 * operations obvious.)
 */
export function foldArabic(text: string): string {
  return text
    .normalize('NFC')
    .replace(MARKS, '')
    .replace(FOLD_LETTERS, (ch) => FOLD_MAP.get(ch) ?? ch);
}

/**
 * The same fold as a SQL expression over `column`.
 *
 * Nested `replace()` calls, with the marks written as `char()` codes so the
 * SQL never carries invisible combining characters that an editor might
 * reorder or drop. Deterministic, so SQLite accepts it in a generated column.
 */
export function foldArabicSql(column: string): string {
  let expr = column;
  for (const code of MARK_CODES) expr = `replace(${expr},char(${code}),'')`;
  for (const [from, to] of ARABIC_FOLDS) {
    expr = `replace(${expr},char(${from.codePointAt(0)}),char(${to.codePointAt(0)}))`;
  }
  return expr;
}

/**
 * The definite article, alone or behind a joining letter, as it starts a word:
 * والكتاب, بالله, فالعلم, كالبحر, للنووي, الهداية. Longest first, so "وال"
 * goes whole rather than leaving "و" behind.
 *
 * The search index keeps every word both with and without these (the
 * `native_search` column, migration 0059), and the query takes them off
 * (`ftsQuery`), so the two meet on the bare word however it was typed:
 * "هداية", "الهداية", "و النهاية" and "والنهاية" all reach their book.
 */
export const ARABIC_ARTICLES: readonly string[] = ['وال', 'بال', 'فال', 'كال', 'لل', 'ال'];

const ARTICLE = new RegExp(`^(?:${ARABIC_ARTICLES.join('|')})`);

/** One folded word without its article - possibly empty, if it was only that. */
export function dropArabicArticle(word: string): string {
  return word.replace(ARTICLE, '');
}

/**
 * The same as SQL, over text that is already folded: the article taken off
 * every word. Punctuation that sits against a word in a title - "(تهذيب",
 * "الاول،" - becomes a space first, so the word behind it is a word start.
 */
export function dropArabicArticlesSql(expr: string): string {
  let out = `' ' || ${expr} || ' '`;
  for (const p of ['(', ')', '[', ']', '،', '-', '/', ':', '.']) out = `replace(${out},'${p}',' ')`;
  for (const a of ARABIC_ARTICLES) out = `replace(${out},' ${a}',' ')`;
  return out;
}

/** Whether the text has any Arabic-script letters in it. */
export const hasArabicScript = (text: string): boolean => /[؀-ۿݐ-ݿ]/.test(text);

/**
 * An Arabic or Urdu field as it should be saved.
 *
 * Composed (NFC), with tatweel removed - it is decoration, and it broke the
 * search index's words apart - and with any vowel mark stranded at the start
 * of a word dropped, which is a slip of the keyboard rather than pointing
 * ("ٍقطف الازهار" was live). Pointing inside words is kept: it is how the
 * title reads, and the search folds it away on its own.
 */
export function cleanArabicField(value: string): string {
  return value
    .normalize('NFC')
    .replace(/ـ/g, '')
    // Escaped rather than typed: a literal range from ً to ٰ also takes in the
    // Arabic-Indic digits (U+0660-U+0669) that sit between them.
    .replace(/(^|\s)[ً-ٰٟ]+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}
