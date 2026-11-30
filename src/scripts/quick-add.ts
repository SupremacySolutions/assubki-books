import './basket';
import { readGroup } from './group';

/**
 * The Add button on a book card.
 *
 * It lives here rather than on a page because `BookCard` can appear anywhere -
 * it was wired only inside `book/[slug].astro`, so the first page that used
 * `quickAdd` elsewhere rendered buttons that looked exactly like the working
 * ones and did nothing at all.
 *
 * Delegated from the document, so cards rendered after load are covered too.
 *
 * Deliberately thin. The main add button on a book page re-checks live stock
 * and knows about group baskets; duplicating that here would be a second copy
 * of the rule that could drift from the first. So a group member is sent to
 * the book's own page, where that flow lives, and everyone else adds against
 * the count the card was rendered with - which `addChecked` caps, and which
 * checkout re-checks properly before anything is held.
 */
export function wireQuickAdd(): void {
  document.addEventListener('click', (event) => {
    const add = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('.quick-add');
    if (!add || add.disabled) return;

    const id = add.dataset.bookId;
    if (!id) return;

    if (readGroup()) {
      window.location.href = `/book/${add.dataset.slug}`;
      return;
    }

    // Already in the basket: the pill is the way to it.
    if (add.classList.contains('is-in-basket')) {
      window.location.href = '/basket';
      return;
    }

    window.asbBasket.addChecked(id, 1, Number(add.dataset.max ?? '1'));
    window.asbBasket.setBadge(window.asbBasket.count());
    paintQuickAdds();
  });

  // Cards for books already in the basket say so from the moment they load,
  // and keep saying it: "Added" used to fade to a disabled grey, and on the
  // next visit the same card offered "Add" again as if it were not there.
  paintQuickAdds();
  document.addEventListener('basket:change', paintQuickAdds);
  window.addEventListener('storage', paintQuickAdds);
  window.addEventListener('pageshow', paintQuickAdds);
}

function paintQuickAdds(): void {
  const basket = readGroup() ? {} : window.asbBasket.read();
  for (const add of document.querySelectorAll<HTMLButtonElement>('.quick-add')) {
    const n = Number(basket[add.dataset.bookId ?? ''] ?? 0);
    add.classList.toggle('is-in-basket', n > 0);
    add.textContent = n > 0 ? '✓ In basket' : 'Add';
    if (n > 0) add.setAttribute('aria-label', `${n} in your basket - view basket`);
    else add.removeAttribute('aria-label');
  }
}
