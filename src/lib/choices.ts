/**
 * Choices: the words around them.
 *
 * A listing can be sold three ways - as one thing, in choices (colours, sizes,
 * bindings), or as a set of volumes bought whole or in parts. The data model
 * is in migration 0059; this is how the shop and the portal talk about it.
 *
 * Pure, so the book page, the card, the portal and the API all say the same
 * thing about the same row.
 */

/** What the owner is offered for "What is the choice?". Anything else is typed. */
export const CHOICE_NAMES = ['Colour', 'Size', 'Binding', 'Edition', 'Language', 'Cover'] as const;

/** How many choices a listing may have. A picker of more stops being a picker. */
export const MAX_CHOICES = 24;

/** How long a choice's name may be. "Navy Blue" fits a chip; a paragraph does not. */
export const MAX_LABEL = 40;

/** And the name of the choice itself. */
export const MAX_CHOICE_NAME = 30;

/**
 * A choice's full title: the listing's, with the choice after it.
 *
 * Stored on the choice's own row, because that row's title is what an order
 * line, an invoice, the basket and the owner's messages snapshot - and "Green"
 * on its own tells nobody which book was bought.
 */
export function choiceTitle(listingTitle: string, label: string): string {
  return `${listingTitle.trim()} - ${label.trim()}`.slice(0, 300);
}

/** Plural of a choice name, lower case: "colours", "sizes", "bindings". */
export function choicePlural(name: string | null | undefined): string {
  const word = (name ?? '').trim().toLowerCase();
  if (!word) return 'choices';
  if (/(s|x|z|ch|sh)$/.test(word)) return `${word}es`;
  if (/[^aeiou]y$/.test(word)) return `${word.slice(0, -1)}ies`;
  return `${word}s`;
}

/** "4 colours", or "1 colour" for the odd listing down to its last one. */
export function choiceCount(name: string | null | undefined, n: number): string {
  if (n === 1) return `1 ${(name ?? 'choice').trim().toLowerCase() || 'choice'}`;
  return `${n} ${choicePlural(name)}`;
}

/** A volume range as the shop has always said it. */
export function rangeLabel(from: number, to: number): string {
  return from === to ? `Volume ${from}` : `Volumes ${from}-${to}`;
}

/**
 * What a set's option is called in the picker.
 *
 * The name the owner typed, when there is one - "Brown", "The six together" -
 * with the range underneath when the name does not already say it. Before
 * this the picker ignored the name and printed the range, which is how a
 * Mushaf in four colours came to be offered as "Volume 1" to "Volume 4".
 */
export function setOptionLabel(opt: {
  choice_label: string | null;
  set_from: number | null;
  set_to: number | null;
  set_part?: number;
}, setTotal: number): { label: string; detail: string | null } {
  const from = opt.set_from ?? 1;
  const to = opt.set_to ?? setTotal;
  const range = rangeLabel(from, to);
  const whole = from === 1 && to === setTotal;
  const named = opt.choice_label?.trim();
  if (!named) return { label: whole ? 'Complete set' : range, detail: whole ? range : null };
  const saysRange = /\bvol(ume)?s?\b/i.test(named) || /\d/.test(named);
  return { label: named, detail: saysRange ? null : range };
}

const slugPart = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);

/** A slug for a new choice: the listing's, with the choice's name after it. */
export function choiceSlug(listingSlug: string, label: string): string {
  const tail = slugPart(label) || 'choice';
  return `${listingSlug.slice(0, 110)}-${tail}`;
}
