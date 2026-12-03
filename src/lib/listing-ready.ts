export interface Readiness {
  photo: boolean;
  text: boolean;
  shelf: boolean;
  posted: boolean;
  price: boolean;
}

export function readiness(book: {
  image_key: string | null;
  description_html: string | null;
  subject_count: number;
  telegram_message_id: number | null;
  price_pence: number | null;
}): Readiness {
  const text = (book.description_html ?? '')
    .replace(/<!--[\s\S]*?-->|<[^>]+>/g, '')
    .replace(/&(?:nbsp|#0*(?:9|10|13|32|160)|#x0*(?:9|a|d|20|a0));/gi, '')
    .trim();

  return {
    photo: Boolean(book.image_key),
    text: Boolean(text),
    shelf: book.subject_count > 0,
    posted: (book.telegram_message_id ?? 0) > 0,
    price: (book.price_pence ?? 0) > 0,
  };
}

export function readyCount(result: Readiness): number {
  return Object.values(result).filter(Boolean).length;
}
