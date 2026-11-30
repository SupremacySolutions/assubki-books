import { dropArabicArticle, foldArabic, hasArabicScript } from './arabic.ts';

/**
 * User input cannot go into MATCH raw - an unbalanced quote or a bare `OR` is
 * a syntax error, and FTS operators would let a visitor write their own query.
 * Each word is stripped to letters/digits (Arabic included), quoted, and the
 * last one gets a prefix wildcard so results narrow as you type.
 *
 * Exported for the portal's book picker, which searches a narrower set of books
 * than the catalogue does but must match them the same way - a title that can
 * be found in the shop and not in the portal is a bug report waiting to happen.
 */
export function ftsQuery(raw: string): string | null {
  /*
   * Arabic is folded first, and has to be: its vowel marks are not letters, so
   * the filter below would turn each one into a space and cut the word up.
   * The index holds the same folded spelling in `native_search` (migration
   * 0059), so "أصول" and "اصول", "الهداية" and "الهدايه" are one word to both.
   *
   * The article comes off each Arabic word, as it does in the index's second
   * copy of every word. FTS can only match the start of a word, so without
   * this "هداية" could never reach "الهداية"; with it, both sides meet on
   * "هدايه" however much of the article was typed.
   *
   * A lone Arabic letter is dropped - typically "و" typed apart from the word
   * it joins ("البداية و النهاية"). The index has no such word, and as a
   * required term it would make a correct search find nothing.
   */
  const words = foldArabic(raw)
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .map((w) => (hasArabicScript(w) ? dropArabicArticle(w) : w))
    .filter((w) => w && !/^[\u0600-\u06FF]$/.test(w))
    .slice(0, 8);
  if (!words.length) return null;
  return words.map((w, i) => (i === words.length - 1 ? `"${w}"*` : `"${w}"`)).join(' AND ');
}
