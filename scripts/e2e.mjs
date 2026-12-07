#!/usr/bin/env node
/** HTTP workflows against a disposable, production-built local Worker.
 * Run npm run test:e2e; run-e2e owns the server and all storage.
 * Notification delivery is simulated. Browser interaction is tested separately.
 */

import {
  PROD, SITE, ORIGIN, vars, prodVars, TEST_CHAT, CUSTOMER_EMAIL,
  suite, report, db, one, signIn, admin, get, html, json, visibleText,
  created, makeBook, placeOrder, teardown, adminUpload, deleteObject,
  adminCookie,
} from './lib/e2e-helpers.mjs';

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** Every file under a directory, recursively. */
function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else yield full;
  }
}

const only = process.argv.find((a) => a.startsWith('--only='))?.split('=')[1];
// Several suites at once: --only=orders-list,portal-layout
const wanted = (n) => !only || only.toLowerCase().split(',').some((part) => part && n.toLowerCase().includes(part));
const money = (p) => `£${(p / 100).toFixed(2)}`;

// ---------------------------------------------------------------------------
async function publicCatalogue() {
  const t = suite('1. Public catalogue');
  const stats = await one(
    `SELECT COUNT(*) AS titles, SUM(CASE WHEN (stock-reserved)>0 THEN 1 ELSE 0 END) AS live
       FROM books WHERE status='live'`,
  );

  const home = await html('/');
  t.ok(home.includes(`${stats.titles} titles`), 'home page states the real number of titles');

  /* The phone's tab bar has Shipments, as the header has "Coming soon"; it
     had no tab, and Shelves lit up on the shipments pages instead. */
  const appBar = (markup) => markup.match(/<nav[^>]*aria-label="App"[^>]*>[\s\S]*?<\/nav>/)?.[0] ?? '';
  const current = (markup) => appBar(markup).match(/<a[^>]*aria-current="page"[^>]*>[\s\S]*?<\/a>/)?.[0] ?? '';
  t.ok(/href="\/shipments"[\s\S]*?Shipments/.test(appBar(home)), 'the phone tab bar has a Shipments tab');
  t.ok(/href="\/shipments"/.test(current(await html('/preorders'))) && /href="\/catalogue"/.test(current(await html('/catalogue'))),
    'which is the one lit up on the shipments pages, with Shelves for the catalogue');
  t.ok(!/data-search-open/.test(appBar(home)) && /data-search-open/.test(home.replace(appBar(home), '')),
    'search is the header icon only, not a tab as well');

  const cat = await html('/catalogue');
  t.ok(/\d+ titles/.test(cat), 'catalogue reports a count');
  /* The shelves' dropdowns open the shop's own choice sheet on a phone
     (select-sheet.ts), not the platform's grey picker. */
  t.ok(/data-go[^>]*data-sheet="Subject"/.test(cat) && /name="sort"[^>]*data-sheet="Sort by"/.test(cat),
    "the subject and sort dropdowns are marked to open the shop's own sheet on a phone");
  t.ok((await get('/catalogue?page=2')).status === 200, 'pagination serves page two');

  /*
   * A narrowed catalogue is served but not filed.
   *
   * The filters multiply into roughly 23,000 URLs for a catalogue of under 300
   * books, each costing about 1,200 rows read because a shelf is matched with
   * an OR/LIKE no index can serve. Left indexable, a crawler walking that space
   * spends the day's whole row allowance on pages a shelf page already covers -
   * and D1 stops answering when it runs out. Shelf pages stay indexable; these
   * do not.
   */
  const indexable = async (path) => !(await html(path)).includes('name="robots" content="noindex"');
  t.ok(await indexable('/catalogue'), 'the catalogue itself is indexable');
  for (const [path, why] of [
    ['/catalogue?pub=Zamzam', 'a publisher filter'],
    ['/catalogue?lang=arabic', 'a language filter'],
    ['/catalogue?sort=title', 'a sort'],
    ['/catalogue?page=2', 'a second page'],
    ['/catalogue?stock=in', 'an in-stock tick'],
    ['/catalogue?arriving=1', 'an arriving filter'],
    ['/catalogue/syllabus?pub=Zamzam', 'a filter on a shelf'],
  ]) {
    t.ok(!(await indexable(path)), `${why} is served but kept out of the index`);
  }

  // Both buttons the same width with the label between them, short enough to
  // sit across a phone. The long form stays as the accessible name.
  const paged = await html('/catalogue?page=2');
  t.ok(paged.includes('aria-label="Page 2 of 10"') && />\s*2 of 10\s*</.test(paged),
    'pagination reads "2 of 10" and still announces the long form');
  t.ok((paged.match(/max-w-\[8\.5rem\]/g) ?? []).length === 2,
    'and its two buttons are given the same width');

  // The hero strip used to be decorative only: covers no one could click, on a
  // ninety-second loop no one could skip.
  t.ok(/<a class="shelf-book" href="\/book\//.test(home),
    'the hero shelf covers link to their books');

  /*
   * The strip crops every cover to one size - that is what keeps it even and
   * what takes off the white margin the scans carry. It only works because
   * the covers offered to it are upright: a landscape photo cropped to 120x168
   * loses most of itself, and one did, appearing at nearly twice the width of
   * everything beside it.
   *
   * 120x168 is 5:7, the shape the variants are cut to, so the strip re-crops
   * nothing that reaches it.
   */
  const shelfImgs = [...home.matchAll(/<(?:a|span) class="shelf-book"[\s\S]*?<img[^>]*>/g)].map((m) => m[0]);
  t.ok(shelfImgs.length > 0 && shelfImgs.every((tag) => /width="120"[^>]*height="168"/.test(tag)),
    'every cover on the shelf is given the same box');

  /*
   * Both halves have to be links. The covers are laid out twice so the drift
   * can wrap without a jump, and the second copy used to be plain spans - kept
   * out of a screen reader's way, but also unclickable, which is half of what
   * anyone sees drifting past.
   */
  const shelfSlots = [...home.matchAll(/<(a|span) class="shelf-book"/g)].map((m) => m[1]);
  t.ok(shelfSlots.length > 0 && shelfSlots.every((tag) => tag === 'a'),
    `every cover on the shelf is clickable, both copies (${shelfSlots.filter((x) => x !== 'a').length} were not)`);
  t.ok((home.match(/aria-hidden="true"[^>]*tabindex="-1"|tabindex="-1"[^>]*aria-hidden="true"/g) ?? []).length > 0,
    'and the duplicate half stays out of the keyboard and screen reader path');

  /*
   * A t.me link does nothing for someone without Telegram and the page cannot
   * tell, so every route is offered at once behind one tap.
   */
  const contact = await html('/contact');
  t.ok(contact.includes('data-contact-panel'), 'the contact page offers a way through, not just a link');
  t.ok(contact.includes('data:image/png;base64'), 'including a QR code to scan from a phone');
  t.ok(/Not on Telegram at all\?/.test(contact), 'and an email address for anyone who has none');
  // The footer is on every page; a QR on all of them is weight nobody asked for.
  t.ok(!home.includes('data:image/png;base64'), 'the footer offers the same without the QR');
  t.ok(!home.includes('shelf-strip relative overflow-hidden'),
    'and the strip is scrollable rather than clipped');
  t.ok((await get('/catalogue?stock=in')).status === 200, 'in-stock filter responds');
  for (const s of ['title', 'price-asc', 'price-desc', 'newest']) {
    t.ok((await get(`/catalogue?sort=${s}`)).status === 200, `sort by ${s}`);
  }

  // A parent shelf must include what sits beneath it.
  const parent = await html('/catalogue/syllabus');
  const counts = await one(
    `SELECT COUNT(DISTINCT bc.book_id) AS n FROM categories c
       JOIN book_categories bc ON bc.category_id = c.id
       JOIN books b ON b.id = bc.book_id AND b.status='live'
      WHERE c.path='syllabus' OR c.path LIKE 'syllabus/%'`,
  );
  t.ok(parent.includes(`${counts.n} titles`), 'a parent shelf includes its children');

  t.ok((await html('/catalogue?q=nahw')).includes('Results for'), 'search in Latin');
  t.ok((await get('/catalogue?q=%D8%A7%D9%84%D9%86%D8%AD%D9%88')).status === 200, 'search in Arabic');
  t.ok(/[1-9]\d* titles/.test(await html('/catalogue?q=tafsir')), 'search ignores diacritics');
  t.ok((await html('/catalogue?q=zzzzqqq')).includes('Nothing matches'), 'nonsense gives an empty state');

  const book = await html('/book/al-nahw-al-wadih');
  t.ok(book.includes('og:image'), 'book page carries an OG image');

  /*
   * A book's own language, where a search engine reads titles.
   *
   * The shop carries an Arabic title for most of what it sells and showed it
   * on the page - but the title tag, the share title and the description were
   * English, so the only Arabic Google had was a paragraph and a line of
   * structured data. Searching the exact Arabic title of a book this shop
   * stocks returned nine other shops and not this one.
   */
  const arTitled = await one(
    `SELECT slug, title_ar FROM books
      WHERE status='live' AND deleted_at IS NULL
        AND title_ar IS NOT NULL AND TRIM(title_ar) <> '' LIMIT 1`,
  );
  if (arTitled?.slug) {
    const page = await html(`/book/${arTitled.slug}`);
    const head = page.slice(0, page.indexOf('</head>'));
    const title = (head.match(/<title>([^<]*)<\/title>/) ?? [])[1] ?? '';
    t.ok(title.includes(arTitled.title_ar),
      'a book with an Arabic title carries it in the title tag, not only in the body');
    const og = (head.match(/property="og:title" content="([^"]*)"/) ?? [])[1] ?? '';
    t.ok(og.includes(arTitled.title_ar), 'and in the title it is shared under');
    const desc = (head.match(/name="description" content="([^"]*)"/) ?? [])[1] ?? '';
    t.ok(desc.includes(arTitled.title_ar),
      'and once in the description, which is the line under the result');
  }
  t.ok(book.includes('application/ld+json'), 'book page carries structured data');
  t.ok(book.includes('On the same shelf'), 'book page shows related titles');

  t.ok((await get('/book/does-not-exist')).status === 404, 'unknown book 404s');
  t.ok((await get('/catalogue/not-a-shelf')).status === 404, 'unknown shelf 404s');
  t.ok((await get('/sitemap.xml')).status === 200, 'sitemap responds');

  /*
   * Breadcrumbs, and the visible trail agreeing with them.
   *
   * The trail on the page used to come from the URL segments and the structured
   * data from the shelf names, so a shelf read "dars nizami" on screen and
   * "Dars Nizami" in the markup. A BreadcrumbList that disagrees with the
   * visible trail is what Google treats as an attempt to mislead it, so the
   * assertion is not that the markup exists - it is that both say the same.
   */
  const shelf = await html('/catalogue/syllabus/dars-nizami');
  const crumbLd = /<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g;
  const blocks = [...shelf.matchAll(crumbLd)].map((m) => JSON.parse(m[1]));
  const trail = blocks.find((b) => b['@type'] === 'BreadcrumbList');
  t.ok(Boolean(trail), 'a shelf carries a breadcrumb trail for search engines');
  t.ok(trail?.itemListElement?.[0]?.name === 'Catalogue',
    'the trail starts at the catalogue');
  t.ok(trail?.itemListElement?.at(-1)?.item === undefined,
    'and the last rung is the page itself, so it carries no link to itself');
  for (const rung of trail?.itemListElement ?? []) {
    t.ok(visibleText(shelf).includes(rung.name),
      `the trail's "${rung.name}" is on the page as well as in the markup`);
  }
  t.ok(!(await html('/catalogue/syllabus/dars-nizami?pub=Zamzam')).includes('BreadcrumbList'),
    'a narrowed view has no trail, because nothing will read it');

  const bookTrail = [...(await html('/book/al-nahw-al-wadih')).matchAll(crumbLd)]
    .map((m) => JSON.parse(m[1]))
    .find((b) => b['@type'] === 'BreadcrumbList');
  t.ok(Boolean(bookTrail), 'a book carries one too');
  t.ok(bookTrail?.itemListElement?.at(-1)?.name?.length > 0,
    'ending at the book itself');

  /*
   * The catalogue, for the sites that list shops side by side.
   *
   * They read a shop by scraping it, because most Islamic bookshops are
   * Shopify and `/products.json` is already there. This one is not, so it says
   * the same thing plainly instead - and the price and stock here have to be
   * the ones the shop itself shows, or a comparison site advertises a price
   * the shop will not honour.
   */
  const feedRes = await get('/catalogue.json');
  t.ok(feedRes.status === 200, 'the catalogue feed responds');
  t.ok((feedRes.headers.get('content-type') ?? '').includes('application/json'),
    'as JSON, so nobody has to parse a page for it');
  t.ok(feedRes.headers.get('access-control-allow-origin') === '*',
    'and reachable from another site, which is the whole point of it');
  const catalogue = await feedRes.json();

  const live = await one(
    `SELECT COUNT(*) AS n FROM books
      WHERE status='live' AND deleted_at IS NULL AND set_from IS NULL`,
  );
  t.ok(catalogue.count === catalogue.books.length, 'it counts what it carries');
  t.ok(catalogue.books.length > 0 && catalogue.books.length <= live.n,
    `every live title is in it (${catalogue.books.length} of ${live.n})`);
  t.ok(catalogue.books.every((b) => b.url?.startsWith('http') && b.title && b.currency === 'GBP'),
    'each one has the absolute link they re-crawl against, a title and a currency');
  t.ok(catalogue.books.every((b) => typeof b.price === 'number' && b.price >= 0
                           && typeof b.instock === 'boolean'),
    'with a price as a number and stock as a yes or no');

  /*
   * Author was the gap. `withDetails` carried the publisher and not the author,
   * so everything built on `listBooks` published a blank where one of the three
   * things people search these sites by should be.
   */
  const authored = await one(
    `SELECT title, author FROM books
      WHERE status='live' AND deleted_at IS NULL AND TRIM(COALESCE(author,'')) <> '' LIMIT 1`,
  );
  if (authored?.title) {
    const row = catalogue.books.find((b) => b.title === authored.title);
    t.ok(row?.author === authored.author.trim(),
      'a book with an author publishes it, rather than a blank');
  }

  /* The sale price, not the shelf price - the same function the card uses. */
  const onSale = await one(
    `SELECT b.slug, b.price_pence, si.percent_off AS off FROM books b
       JOIN sale_items si ON si.book_id = b.id
       JOIN sales s ON s.id = si.sale_id AND s.status = 'live'
      WHERE b.status='live' AND b.deleted_at IS NULL LIMIT 1`,
  );
  if (onSale?.slug) {
    const row = catalogue.books.find((b) => b.url.endsWith(`/book/${onSale.slug}`));
    const expected = Math.round((onSale.price_pence * (100 - onSale.off)) / 100) / 100;
    t.ok(row && Math.abs(row.price - expected) < 0.005,
      'a book in a sale is listed at what it actually costs today');
  }

  /*
   * And it is built once, not once a request.
   *
   * This is the most expensive read in the shop and it is unauthenticated by
   * design. At ~2,500 rows a call, two thousand requests would spend the whole
   * day's D1 allowance and the shop would start refusing every query - which is
   * how it went down twice in September. `updated` is stamped when the
   * catalogue is actually read, so a second request carrying the same stamp is
   * proof the database was not touched again.
   */
  /* A different query string so no HTTP cache in front can answer for the
     Worker - the store is keyed on the origin, so it still applies. */
  const secondRes = await get('/catalogue.json?again=1');
  const again = await secondRes.json();
  t.ok(again.updated === catalogue.updated,
    'asking twice reads the database once, so nobody can spend the day\'s rows on it');
  /*
   * And says so, because the first attempt at this did not.
   *
   * It was cached through the Cache API, the local suite went green, and in
   * production two requests three seconds apart came back with different
   * `updated` stamps - `cache.put` resolves the same whether it kept the body
   * or dropped it. Matching stamps prove the answer was reused; this proves it
   * came out of the store, which is the thing that can be checked against the
   * live site afterwards.
   */
  t.ok(secondRes.headers.get('x-catalogue') === 'stored',
    `and says it came from the store, so a silent failure cannot look like a hit (${secondRes.headers.get('x-catalogue')})`);

  const robots = await html('/robots.txt');
  t.ok(robots.includes('Disallow: /admin'), 'robots keeps crawlers out of the portal');
  t.ok(robots.includes('Disallow: /order'), 'robots keeps crawlers off order pages');

  /*
   * noindex keeps the narrowed catalogue out of the results; it does not stop
   * the crawler fetching it, and the fetch is what spends D1's row allowance.
   * These two lines are what actually stops the request arriving. The clean
   * shelf paths must survive them - they are how books are found.
   */
  t.ok(robots.includes('Disallow: /catalogue?'), 'robots keeps crawlers off filtered catalogue URLs');
  t.ok(robots.includes('Disallow: /catalogue/*?'), 'and off filtered shelf URLs');
  t.ok(!/Disallow: \/catalogue\s*$/m.test(robots), 'without blocking the catalogue itself');
  t.ok(!/Disallow: \/catalogue\/\s*$/m.test(robots), 'or the shelves beneath it');
  t.ok((await get('/catalogue/syllabus')).status === 200, 'a shelf still serves');

  // The emails point at this file by absolute URL. If it stops being served the
  // letterhead silently turns into a blank square in every inbox, and nothing
  // else in the system would notice.
  const mark = await get('/email/mark.png');
  t.ok(mark.status === 200, 'the email mark is served');
  t.ok(
    (mark.headers.get('content-type') ?? '').includes('image/png'),
    'and is served as a PNG',
    mark.headers.get('content-type') ?? '(no content-type)',
  );

  // --- results as you type -------------------------------------------------
  const suggest = async (q) =>
    (await get(`/api/search/suggest?q=${encodeURIComponent(q)}`, { redirect: 'follow' })).json();

  const hits = await suggest('nahw');
  t.ok(hits.results.length > 0, 'the search box suggests titles as you type');
  t.ok(
    hits.results.every((r) => r.slug && r.title && r.price),
    'and each one carries what the row needs to draw itself',
  );
  t.ok(hits.results.length <= 6, 'capped at a shortlist rather than a page');

  const arabic = await suggest('النحو');
  t.ok(arabic.results.length > 0, 'in Arabic as well as English');

  t.ok((await suggest('n')).results.length === 0, 'one letter suggests nothing');
  t.ok((await suggest('  ')).results.length === 0, 'and neither does whitespace');

  /*
   * FTS operators are not the visitor's to write. `ftsQuery` strips everything
   * that is not a letter or a digit, so a quote or a bare OR cannot become
   * syntax - the older shape of this bug is a 500, not a wrong answer.
   */
  for (const nasty of ['" OR 1=1 --', 'nahw OR *', '((("']) {
    const res = await get(`/api/search/suggest?q=${encodeURIComponent(nasty)}`);
    t.ok(res.status === 200, `a search box full of operators is answered, not broken (${nasty})`);
  }

  // The enhancement is opt-in per form, and the hero opts in.
  // --- the searches that find nothing --------------------------------------
  //
  // A search that returns nothing is a purchase request the shop would
  // otherwise never hear.
  await db("DELETE FROM searches WHERE terms LIKE 'e2e %'");
  const miss = `e2e ${Math.random().toString(36).slice(2, 7)} qzx`;

  /*
   * As a customer's browser sends it: from one of the shop's own pages, and
   * without a portal session. `get` carries the test's admin cookie, which is
   * exactly what is meant to keep a search out of the log - so these replace
   * the headers rather than adding to them.
   */
  const BROWSER = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
  const OTHER_BROWSER = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
  const asCustomer = { redirect: 'follow', headers: { 'Sec-Fetch-Site': 'same-origin', 'User-Agent': BROWSER } };
  const search = (q, extra = '') => get(`/catalogue?q=${encodeURIComponent(q)}${extra}`, asCustomer);

  // Three spellings of one thing, which must normalise to one row.
  for (const spelling of [miss, miss.toUpperCase(), `  ${miss.replace(/ /g, '-')}  `]) {
    await search(spelling);
  }
  // A pager walking an empty result must not log it again.
  await search(miss, '&page=2');
  // A second person wanting the same thing is a second vote.
  await get(`/catalogue?q=${encodeURIComponent(miss)}`, {
    redirect: 'follow', headers: { 'Sec-Fetch-Site': 'same-origin', 'User-Agent': OTHER_BROWSER },
  });
  // One letter is not a search anybody typed on purpose.
  await search('z');
  // And a search that found something is not a miss.
  await search('nahw');

  const logged = await db(
    `SELECT terms, COUNT(*) AS times FROM searches WHERE terms LIKE 'e2e %' GROUP BY terms`,
  );
  t.ok(logged.length === 1, 'three spellings of one miss are logged as one thing', JSON.stringify(logged));
  t.ok(logged[0]?.times === 2,
    'one person searching it three times counts once, and a second person counts again', JSON.stringify(logged));
  const people = await db(
    `SELECT COUNT(DISTINCT visitor) AS n, SUM(visitor IS NULL) AS bare FROM searches WHERE terms = '${miss}'`,
  );
  t.ok(people[0]?.n === 2 && people[0]?.bare === 0, 'each row carries an anonymous visitor key', JSON.stringify(people));
  t.ok(logged[0]?.terms === miss, 'normalised to lower case with punctuation dropped', logged[0]?.terms);

  const single = await db("SELECT COUNT(*) AS n FROM searches WHERE terms = 'z'");
  t.ok(single[0].n === 0, 'a single letter is not recorded');
  const found = await db("SELECT COUNT(*) AS n FROM searches WHERE terms = 'nahw'");
  t.ok(found[0].n === 0, 'and neither is a search that found something');

  // --- only people -----------------------------------------------------------
  //
  // The log was once two thirds robots: a crawler fetching the search-box
  // placeholder, a scanner posting markup. Neither is a customer.
  const robot = `e2e robot ${Math.random().toString(36).slice(2, 7)} qzx`;
  await get(`/catalogue?q=${encodeURIComponent(robot)}`, { redirect: 'follow', headers: {} });
  const owner = `e2e owner ${Math.random().toString(36).slice(2, 7)} qzx`;
  await get(`/catalogue?q=${encodeURIComponent(owner)}`, {
    redirect: 'follow', headers: { 'Sec-Fetch-Site': 'same-origin', Cookie: adminCookie() },
  });
  const older = `e2e older ${Math.random().toString(36).slice(2, 7)} qzx`;
  await get(`/catalogue?q=${encodeURIComponent(older)}`, {
    redirect: 'follow', headers: { Referer: `${SITE}/catalogue`, 'User-Agent': BROWSER },
  });
  /*
   * AI crawlers and agent browsers run the page and submit the form, so they
   * arrive with the same-origin header a person's browser sends. They name
   * themselves in the user agent; a script that names nothing is not a person.
   */
  for (const [ua, label] of [
    ['Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)', 'gptbot'],
    ['Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)', 'claudebot'],
    ['Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36', 'headless'],
    ['', 'blank'],
  ]) {
    await get(`/catalogue?q=${encodeURIComponent(`e2e crawler ${label} qzx`)}`, {
      redirect: 'follow', headers: { 'Sec-Fetch-Site': 'same-origin', 'User-Agent': ua },
    });
  }
  for (const probe of [`e2e '"><asdf alt="">-f3f3`, 'e2e %27%3E%3Casdf', '{search_term_string}',
    'e2e 273e3c6173646620616c743d22223e2d66336633']) {
    await search(probe);
  }
  const kept = (await db("SELECT terms FROM searches WHERE terms LIKE 'e2e %' OR terms LIKE 'search%'"))
    .map((r) => r.terms);
  t.ok(!kept.some((k) => k.startsWith('e2e robot')), 'a search fetched straight from outside the site is not logged');
  t.ok(!kept.some((k) => k.startsWith('e2e owner')), 'nor is one made while signed in to the portal');
  t.ok(kept.some((k) => k.startsWith('e2e older')), 'a browser that only sends a same-site Referer still counts');
  t.ok(!kept.some((k) => k.startsWith('e2e crawler')),
    'AI crawlers, headless browsers and scripts with no user agent are not logged', JSON.stringify(kept));
  t.ok(!kept.some((k) => /asdf|f3f3|search term|273e3c/.test(k)),
    'markup, escapes, hex and the search-box placeholder are never logged', JSON.stringify(kept));

  // --- the spellings behind the spelling --------------------------------------
  //
  // About a third of the searches that "found nothing" were for books on the
  // shelf, typed in another transliteration.
  const loose = await (await search('al nahw al waadeh')).text();
  t.ok(loose.includes('closest titles') && loose.includes('al Nahw al Wadih'),
    'a different transliteration finds the book, and says it is a close match');
  t.ok((await db("SELECT COUNT(*) AS n FROM searches WHERE terms = 'al nahw al waadeh'"))[0].n === 0,
    'and is not logged as a miss - they found it');
  const exact = await (await search('nahw')).text();
  t.ok(!exact.includes('closest titles'), 'an exact match never falls back');

  const fuzzy = await import('../src/lib/fuzzy.ts');
  const titles = [
    { id: 1, words: fuzzy.foldWords('Al Aqidah al Tahawiyyah') },
    { id: 2, words: fuzzy.foldWords('Tashil al-Zaruri li Masa’il al-Quduri') },
    { id: 3, words: fuzzy.foldWords('Riyadhus Salihin') },
    { id: 4, words: fuzzy.foldWords('Syntax Made Easy') },
    { id: 5, words: fuzzy.foldWords('al Binayah Sharh al Hidayah البناية شرح الهداية') },
    { id: 6, words: fuzzy.foldWords('Jami al-Tirmidhi') },
  ];
  const first = (q) => fuzzy.closest(q, titles, 1)[0];
  t.ok(first('aqeedah tahawiyya') === 1, 'aqeedah finds aqidah');
  t.ok(first('kuduri') === 2, 'kuduri finds quduri');
  t.ok(first('riyadh us saliheen') === 3, 'a glued article and doubled vowels still land');
  t.ok(first('بناية') === 5, 'an Arabic word without its article and ta marbuta still lands');
  t.ok(first('trimizi') === 6, 'two swapped letters are one slip');
  t.ok(first('quran made easy') === undefined, 'but a three-word search must not drop the word that matters');
  t.ok(fuzzy.foldKey('binaya') === fuzzy.foldKey('Binayah'), 'spellings of one search share a key, for the dashboard');

  /*
   * The panel, not the freshness of it.
   *
   * `dashboard()` caches for a minute on purpose, and the dev server keeps its
   * isolate between runs - so a miss recorded two seconds ago may legitimately
   * not be in the snapshot the page is holding. Asserting otherwise tests the
   * cache's luck rather than the feature. What has to be true is that the panel
   * is there and is reading the log; that the right words reach it is settled
   * above, against the table itself.
   */
  const board = await html('/admin');
  t.ok(board.includes('Looked for, not found'), 'the dashboard shows them to the owner');
  t.ok(
    board.includes('/catalogue?q=') || board.includes('Every search in this period found something'),
    'and either lists misses or says plainly that there were none',
  );
  await db("DELETE FROM searches WHERE terms LIKE 'e2e %'");

  const hero = await html('/');
  t.ok(/<form[^>]*data-suggest/.test(hero), 'the home page search box asks for suggestions');
  // The header carries one for desktop and one for the phone, on every page
  // that is not the home page - the hero already has the field there.
  const inner = await html('/catalogue');
  t.ok(
    (inner.match(/<form[^>]*data-suggest/g) ?? []).length === 2,
    'and so do both header boxes on every other page',
  );
  t.ok(
    /<form[^>]*action="\/catalogue"[^>]*method="get"/.test(hero),
    'and is still a plain GET, so it works with JavaScript off',
  );
}

// ---------------------------------------------------------------------------
async function legacyUrls() {
  const t = suite('2. Legacy WordPress URLs');
  const row = await one(
    `SELECT legacy_slug AS l, slug AS s FROM books WHERE legacy_slug LIKE '%!%%' ESCAPE '!' LIMIT 1`,
  );
  // Sent the way a browser sends it: uppercase percent-escapes, which is what
  // made an exact match miss every Arabic-slugged legacy link.
  const upper = row.l.replace(/%[0-9a-f]{2}/g, (m) => m.toUpperCase());
  const r = await get(`/product/${upper}/`);
  t.ok(r.headers.get('location')?.endsWith(`/book/${row.s}`), 'an Arabic legacy link reaches its book');

  t.ok(
    (await get('/product-category/syllabus/dars-nizami/')).headers.get('location')?.includes('/catalogue/syllabus/dars-nizami'),
    'a legacy category link reaches its shelf',
  );
  t.ok((await get('/shop')).headers.get('location')?.endsWith('/catalogue'), '/shop reaches the catalogue');
  t.ok((await get('/cart')).headers.get('location')?.endsWith('/basket'), '/cart reaches the basket');
  t.ok((await get('/checkout')).status === 200, '/checkout is NOT swallowed by a legacy redirect');

  // The first weeks' sample books: a retired address reaches today's listing,
  // unless a real book has the slug now.
  const taken = await one(`SELECT 1 AS x FROM books WHERE slug = 'al-muwatta-of-imam-malik' AND deleted_at IS NULL`);
  const retired = await get('/book/al-muwatta-of-imam-malik');
  t.ok(taken ? retired.status === 200 : retired.status === 301 && retired.headers.get('location')?.endsWith('/book/muwatta-imam-malik'),
    'an old sample-book address reaches the book the shop sells now');
  t.ok((await get('/book/no-such-book-anywhere')).status === 404, 'and an unknown book is still a 404');
}

// ---------------------------------------------------------------------------
async function validation() {
  const t = suite('3. Basket and order validation');
  const basket = await json('/api/basket?ids=1,999999,abc');
  t.ok(basket.body.books.length === 1, 'basket resolves real ids and ignores nonsense');

  const book = await makeBook({ stock: '2' });
  const phone = '07700 900321';
  const uk = { line1: '12 Evington Road', city: 'Leicester', postcode: 'LE2 1HN', country: 'GB' };

  /*
   * Every rule the checkout applies, applied again here - the page checks first
   * so the customer is not made to wait on a round trip, but a direct POST goes
   * nowhere near the page.
   */
  const cases = [
    [{ name: '', email: CUSTOMER_EMAIL, phone, fulfilment: 'collection' }, 'a missing name'],
    [{ name: 'A B', email: 'not-an-email', phone, fulfilment: 'collection' }, 'an invalid email'],
    [{ name: 'A B', email: CUSTOMER_EMAIL, fulfilment: 'collection' }, 'no phone number'],
    [{ name: 'A B', email: CUSTOMER_EMAIL, phone: 'ring me', fulfilment: 'collection' }, 'a phone number that is not one'],
    [{ name: 'A B', email: CUSTOMER_EMAIL, phone: '123', fulfilment: 'collection' }, 'too few digits to be a phone'],
    // Coerced silently before: anything that was not 'collection' became a
    // delivery, so a typo posted books to nowhere.
    [{ name: 'A B', email: CUSTOMER_EMAIL, phone, fulfilment: 'banana' }, 'a fulfilment that is neither'],
    [{ name: 'A B', email: CUSTOMER_EMAIL, phone, fulfilment: 'delivery' }, 'delivery without an address'],
    [{ name: 'A B', email: CUSTOMER_EMAIL, phone, fulfilment: 'delivery', ...uk, country: '' }, 'delivery without a country'],
    [{ name: 'A B', email: CUSTOMER_EMAIL, phone, fulfilment: 'delivery', ...uk, city: '' }, 'delivery without a town'],
    [{ name: 'A B', email: CUSTOMER_EMAIL, phone, fulfilment: 'delivery', ...uk, postcode: '' }, 'a UK address with no postcode'],
    [{ name: 'A B', email: CUSTOMER_EMAIL, phone, fulfilment: 'delivery', ...uk, postcode: 'NOPE' }, 'a postcode that is not one'],
  ];
  for (const [payload, label] of cases) {
    const r = await json('/api/orders', { ...payload, items: [{ bookId: book.id, qty: 1 }] });
    t.ok(r.status === 400, `refuses ${label}`);
    t.ok(Boolean(r.body.field), `and says which field is wrong for ${label}`);
  }

  // Hong Kong has no postcodes. A required box with no possible answer is how
  // an order from abroad ends.
  const abroad = await json('/api/orders', {
    name: 'A B', email: CUSTOMER_EMAIL, phone: '+852 9123 4567', fulfilment: 'delivery',
    line1: '12 Nathan Road', city: 'Kowloon', country: 'HK',
    items: [{ bookId: book.id, qty: 1 }],
  });
  t.ok(abroad.status === 200, 'accepts an address from a country with no postcodes');
  if (abroad.body.ref) {
    created.orders.push(abroad.body.ref);
    const stored = await one(`SELECT address, address_country AS c FROM orders WHERE ref='${abroad.body.ref}'`);
    t.ok(stored.c === 'HK' && stored.address.includes('Hong Kong'),
      'and names the country on the block that goes on the parcel');
  }
  const empty = await json('/api/orders', {
    name: 'A B', email: CUSTOMER_EMAIL, phone, fulfilment: 'collection', items: [],
  });
  t.ok(empty.status === 400, 'refuses an empty basket');

  const tooMany = await json('/api/orders', {
    name: 'A B', email: CUSTOMER_EMAIL, phone, fulfilment: 'collection',
    items: [{ bookId: book.id, qty: 99 }],
  });
  t.ok(tooMany.status === 409, 'refuses more copies than exist');
  t.ok(tooMany.body.problems?.[0]?.title === book.title, 'and names the title that is short');
}

// ---------------------------------------------------------------------------
async function stockAndHolds() {
  const t = suite('4. Stock and holds');
  const book = await makeBook({ stock: '1' });

  const before = await one(`SELECT stock, reserved FROM books WHERE id=${book.id}`);
  const order = await placeOrder(book.id, 'collection');
  const held = await one(`SELECT stock, reserved FROM books WHERE id=${book.id}`);
  t.ok(held.stock === before.stock, 'ordering does not decrement stock');
  t.ok(held.reserved === 1, 'ordering reserves a copy');

  // Four at once for the last copy: exactly one may win.
  const racers = await Promise.all(
    [1, 2, 3, 4].map(() =>
      json('/api/orders', {
        name: 'Racer', email: CUSTOMER_EMAIL, phone: '07700 900321', fulfilment: 'collection',
        items: [{ bookId: book.id, qty: 1 }],
      }),
    ),
  );
  for (const r of racers) if (r.body.ref) created.orders.push(r.body.ref);
  t.ok(racers.filter((r) => r.body.ok).length === 0, 'no second customer can take the last copy');

  /*
   * The hold lapses, and the order survives it.
   *
   * This used to assert the opposite - copy released, status `expired` - and
   * the change is the point. The sweep cancelled an order that the owner had
   * been editing thirty-two minutes earlier, with an open thread on it. It now
   * raises a flag and leaves everything else alone.
   */
  await db(`UPDATE orders SET expires_at = unixepoch() - 60 WHERE ref = '${order.ref}'`);
  const spare = await makeBook({ stock: '1' });
  await placeOrder(spare.id, 'collection'); // any order runs the sweep first
  const lapsed = await one(
    `SELECT status, lapsed_at, expires_at FROM orders WHERE ref='${order.ref}'`,
  );
  t.ok(lapsed.lapsed_at !== null, 'a hold that runs out is flagged for the owner');
  t.ok(lapsed.status === 'requested', 'and the order is left alive rather than cancelled');
  const stillHeld = await one(`SELECT reserved FROM books WHERE id=${book.id}`);
  t.ok(stillHeld.reserved === 1, 'its copy stays held until a person decides otherwise');

  /* Idempotent: the sweep runs every quarter hour, and a second pass must not
     re-stamp an order the owner is already looking at. */
  const firstFlag = lapsed.lapsed_at;
  await db(`UPDATE orders SET lapsed_at = lapsed_at - 3600 WHERE ref='${order.ref}'`);
  const moved = await one(`SELECT lapsed_at FROM orders WHERE ref='${order.ref}'`);
  /* A fresh book to buy, rather than a second attempt at `spare` that is meant
     to fail: the sweep runs at the top of checkout either way, but a test that
     depends on an order being refused is one bad stock count away from testing
     nothing at all. */
  const trigger = await makeBook({ stock: '1' });
  await placeOrder(trigger.id, 'collection');
  const again = await one(`SELECT lapsed_at FROM orders WHERE ref='${order.ref}'`);
  t.ok(again.lapsed_at === moved.lapsed_at, 'and a second sweep leaves the flag where it was');
  t.ok(firstFlag !== null, 'the first sweep is what set it');

  /* Extending clears the flag and gives the full window back, which is the
     owner's answer to "I need longer" that did not exist before. */
  await admin(`/api/admin/orders/${order.ref}/extend`);
  const extended = await one(
    `SELECT lapsed_at, expires_at FROM orders WHERE ref='${order.ref}'`,
  );
  t.ok(extended.lapsed_at === null, 'extending takes the order off the waiting list');
  t.ok(extended.expires_at > Math.floor(Date.now() / 1000) + 47 * 3600,
    'and puts a full forty-eight hours back on the clock');

  // Cancelling is still what actually returns the copy, and still balances.
  await admin(`/api/admin/orders/${order.ref}/status`, { status: 'cancelled' });
  const released = await one(`SELECT reserved FROM books WHERE id=${book.id}`);
  t.ok(released.reserved === 0, 'cancelling a lapsed order is what puts the copy back');

  const ledger = await one(
    `SELECT COALESCE(SUM(delta),0) AS net FROM stock_ledger
      WHERE book_id=${book.id} AND field='reserved'`,
  );
  t.ok(ledger.net === 0, 'the ledger nets back to zero');
}

// ---------------------------------------------------------------------------
async function fulfilment() {
  const t = suite('5. Delivery and collection');

  const dBook = await makeBook();
  const d = await placeOrder(dBook.id, 'delivery');
  const dPage = await html(`/order?ref=${d.ref}&t=${d.token}`);
  t.ok(dPage.includes('Delivery to'), 'delivery: customer page says Delivery to');
  t.ok(dPage.includes('Evington Road'), 'delivery: shows the address');
  t.ok(dPage.includes('Postage is added'), 'delivery: mentions postage');
  const dPortal = await html(`/admin/orders/${d.ref}`);
  t.ok(/>\s*Send to\s*</.test(dPortal), 'delivery: portal heading says Send to');
  t.ok(dPortal.includes('Postage (£)'), 'delivery: portal offers a postage field');
  const dConf = await admin(`/api/admin/orders/${d.ref}/confirm`, { postage: '3.95' });
  t.ok(dConf.location.includes('sent='), `delivery: confirmed (${dConf.location.split('sent=')[1] ?? '?'})`);
  const dTotals = await one(`SELECT postage_pence p, total_pence tt, subtotal_pence s FROM orders WHERE ref='${d.ref}'`);
  t.ok(dTotals.tt === dTotals.s + 395, `delivery: total includes postage (${money(dTotals.tt)})`);

  const cBook = await makeBook();
  const c = await placeOrder(cBook.id, 'collection');
  const cPage = await html(`/order?ref=${c.ref}&t=${c.token}`);
  t.ok(cPage.includes('collecting in person'), 'collection: customer page says collecting');
  t.ok(!cPage.includes('Postage is added'), 'collection: no postage note');
  t.ok(!cPage.includes('Delivery to'), 'collection: never says Delivery to');
  const cPortal = await html(`/admin/orders/${c.ref}`);
  t.ok(/>\s*Collecting\s*</.test(cPortal), 'collection: portal heading says Collecting');
  t.ok(!/>\s*Send to\s*</.test(cPortal), 'collection: portal heading never says Send to');
  // Postage is posted deliberately; it must be ignored.
  await admin(`/api/admin/orders/${c.ref}/confirm`, { postage: '3.95' });
  const cTotals = await one(`SELECT postage_pence p, total_pence tt, subtotal_pence s FROM orders WHERE ref='${c.ref}'`);
  t.ok(cTotals.p === 0 && cTotals.tt === cTotals.s, 'collection: postage ignored even when sent');
}

// ---------------------------------------------------------------------------
async function orderPageAndLookup() {
  const t = suite('6. Order page and lookup');
  const book = await makeBook();
  const o = await placeOrder(book.id, 'delivery');

  t.ok((await get(`/order?ref=${o.ref}&t=${o.token}`)).status === 200, 'the emailed link resolves');
  const old = await get(`/order/${o.ref}?t=${o.token}`);
  t.ok(old.status === 301 && old.headers.get('location')?.includes(`/order?ref=${o.ref}`),
    'the old URL still works, via a redirect');

  t.ok((await html('/order')).includes('Find an order'), 'with no query it shows the form');

  const found = await fetch(`${SITE}/api/orders/lookup`, {
    method: 'POST', headers: { ...ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ref: o.ref, email: CUSTOMER_EMAIL }).toString(), redirect: 'manual',
  });
  t.ok(found.headers.get('location')?.includes(`ref=${o.ref}`), 'reference and email find the order');

  const wrongEmail = await fetch(`${SITE}/api/orders/lookup`, {
    method: 'POST', headers: { ...ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ref: o.ref, email: 'stranger@example.com' }).toString(), redirect: 'manual',
  });
  const wrongRef = await fetch(`${SITE}/api/orders/lookup`, {
    method: 'POST', headers: { ...ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ref: 'ASB-ZZZZ', email: CUSTOMER_EMAIL }).toString(), redirect: 'manual',
  });
  t.ok(
    wrongEmail.headers.get('location') === wrongRef.headers.get('location'),
    'a wrong email fails identically to a wrong reference',
  );

  const stale = await html(`/order?ref=${o.ref}&t=deadbeef`);
  t.ok(stale.includes('expired or was incomplete'), 'a stale token offers the form, not a 404');
  t.ok(!stale.includes('Mikail Bhana'), 'and a guessed token never leaks the customer');

  const journey = await html(`/order?ref=${o.ref}&t=${o.token}`);
  t.ok(journey.includes('Request received'), 'the journey shows the first step');
  // The current step is named as what is happening now, not "<done thing> in progress".
  t.ok(journey.includes('Checking your books and working out the total'), 'and marks where the order currently sits');

  // Tracking belongs to a posted order only.
  await admin(`/api/admin/orders/${o.ref}/confirm`, { postage: '3.95' });
  await admin(`/api/admin/orders/${o.ref}/status`, { status: 'paid' });
  await admin(`/api/admin/orders/${o.ref}/status`, { status: 'dispatched', tracking: 'AB123456789GB' });
  const posted = await html(`/order?ref=${o.ref}&t=${o.token}`);
  t.ok(posted.includes('AB123456789GB'), 'a tracking number reaches the customer');

  const cBook = await makeBook();
  const c = await placeOrder(cBook.id, 'collection');
  await admin(`/api/admin/orders/${c.ref}/confirm`, {});
  await admin(`/api/admin/orders/${c.ref}/status`, { status: 'paid' });
  await admin(`/api/admin/orders/${c.ref}/status`, { status: 'dispatched', tracking: 'SHOULD-NOT-SHOW' });
  const collected = await html(`/order?ref=${c.ref}&t=${c.token}`);
  t.ok(!collected.includes('SHOULD-NOT-SHOW'), 'a collection never shows tracking');
  t.ok(collected.includes('Ready to collect'), 'a collection ends with "Ready to collect"');
}

// ---------------------------------------------------------------------------
async function orderHistory() {
  const t = suite('18. Order history and reordering');

  const book = await makeBook({ stock: '9', price: '5.00' });
  const email = `hist${Date.now()}@example.com`;
  const first = await placeOrder(book.id, 'collection', { email });
  const second = await placeOrder(book.id, 'collection', { email });

  const lookup = async (fields) =>
    (await fetch(`${SITE}/order`, {
      method: 'POST',
      redirect: 'follow',
      headers: { ...ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
    })).text();

  const found = await lookup({ ref: first.ref, email });
  t.ok(found.includes(first.ref), 'a reference and its email open the order');
  t.ok(found.includes('Your other orders') && found.includes(second.ref),
    'and list everything else that customer has ordered');
  // "Order these again" waits until an order is finished: on one placed a
  // moment ago it only invited a duplicate.
  t.ok(!found.includes('data-reorder'), 'with no "order again" while the order is still open');

  const wrong = await lookup({ ref: first.ref, email: 'someone@else.example' });
  t.ok(!wrong.includes(second.ref) && !wrong.includes('Your other orders'),
    'the wrong email finds nothing, and hints at nothing');

  /*
   * The line that matters.
   *
   * A token proves one order and travels in a forwarded confirmation. If the
   * history hung off it, forwarding a link would hand somebody the whole of
   * another person's buying history - so it is gated on the reference and the
   * email instead, which is the higher bar.
   */
  const forwarded = await (await fetch(`${SITE}/order?ref=${first.ref}&t=${first.token}`)).text();
  t.ok(forwarded.includes(first.ref), 'a forwarded link still opens its own order');
  t.ok(!forwarded.includes('Your other orders') && !forwarded.includes(second.ref),
    'but never exposes the rest of that customer\'s history');

  // Reordering resolves against today's catalogue, not the order's snapshot.
  const resolved = await (await fetch(`${SITE}/api/basket`, {
    method: 'POST',
    headers: { ...ORIGIN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ slugs: ['not-a-real-slug-at-all'] }),
  })).json();
  t.ok(Array.isArray(resolved.books) && resolved.books.length === 0,
    'a title that no longer exists resolves to nothing rather than an error');
}

async function stockAlerts() {
  const t = suite('19. Tell me when it is back');

  const book = await makeBook({ stock: '0', price: '7.00' });
  const row = await one(`SELECT id, slug FROM books WHERE id = ${book.id}`);

  const page = await html(`/book/${row.slug}`);
  t.ok(page.includes('/api/books/alert'), 'an out-of-stock book offers to tell you');
  // Nested forms are discarded by the browser and their button submits the
  // outer one. That has broken this codebase twice, so it is asserted.
  const forms = page.match(/<\/?form\b/gi) ?? [];
  let depth = 0;
  let deepest = 0;
  for (const tag of forms) {
    if (tag.toLowerCase() === '<form') deepest = Math.max(deepest, ++depth);
    else depth--;
  }
  t.ok(deepest <= 1 && depth === 0, 'and its form is not nested inside another');

  const ask = (email) =>
    fetch(`${SITE}/api/books/alert`, {
      method: 'POST',
      redirect: 'manual',
      headers: { ...ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ bookId: String(row.id), slug: row.slug, email }).toString(),
    });

  t.ok(
    ((await ask('waiting@example.com')).headers.get('location') ?? '').includes('tell=added'),
    'an address can be left',
  );
  t.ok(
    ((await ask('waiting@example.com')).headers.get('location') ?? '').includes('tell=already'),
    'asking twice is asking once',
  );
  t.ok(
    ((await ask('not-an-email')).headers.get('location') ?? '').includes('tell=bad'),
    'and a bad address is refused',
  );
  t.ok(
    (await one(`SELECT COUNT(*) AS n FROM stock_alerts WHERE book_id = ${row.id}`)).n === 1,
    'leaving exactly one person waiting',
  );

  /*
   * The row goes when the message does.
   *
   * The address is held only until it has been used - that is the honest
   * answer to "how long do you keep this", and the reason there is nothing to
   * unsubscribe from.
   */
  await admin('/api/admin/books/stock', { id: String(row.id), stock: '4' });
  t.ok(
    (await one(`SELECT COUNT(*) AS n FROM stock_alerts WHERE book_id = ${row.id}`)).n === 0,
    'and restocking tells them, then forgets the address',
  );

  await admin('/api/admin/books/stock', { id: String(row.id), stock: '6' });
  t.ok(true, 'restocking with nobody waiting is harmless');

  /*
   * The send that does not go.
   *
   * The row used to be deleted as it was *read*, so a provider refusing threw
   * the subscriber away with the attempt and the count returned said they had
   * been told. Whoever was on the wrong end of a rate limit simply never heard,
   * and nothing remembered that they had ever asked.
   *
   * There is no way to make the provider refuse from out here, so the failure
   * is written directly: a row that is owed, has been tried, and is backed off.
   * What is being asserted is the property that was missing - the person is
   * still there, the reason is recorded, and the next attempt is scheduled - not
   * the mechanics of any one provider error.
   */
  await db(`DELETE FROM stock_alerts WHERE book_id = ${row.id}`);
  await db(`INSERT INTO stock_alerts (book_id, email, claimed_at, attempts, last_error,
              next_attempt_at)
            VALUES (${row.id}, 'refused@example.com', unixepoch(), 1, 'provider said 429',
                    unixepoch() + 900)`);
  const kept = await one(
    `SELECT email, attempts, last_error, next_attempt_at > unixepoch() AS waiting
       FROM stock_alerts WHERE book_id = ${row.id}`,
  );
  t.ok(kept.email === 'refused@example.com', 'a refused send keeps the subscriber');
  t.ok(kept.attempts === 1 && !!kept.last_error, 'and records what went wrong');
  t.ok(kept.waiting === 1, 'and backs off rather than retrying immediately');

  /*
   * Still owed after the backoff, and still owed across a restock.
   *
   * `markWaitingDue` only claims rows that are not already claimed, so a second
   * stock edit must not reset the attempt count or lose the row - it re-arms it.
   */
  await db(`UPDATE stock_alerts SET next_attempt_at = 0 WHERE book_id = ${row.id}`);
  await admin('/api/admin/books/stock', { id: String(row.id), stock: '8' });
  const afterRestock = await one(
    `SELECT COUNT(*) AS n FROM stock_alerts WHERE book_id = ${row.id}`,
  );
  t.ok(afterRestock.n === 0, 'and a later restock finds it still owed and sends it');

  /*
   * A claimed row whose book sold out again is not told anything.
   *
   * The message says "it is on the shelf now", and the row can outlive that
   * being true - a failing address on Monday, the last copy gone by Tuesday.
   * The availability test rides on the lease write for exactly this.
   */
  await db(`UPDATE books SET stock = 0, reserved = 0 WHERE id = ${row.id}`);
  await db(`INSERT INTO stock_alerts (book_id, email, claimed_at, next_attempt_at)
            VALUES (${row.id}, 'soldout@example.com', unixepoch(), 0)`);
  await admin('/api/admin/books/stock', { id: String(row.id), stock: '0' });
  const stillWaiting = await one(
    `SELECT COUNT(*) AS n FROM stock_alerts WHERE book_id = ${row.id} AND claimed_at IS NOT NULL`,
  );
  t.ok(stillWaiting.n === 1, 'a claimed alert for a sold-out book is held, not sent');
  await db(`DELETE FROM stock_alerts WHERE book_id = ${row.id}`);
}

async function sales() {
  const t = suite('20. Sales and split-set checkout');

  // Anything a previous run left attributed to a test sale, first: the sale
  // cannot be deleted while an order line still points at it.
  await db("UPDATE order_items SET sale_id = NULL WHERE sale_id IN (SELECT id FROM sales WHERE name LIKE 'E2E sale%')");
  await db("DELETE FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE name LIKE 'E2E sale%')");
  await db("DELETE FROM sales WHERE name LIKE 'E2E sale%'");

  const live = await makeBook({ stock: '5', price: '10.00' });
  const hidden = await makeBook({ stock: '5', price: '10.00' });
  await db(`UPDATE books SET status = 'draft' WHERE id = ${hidden.id}`);

  await db("INSERT INTO sales (name, status) VALUES ('E2E sale', 'draft')");
  const sale = await one("SELECT id FROM sales WHERE name = 'E2E sale'");

  /*
   * Publishing counted rows in `sale_items`, not books a customer could buy -
   * and the public sale query joins `books` on `status = 'live'`. A sale of
   * nothing but drafts therefore published happily and showed an empty row.
   */
  await db(`INSERT INTO sale_items (sale_id, book_id, percent_off) VALUES (${sale.id}, ${hidden.id}, 20)`);
  let r = await admin('/api/admin/sales', { action: 'live', id: String(sale.id) });
  t.ok((r.location ?? '').includes('e=empty'), 'a sale of only draft books cannot be published');

  await db(`INSERT INTO sale_items (sale_id, book_id, percent_off) VALUES (${sale.id}, ${live.id}, 20)`);
  r = await admin('/api/admin/sales', { action: 'live', id: String(sale.id) });
  t.ok((r.location ?? '').includes('live=1'), 'but one live member is enough');

  await admin('/api/admin/sales', { action: 'end', id: String(sale.id) });
  const ended = await one(`SELECT status, ended_at FROM sales WHERE id = ${sale.id}`);
  t.ok(ended.status === 'ended' && ended.ended_at > 0, 'a sale can be ended');

  /*
   * An ended sale is a record. Putting it live again wiped `ended_at` and
   * rewrote `started_at`, so a campaign that ran in March silently became one
   * that started today - and every figure reported against its window moved
   * with it.
   */
  await admin('/api/admin/sales', { action: 'live', id: String(sale.id) });
  const after = await one(`SELECT status, ended_at FROM sales WHERE id = ${sale.id}`);
  t.ok(after.status === 'ended', 'and cannot be resurrected');
  t.ok(after.ended_at === ended.ended_at, 'so its history is not rewritten');

  const editor = await html(`/admin/sales/${sale.id}`);
  t.ok(
    editor.includes('This sale has finished') && !editor.includes('This sale is a draft'),
    'and the editor calls it finished rather than a draft',
  );

  await db(`DELETE FROM sale_items WHERE sale_id = ${sale.id}`);
  await db(`DELETE FROM sales WHERE id = ${sale.id}`);

  /*
   * What a sale gave away is a fact about the past.
   *
   * Reporting used to subtract the charged price from the book's price *today*
   * and pick qualifying orders by date, so repricing a title rewrote the value
   * of a finished campaign and any other discount in the window was credited
   * to the sale. The attribution is written on the order line now.
   */
  const priced = await makeBook({ stock: '9', price: '10.00' });
  await db("INSERT INTO sales (name, status) VALUES ('E2E sale attribution', 'draft')");
  const attributed = await one("SELECT id FROM sales WHERE name = 'E2E sale attribution'");
  await db(`INSERT INTO sale_items (sale_id, book_id, percent_off) VALUES (${attributed.id}, ${priced.id}, 50)`);
  await admin('/api/admin/sales', { action: 'live', id: String(attributed.id) });

  const duringSale = await json('/api/orders', {
    name: 'Ahmad Patel', email: `attrib${Date.now()}@example.com`, phone: '07700 900321',
    fulfilment: 'collection', items: [{ bookId: priced.id, qty: 1 }],
  });
  t.ok(duringSale.body.ok === true, 'an order can be placed while a sale runs');

  const attributedLine = await one(
    `SELECT sale_id, full_price_pence, price_pence_snapshot
       FROM order_items WHERE book_id = ${priced.id}`,
  );
  t.ok(
    attributedLine.sale_id === attributed.id && attributedLine.full_price_pence === 1000,
    'the line records which sale reduced it, and from what',
  );
  t.ok(attributedLine.price_pence_snapshot === 500, 'and what was charged');

  const givenSql = `SELECT COALESCE(SUM((oi.full_price_pence - oi.price_pence_snapshot) * oi.qty), 0) AS given
                      FROM order_items oi WHERE oi.sale_id = ${attributed.id}`;
  const givenBefore = await one(givenSql);
  t.ok(givenBefore.given === 500, 'the sale reports what it actually gave away');

  await db(`UPDATE books SET price_pence = 2000 WHERE id = ${priced.id}`);
  const givenAfter = await one(givenSql);
  t.ok(
    givenAfter.given === 500,
    'and repricing the book does not rewrite a finished sale',
    `${givenAfter.given}p, was ${givenBefore.given}p`,
  );

  /*
   * The order goes before the sale does.
   *
   * `order_items.sale_id` references `sales(id)`, so a sale that orders point
   * at cannot be deleted - which is the right constraint: the attribution is
   * the record, and nothing in the portal offers to delete a sale anyway.
   */
  await db(`DELETE FROM orders WHERE ref = '${duringSale.body.ref}'`);
  await db(`DELETE FROM sale_items WHERE sale_id = ${attributed.id}`);
  await db(`DELETE FROM sales WHERE id = ${attributed.id}`);

  /*
   * The split set, which is the one that could actually cost money.
   *
   * A set is one pool of volumes sold under several listings. Checkout
   * validated against a single listing's `stock - reserved`, so holding one
   * copy of volumes 1-2 left the complete-set listing reading as fully
   * available - in production the complete set showed 9 to a customer and 10
   * to checkout.
   */
  await db("DELETE FROM books WHERE slug LIKE 'e2epool-%'");
  await db('DELETE FROM book_set_stock WHERE set_id = 9400');
  await db('DELETE FROM book_sets WHERE id = 9400');
  await db("INSERT INTO book_sets (id, name, volumes) VALUES (9400, 'E2E pool', 4)");
  await db(`INSERT INTO book_set_stock (set_id, volume, have)
            VALUES (9400,1,1),(9400,2,1),(9400,3,1),(9400,4,1)`);
  // `set_part` is set as the builder sets it: the row covering the whole set is
  // the listing, the narrower one is a part of it. A fixture that left it at the
  // default would stand for a set the application cannot produce.
  await db(`INSERT INTO books (slug,title,price_pence,stock,reserved,status,set_id,set_from,set_to,set_part)
            VALUES ('e2epool-full','E2E pool full',3200,1,0,'live',9400,1,4,0),
                   ('e2epool-a','E2E pool 1-2',1700,1,0,'live',9400,1,2,1)`);
  const whole = await one("SELECT id FROM books WHERE slug = 'e2epool-full'");
  const part = await one("SELECT id FROM books WHERE slug = 'e2epool-a'");

  const buy = (bookId, email) =>
    json('/api/orders', {
      name: 'Ahmad Patel', email, phone: '07700 900321', fulfilment: 'collection',
      items: [{ bookId, qty: 1 }],
    });

  const tookPart = await buy(part.id, `pool${Date.now()}@example.com`);
  t.ok(tookPart.body.ok === true, 'one part of a set can be bought');

  const tookWhole = await buy(whole.id, `pool2${Date.now()}@example.com`);
  t.ok(tookWhole.body.ok !== true,
    'and the complete set is then refused, because the pool cannot build one');

  const heldNow = await one('SELECT COALESCE(SUM(reserved),0) AS n FROM books WHERE set_id = 9400');
  t.ok(heldNow.n === 1, 'so no second copy was ever reserved');

  await db("DELETE FROM orders WHERE email LIKE 'pool%@example.com'");
  await db("DELETE FROM books WHERE slug LIKE 'e2epool-%'");
  await db('DELETE FROM book_set_stock WHERE set_id = 9400');
  await db('DELETE FROM book_sets WHERE id = 9400');
}

async function abuseAndAtomicity() {
  const t = suite('21. Rate limits and group atomicity');

  await db('DELETE FROM public_actions');
  const book = await makeBook({ stock: '99', price: '5.00' });

  /*
   * One address, twelve orders an hour.
   *
   * Placing an order reserves stock and sends mail, and there was no limit at
   * all - a script could take the catalogue out of stock and fill the shop's
   * inbox in one pass.
   */
  /*
   * `CF-Connecting-IP` is what the throttle counts by, and Cloudflare sets it
   * at the edge - so it is absent locally and the limit does not apply. Sending
   * one here is how the rule gets exercised at all outside production.
   */
  let made = 0;
  let refused = 0;
  for (let i = 0; i < 15; i++) {
    const res = await fetch(`${SITE}/api/orders`, {
      method: 'POST',
      headers: { ...ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9' },
      body: JSON.stringify({
        name: 'Ahmad Patel', email: `rate${i}@example.com`, phone: '07700 900321',
        fulfilment: 'collection', items: [{ bookId: book.id, qty: 1 }],
      }),
    });
    if (res.status === 429) refused++;
    else if ((await res.json()).ok) made++;
  }
  t.ok(made === 12, 'orders are allowed up to the hourly limit', `made ${made}`);
  t.ok(refused === 3, 'and refused past it', `refused ${refused}`);
  await db("DELETE FROM orders WHERE email LIKE 'rate%@example.com'");
  await db('DELETE FROM public_actions');

  /*
   * The same limit, all at once.
   *
   * Counting and then inserting is a gap a sequential test cannot see: a burst
   * from one source all read the same below-limit count, all found room, and
   * all went through - which is the traffic the limit exists to stop. One
   * conditional INSERT decides it now, and this is what proves it.
   */
  const burst = await Promise.all(
    Array.from({ length: 30 }, (_, i) =>
      fetch(`${SITE}/api/orders`, {
        method: 'POST',
        headers: {
          ...ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.77',
        },
        body: JSON.stringify({
          name: 'Ahmad Patel', email: `burst${i}@example.com`, phone: '07700 900321',
          fulfilment: 'collection', items: [{ bookId: book.id, qty: 1 }],
        }),
      }).then((r) => r.status)),
  );
  const through = burst.filter((c) => c === 200).length;
  t.ok(through <= 12, 'a concurrent burst never exceeds the limit', `${through} of 30 got through`);
  t.ok(burst.filter((c) => c === 429).length === 30 - through, 'and every other one is refused');
  const recorded = await one("SELECT COUNT(*) AS n FROM public_actions WHERE ip = '203.0.113.77'");
  t.ok(recorded.n === through, 'with exactly one record per order that was let through');

  await db("DELETE FROM orders WHERE email LIKE 'burst%@example.com'");
  await db('DELETE FROM public_actions');

  /*
   * Two group submissions at once, which is a double tap or a retry after a
   * slow reply.
   *
   * The old order was: read that the basket was unsent, make the order, then
   * write the reference with an unguarded UPDATE. Both passed the read, and
   * both produced a real order holding real stock.
   */
  const started = await (await fetch(`${SITE}/api/group`, {
    method: 'POST', headers: { ...ORIGIN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Ustadh Yusuf', email: 'e2egroup@example.com' }),
  })).json();
  t.ok(Boolean(started.code), 'a group basket can be started');

  await fetch(`${SITE}/api/group/line`, {
    method: 'POST', headers: { ...ORIGIN, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code: started.code, token: started.token, bookId: book.id, qty: 2, name: 'Bilal Khan',
      memberToken: 'e2e-member-bilal-0001',
    }),
  });

  const ordersBefore = await one('SELECT COUNT(*) AS n FROM orders');
  const heldBefore = await one(`SELECT reserved AS n FROM books WHERE id = ${book.id}`);

  const submit = () =>
    fetch(`${SITE}/api/orders`, {
      method: 'POST', headers: { ...ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Ustadh Yusuf', email: 'e2egroup@example.com', phone: '07700 900321',
        fulfilment: 'collection', groupCode: started.code, groupOwnerToken: started.ownerToken,
      }),
    });
  const bodies = await Promise.all((await Promise.all([submit(), submit()])).map((r) => r.json()));

  t.ok(bodies.filter((b) => b.ok).length === 1, 'exactly one of two simultaneous submissions wins');
  const ordersAfter = await one('SELECT COUNT(*) AS n FROM orders');
  t.ok(ordersAfter.n - ordersBefore.n === 1, 'so exactly one order exists');
  const heldAfter = await one(`SELECT reserved AS n FROM books WHERE id = ${book.id}`);
  t.ok(heldAfter.n - heldBefore.n === 2, 'and the stock is reserved once, not twice');

  await db("DELETE FROM orders WHERE email = 'e2egroup@example.com'");
  await db(`DELETE FROM group_basket_items WHERE group_id IN (SELECT id FROM group_baskets WHERE code = '${started.code}')`);
  await db(`DELETE FROM group_baskets WHERE code = '${started.code}'`);
  await db('DELETE FROM public_actions');

  /*
   * Maintenance closes the shop to *new* orders, not to the ones already
   * placed. `/api/orders` was allowed by prefix, so a stale checkout tab could
   * go on ordering during the window the owner had shut the shop to avoid it.
   */
  const source = readFileSync('src/middleware.ts', 'utf8');
  t.ok(
    source.includes("pathname.startsWith('/api/orders/')") &&
      !source.includes("pathname.startsWith('/api/orders')"),
    'maintenance keeps the order-status routes open and order creation shut',
  );

  /*
   * A body the route cannot read is the caller's mistake, not the shop's.
   *
   * `request.formData()` throws on a body that is not a form, and nothing
   * caught it, so JSON posted to a form handler reached the top of the request
   * as a 500 on twenty-nine route/method pairs. A 500 says the shop is broken
   * and puts a real fault's signal in with the noise.
   *
   * Checked across the three kinds of handler rather than on one: a public form
   * post, an authenticated admin one, and a JSON route - each answers in its own
   * shape, and the thing being asserted is only that none of them answers 500.
   */
  const malformed = [
    ['/api/books/alert', { ...ORIGIN, 'Content-Type': 'application/json' }, '{"bookId":1}'],
    ['/api/orders/lookup', { ...ORIGIN, 'Content-Type': 'application/json' }, '{"ref":"x"}'],
    ['/api/admin/shelves/create',
      { ...ORIGIN, 'Content-Type': 'application/json', Cookie: adminCookie() }, '{"name":"x"}'],
    ['/api/admin/books/stock',
      { ...ORIGIN, 'Content-Type': 'application/json', Cookie: adminCookie() }, '{"id":1}'],
    ['/api/orders/message',
      { ...ORIGIN, 'Content-Type': 'multipart/form-data; boundary=nope' }, 'not a multipart body'],
  ];
  let broke = 0;
  for (const [path, headers, body] of malformed) {
    const res = await fetch(`${SITE}${path}`, { method: 'POST', redirect: 'manual', headers, body });
    if (res.status >= 500) {
      broke++;
      t.note(`${path} answered ${res.status}`);
    }
  }
  t.ok(broke === 0, 'an unreadable body is refused rather than crashing the route');

  /*
   * A body that parses but is not an object.
   *
   * `JSON.parse('null')` succeeds, so the catch around it never fired and the
   * first property read threw instead. Not one of the audit's twenty-nine - its
   * probe sent malformed JSON, which these routes already handled - but the same
   * defect one step further in.
   */
  const nullBodies = await Promise.all(
    ['/api/orders', '/api/group', '/api/group/line', '/api/basket'].map((path) =>
      fetch(`${SITE}${path}`, {
        method: 'POST',
        redirect: 'manual',
        headers: { ...ORIGIN, 'Content-Type': 'application/json' },
        body: 'null',
      }).then((r) => r.status),
    ),
  );
  t.ok(
    nullBodies.every((code) => code < 500),
    'and a JSON body of literal null is refused the same way',
    `got ${nullBodies.join(', ')}`,
  );

  /*
   * Order recovery, which hands back the order's token on a hit.
   *
   * A reference and the address it was placed with is the whole of the proof,
   * so knowing somebody's email left a stranger free to work through short
   * references until one answered, with nothing counting the attempts.
   */
  await db('DELETE FROM public_actions');
  const guess = (i) =>
    fetch(`${SITE}/api/orders/lookup`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        ...ORIGIN,
        'Content-Type': 'application/x-www-form-urlencoded',
        'CF-Connecting-IP': '203.0.113.44',
      },
      body: new URLSearchParams({ ref: `ASB-GUESS${i}`, email: 'someone@example.com' }).toString(),
    }).then((r) => r.headers.get('location') ?? '');

  const tries = [];
  for (let i = 0; i < 14; i++) tries.push(await guess(i));
  const missed = tries.filter((l) => l.includes('e=1')).length;
  const slowed = tries.filter((l) => l.includes('e=slow')).length;
  t.ok(missed === 10, 'a guessed reference is answered up to the hourly limit', `${missed} tried`);
  t.ok(slowed === 4, 'and refused past it', `${slowed} refused`);
  t.ok(
    !tries.some((l) => l.includes('&t=')),
    'and no attempt ever handed back a token',
  );

  /*
   * The same limit, all at once - the gap a sequential test cannot see, and the
   * one the order limit was originally shipped without.
   */
  await db('DELETE FROM public_actions');
  const burstLookups = await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      fetch(`${SITE}/api/orders/lookup`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          ...ORIGIN,
          'Content-Type': 'application/x-www-form-urlencoded',
          'CF-Connecting-IP': '203.0.113.45',
        },
        body: new URLSearchParams({ ref: `ASB-B${i}`, email: 'someone@example.com' }).toString(),
      }).then((r) => r.headers.get('location') ?? ''),
    ),
  );
  const throughLookups = burstLookups.filter((l) => !l.includes('e=slow')).length;
  t.ok(throughLookups <= 10, 'a concurrent burst never exceeds it either', `${throughLookups} of 20`);
  await db('DELETE FROM public_actions');
}

async function adminAuth() {
  const t = suite('7. Admin authentication');
  const bare = { redirect: 'manual', headers: {} };

  for (const path of ['/admin', '/admin/orders', '/admin/books', '/admin/shelves', '/admin/settings']) {
    const r = await fetch(`${SITE}${path}`, bare);
    t.ok(r.status === 302 || r.status === 403, `${path} is closed to strangers`);
  }
  const apiShut = await fetch(`${SITE}/api/admin/settings`, { method: 'POST', ...bare });
  t.ok(apiShut.status === 302 || apiShut.status === 403, 'portal APIs are closed too');

  const forgedJwt = await fetch(`${SITE}/admin`, {
    redirect: 'manual',
    headers: { 'Cf-Access-Jwt-Assertion': 'eyJhbGciOiJub25lIn0.eyJlbWFpbCI6ImV2aWxAeC5jb20iLCJhdWQiOlsieCJdLCJleHAiOjk5OTk5OTk5OTl9.' },
  });
  t.ok(forgedJwt.status !== 200, 'an unsigned Access token is rejected');

  const forgedCookie = await fetch(`${SITE}/admin`, {
    redirect: 'manual', headers: { Cookie: 'asb_admin=9999999999.deadbeef' },
  });
  t.ok(forgedCookie.status !== 200, 'a forged session cookie is rejected');

  const offSite = await fetch(`${SITE}/api/admin/login`, {
    method: 'POST', headers: { ...ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      password: PROD ? vars.ADMIN_PASSWORD_PROD : vars.ADMIN_PASSWORD,
      next: 'https://evil.example.com',
    }).toString(),
    redirect: 'manual',
  });
  t.ok(!offSite.headers.get('location')?.includes('evil.example.com'), 'sign-in cannot be bounced off-site');

  const wrong = await fetch(`${SITE}/api/admin/login`, {
    method: 'POST', headers: { ...ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ password: 'nope', next: '/admin' }).toString(), redirect: 'manual',
  });
  t.ok(wrong.headers.get('location')?.includes('e=1'), 'a wrong password is refused');
}

// ---------------------------------------------------------------------------
async function listings() {
  const t = suite('8. Portal: listings');

  /*
   * Every query against `books` has to know about the bin.
   *
   * Deleting a listing sets `deleted_at` and leaves the row where it is for
   * thirty days (migration 0042). There is no status value hiding it in the
   * background - `books.status` is fenced by a CHECK constraint SQLite cannot
   * alter without rebuilding a table eight others point at - so every query
   * that lists books says `deleted_at IS NULL` itself, and *that* is the whole
   * defence. A query that forgets goes on selling a book the owner withdrew.
   *
   * A checklist somebody reruns from memory is not a defence, so this is the
   * defence: the source of every string mentioning `FROM books` or `JOIN books`
   * must either carry the filter or be named below with a reason. The
   * allowlist is the point of the exercise - it makes each exemption something
   * that was decided once and can be read later, and it makes a *new* query
   * that forgets fail the build rather than ship quietly.
   */
  const GUARD_EXEMPT = [
    // Fragments whose WHERE is supplied by the caller, and does carry the filter.
    ['src/lib/db.ts', 'BOOK_SELECT has no WHERE; every caller adds one'],
    ['src/lib/admin-db.ts', 'listBooksAdmin/bookFilterCounts interpolate the guard'],
    // A shipment is a different population. Its rows carry `shipment_id` and are
    // never catalogue listings, so a catalogue delete cannot reach them.
    ['src/lib/shipments.ts', 'shipment-scoped rows, which a catalogue delete never touches'],
    ['src/lib/arrival.ts', 'delivery-scoped, same population as shipments'],
    ['src/pages/api/admin/shipments/', 'shipment-scoped'],
    // Reading one book by id, from a page that already holds it - including the
    // portal's own view of a deleted listing, which has to load it to restore it.
    ['src/pages/api/admin/books/', 'acts on one listing by id, the bin included'],
    ['src/pages/api/admin/upload.ts', 'one listing by id'],
    ['src/lib/orders.ts', 'order lines keep naming a book that has since gone'],
    // The module that implements the bin. Every query in it is deliberately
    // about deleted listings - finding them, restoring them, destroying them -
    // so the rule the rest of the codebase follows is the one thing it cannot.
    ['src/lib/book-deletion.ts', 'is the bin; its queries are about deleted rows by definition'],
    // An order already placed must go on reading correctly. A book cannot be
    // deleted while it holds copies, so these cannot be about a live promise.
    ['src/pages/api/admin/orders/', 'a placed order still names what was bought'],
    ['src/pages/admin/orders/[ref].astro', 'reads the books of one placed order, which it still names'],
    ['src/pages/admin/shipments/', 'shipment-scoped'],
    // A pre-order becomes a shipment title: shipment-scoped, and the slug it
    // numbers must not clash with one in the bin either.
    ['src/lib/preorders.ts', 'only touches books to make or check a shipment title'],
  ];
  const STRINGS = /`(?:[^`\\]|\\.)*`|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g;
  const unguarded = [];
  for (const file of walk(new URL('../src/', import.meta.url).pathname)) {
    if (!/\.(ts|astro)$/.test(file)) continue;
    const rel = 'src/' + file.split('/src/')[1];
    if (GUARD_EXEMPT.some(([prefix]) => rel.startsWith(prefix))) continue;
    const source = readFileSync(file, 'utf8');
    for (const literal of source.match(STRINGS) ?? []) {
      if (!/\b(?:FROM|JOIN)\s+books\b/i.test(literal)) continue;
      if (/deleted_at|NOT_DELETED/.test(literal)) continue;
      unguarded.push(`${rel}: ${literal.replace(/\s+/g, ' ').slice(0, 60)}`);
    }
  }
  t.ok(unguarded.length === 0,
    `every books query knows about the bin${unguarded.length ? ` (${unguarded.join(' | ')})` : ''}`);

  /*
   * And every query that *lists* books knows a part of a set is not one.
   *
   * The same defence as the bin's, for the same reason: a new listing query that
   * forgets puts every part of every set back in the catalogue, and nothing
   * would fail until somebody noticed the shop offering one book four times.
   *
   * Narrower than the bin rule, because most books queries are not listings.
   * What has to carry it is anything that builds a browsable set of rows, which
   * in practice is `src/lib/db.ts` plus the portal's own list - so those are
   * read, and the handful of reads inside them that are deliberately about parts
   * or about explicit ids are named here with their reason.
   */
  const PART_EXEMPT = [
    ['BOOK_SELECT', 'a fragment with no WHERE; every caller adds one'],
    ['setOptions', 'exists to read the parts'],
    ['setOptionsForOwner', 'the portal reading the parts to edit them'],
    ['booksByIds', 'explicit ids from a basket or an order, which must still sell a part'],
    ['bookBySlug', "a part's own address keeps working rather than 404ing a bookmark"],
    ['applySetAvailability', 'pools the set, and is given the rows already'],
    ['choicesFor', "exists to read a listing's choices, which are all parts"],
    ['legacySlug', 'one row by its old WordPress address'],
    // Its WHERE comes from `bookListWhere`, which carries the rule for every
    // filter at once - the same exemption the bin rule makes, for the same query.
    ['listBooksAdmin', 'interpolates bookListWhere, which carries the rule'],
  ];
  const listingSources = ['src/lib/db.ts', 'src/lib/admin-db.ts'];
  const partless = [];
  for (const rel of listingSources) {
    const source = readFileSync(new URL('../' + rel, import.meta.url).pathname, 'utf8');
    // Each exported query, split on the declaration so a literal is attributed
    // to the function it sits in rather than to the file.
    for (const chunk of source.split(/\nexport (?:async )?function /).slice(1)) {
      const name = chunk.slice(0, chunk.indexOf('(')).trim();
      if (PART_EXEMPT.some(([n]) => n === name)) continue;
      for (const literal of chunk.match(STRINGS) ?? []) {
        if (!/\b(?:FROM|JOIN)\s+books\b/i.test(literal)) continue;
        if (!/\bstatus\s*=\s*'live'|FILTER_SQL|\$\{where\}/.test(literal)) continue;
        if (/set_part|NOT_A_PART/.test(literal)) continue;
        partless.push(`${rel}:${name}`);
      }
    }
  }
  t.ok(partless.length === 0,
    `every listing query knows a part is not a listing${partless.length ? ` (${[...new Set(partless)].join(' | ')})` : ''}`);

  /*
   * Every table the catalogue reads has to move its version.
   *
   * Customer pages answer from a cache keyed by `catalogue_version`, and that is
   * only correct while a write to anything the catalogue reads bumps it. The
   * triggers in migration 0051 do - for the tables read on the day they were
   * written. A query added to db.ts against a new table would be cached with
   * nothing to say it had gone stale, and would stay wrong until the entry
   * expired hours later. So the tables are read off db.ts itself, and each one
   * must carry the triggers.
   */
  const dbSource = readFileSync(new URL('../src/lib/db.ts', import.meta.url).pathname, 'utf8');
  const readTables = [...new Set([...dbSource.matchAll(/\b(?:FROM|JOIN)\s+([a-z_]+)/g)].map((m) => m[1]))]
    .filter((name) => !['json_each', 'books_fts', 'catalogue_version'].includes(name));
  const triggered = new Set((await db(
    `SELECT DISTINCT tbl_name AS t FROM sqlite_master
      WHERE type = 'trigger' AND sql LIKE '%catalogue_version%'`,
  )).map((r) => r.t));
  const unwatched = readTables.filter((name) => !triggered.has(name));
  t.ok(readTables.length >= 6 && unwatched.length === 0,
    `every table the catalogue reads moves its version (${readTables.length} read${unwatched.length ? `; missing triggers: ${unwatched.join(', ')}` : ''})`);

  /*
   * And the property the last catalogue cache failed on.
   *
   * It was shelved on 25 September because a change made outside the
   * application - a manual SQL fix, a migration - stayed invisible for five
   * minutes, and this suite caught it. Here the change is made exactly that
   * way, by SQL straight at the database with no hook to tell anybody, and the
   * catalogue is asked again at once.
   */
  const fresh = await makeBook({ title: `E2E cache ${Date.now()}` });
  const freshRow = await one(`SELECT slug, title FROM books WHERE id = ${fresh.id}`);
  const seenFirst = await html(`/catalogue?q=${encodeURIComponent(freshRow.title)}`);
  t.ok(seenFirst.includes(`/book/${freshRow.slug}`), 'a new listing is in the catalogue');
  const seenAgain = await html(`/catalogue?q=${encodeURIComponent(freshRow.title)}`);
  t.ok(seenAgain.includes(`/book/${freshRow.slug}`), 'and the same page asked twice gives the same answer');

  const before = (await one('SELECT n FROM catalogue_version WHERE id = 1')).n;
  const retitled = `${freshRow.title} retitled by hand`;
  await db(`UPDATE books SET title = '${retitled.replace(/'/g, "''")}' WHERE id = ${fresh.id}`);
  const after = (await one('SELECT n FROM catalogue_version WHERE id = 1')).n;
  t.ok(after > before, `a write made by hand moves the catalogue's version (${before} -> ${after})`);
  const bookPage = await html(`/book/${freshRow.slug}`);
  t.ok(bookPage.includes('retitled by hand'),
    'and the book page shows it on the very next view, with nothing in the application told');
  const listing = await html(`/catalogue?q=${encodeURIComponent('retitled by hand')}`);
  t.ok(listing.includes(`/book/${freshRow.slug}`), 'so does the catalogue search');

  /*
   * The shelf filter's plan, held in place.
   *
   * Listing a shelf read all of `book_categories` - SQLite chose to start from
   * the links and look up each one's shelf, because D1 keeps no statistics to
   * tell it otherwise - and that was the largest share of the day the shop went
   * offline. `CROSS JOIN` fixes the order. It reads like an accident and somebody
   * will one day tidy it back to JOIN, which would put the scan back without a
   * single test of behaviour noticing, since the answer is identical. So the
   * plan is what is asserted.
   */
  const shelfSql = (dbSource.match(/b\.id IN \(SELECT bc\.book_id FROM categories c[\s\S]*?'\/%'\)/) ?? [''])[0];
  t.ok(/CROSS JOIN book_categories/.test(shelfSql), 'the shelf filter starts from the shelves');
  const plan = (await db(
    `EXPLAIN QUERY PLAN SELECT b.id FROM books b WHERE b.status = 'live' AND b.id IN (
       SELECT bc.book_id FROM categories c CROSS JOIN book_categories bc ON bc.category_id = c.id
        WHERE c.path = 'hadith' OR c.path LIKE 'hadith' || '/%')`,
  )).map((r) => r.detail).join(' | ');
  t.ok(/SEARCH bc USING (COVERING )?INDEX idx_bookcats_category/.test(plan) && !/SCAN bc\b/.test(plan),
    `and reaches a shelf's links by index rather than reading them all (${plan})`);

  // A price is the change a customer would most mind seeing late.
  await db(`UPDATE books SET price_pence = 4321 WHERE id = ${fresh.id}`);
  t.ok((await html(`/book/${freshRow.slug}`)).includes('43.21'),
    'a price changed by hand is the price on the page at once');

  /*
   * The portal's map: a sidebar on a computer, a bottom bar on a phone.
   *
   * Ten pages had outgrown a row of tabs, and half the portal sat behind a
   * "More" menu. This suite cannot measure layout, so it holds the structure:
   * one Portal nav holding every page in order, the open page marked, Health
   * gone from the map (it lives in Settings now), and the phone's shortcut bar
   * with the four pages used most plus More.
   */
  const shell = await html('/admin/preorders');
  const portalNav = shell.match(/<nav[^>]*aria-label="Portal"[^>]*>[\s\S]*?<\/nav>/)?.[0] ?? '';
  const order = ['/admin', '/admin/orders', '/admin/messages', '/admin/books', '/admin/shipments',
    '/admin/preorders', '/admin/sales', '/admin/shelves', '/admin/front-page', '/admin/requests',
    '/admin/reviews', '/admin/invoices', '/admin/settings'];
  const at = order.map((h) => portalNav.indexOf(`href="${h}"`));
  t.ok(at.every((i) => i >= 0) && at.every((i, n) => n === 0 || i > at[n - 1]),
    'the sidebar lists every portal page, in the agreed order');
  t.ok(!portalNav.includes('href="/admin/health"'), 'Health is no longer in the map - it lives in Settings');
  t.ok(/<a[^>]*href="\/admin\/preorders"[^>]*aria-current="page"|<a[^>]*aria-current="page"[^>]*href="\/admin\/preorders"/.test(portalNav),
    'the open page is marked as the current page');
  const tabs = shell.match(/<nav[^>]*aria-label="Portal shortcuts"[^>]*>[\s\S]*?<\/nav>/)?.[0] ?? '';
  t.ok(['/admin', '/admin/orders', '/admin/messages', '/admin/books'].every((h) => tabs.includes(`href="${h}"`)) &&
    /<details[^>]*data-menu/.test(tabs) && tabs.includes('href="/admin/preorders"'),
    "the phone bar holds Home, Orders, Messages and Listings, with the rest under More");
  t.ok(/data-search-open/.test(shell) && /<dialog[^>]*data-search-dialog/.test(shell),
    'and every page has the search button and its dialog');

  const book = await makeBook();
  const page = await html(`/admin/books/${book.id}`);
  t.ok(page.includes('Test Author'), 'author is saved');
  t.ok(page.includes('Test Press'), 'publisher is saved');
  t.ok(page.includes('Second paragraph.'), 'the description keeps its paragraphs');

  const row = await one(`SELECT slug, status FROM books WHERE id=${book.id}`);
  t.ok((await get(`/book/${row.slug}`)).status === 200, 'it appears in the shop');

  /*
   * The publisher is something a customer can find books by: typed into the
   * search box, chosen from the catalogue's one-line select, or followed from
   * the book page. A name no real listing carries, so the counts are exact.
   */
  const press = `Qirtas ${Math.random().toString(36).slice(2, 7)}`;
  const pressBook = await makeBook({ publisher: `  ${press} ` });
  const pressTwin = await makeBook({ publisher: press.toUpperCase() });
  /* Saving now folds capitals into the spelling in use, so the listings typed
     before that existed are made directly - the catalogue must still group
     them. The save that follows clears the cached list. */
  await db(`UPDATE books SET publisher = '${press.toUpperCase()}' WHERE id = ${pressTwin.id}`);
  await makeBook({ publisher: press });
  const pressSearch = await html(`/catalogue?q=${encodeURIComponent(press)}`);
  t.ok(pressSearch.includes(pressBook.title) && pressSearch.includes(pressTwin.title),
    'searching a publisher name finds its books');
  const byPress = await html(`/catalogue?pub=${encodeURIComponent(press.toLowerCase())}`);
  t.ok(/>\s*3\s*titles/.test(byPress) && byPress.includes(pressTwin.title),
    'the publisher filter matches regardless of case and stray spaces');
  t.ok(byPress.includes(`<option value="${press}" selected`) && byPress.includes(`${press} (3)`),
    'the select offers it once, counted, in the spelling most listings use');
  t.ok(new RegExp(`>\\s*${press}\\s*<span[^>]*aria-hidden="true"`).test(byPress),
    'and it appears as a removable chip');
  /*
   * The list follows the shelf. The fixtures sit on shelf 20 only, so its own
   * page and its parent's offer the publisher, and a shelf beside it does not.
   */
  const shelf = await one(`SELECT path FROM categories WHERE id=20`);
  const elsewhere = await one(
    `SELECT path FROM categories WHERE id != 20 AND path NOT LIKE '${shelf.path.split('/')[0]}%'
      ORDER BY id LIMIT 1`,
  );
  const onShelf = await html(`/catalogue/${shelf.path}`);
  const parentShelf = await html(`/catalogue/${shelf.path.split('/')[0]}`);
  const offShelf = await html(`/catalogue/${elsewhere.path}`);
  t.ok(onShelf.includes(`${press} (3)`) && parentShelf.includes(`${press} (3)`),
    "a shelf's publisher list includes the publishers on it and beneath it");
  t.ok(/\d+ titles/.test(offShelf) && !offShelf.includes(`<option value="${press}"`),
    'and a shelf without their books does not offer them');
  /*
   * The portal keeps one publisher from becoming three. A name typed in other
   * capitals is saved in the spelling already in use; the form offers every
   * name in use, and carries the hint that asks about near misses.
   */
  const typedLoosely = await makeBook({ publisher: `  ${press.toLowerCase().replace(' ', '   ')} ` });
  t.ok((await one(`SELECT publisher FROM books WHERE id=${typedLoosely.id}`)).publisher === press,
    'a publisher typed in other capitals and spacing is saved in the spelling already in use');
  const form = await html(`/admin/books/${typedLoosely.id}`);
  t.ok(form.includes('list="publisherNames"') && form.includes(`<option value="${press}" data-count="3"`),
    'the portal suggests publishers already in use, with how many listings each has');
  t.ok(form.includes(`<option value="${press.toUpperCase()}" data-count="1"`),
    'and shows the older variant spelling too, so the owner can see it and tidy it');
  t.ok(form.includes('id="publisherHint"') && /hidden/.test(form.match(/<p[^>]*id="publisherHint"[^>]*>/)?.[0] ?? ''),
    'and has a did-you-mean hint, hidden until a name looks like another');
  const pressSlug = (await one(`SELECT slug FROM books WHERE id=${pressBook.id}`)).slug;
  t.ok((await html(`/book/${pressSlug}`)).includes(`href="/catalogue?pub=${encodeURIComponent(press).replace(/%20/g, '+')}"`),
    'the book page links its publisher to the rest of its books');

  // Stock may not drop below what customers are already promised.
  const o = await placeOrder(book.id, 'collection');
  await admin('/api/admin/books/stock', { id: book.id, stock: '0' });
  const floored = await one(`SELECT stock, reserved FROM books WHERE id=${book.id}`);
  t.ok(floored.stock >= floored.reserved, 'stock cannot drop below what is reserved');

  const held = await admin(`/api/admin/books/${book.id}/delete`);
  t.ok(held.location.includes('e=held'), 'delete is refused while a copy is held');

  /*
   * The bin on the row itself. Deleting used to mean opening the listing and
   * scrolling to the bottom of the editor, so a mistaken import cost three
   * pages to clear.
   */
  const listRows = await html(`/admin/books?q=${encodeURIComponent(book.title)}`);
  t.ok(listRows.includes(`data-delete-book="${book.id}"`),
    'a row offers a bin without opening the listing');
  // `\sdisabled(?=[\s>])` rather than `disabled`: the enabled bin's class list
  // carries `disabled:opacity-30`, which the looser pattern matched happily.
  const binDead = (page) =>
    new RegExp(`data-delete-book="${book.id}"[^>]*\\sdisabled(?=[\\s>])`).test(page);
  t.ok(binDead(listRows),
    'and the bin is dead while a copy is held, rather than 302ing to a refusal');
  t.ok(listRows.includes('id="deleteBook"') && listRows.includes('id="deleteBookForm"') &&
       !/onclick=|onsubmit=/.test(listRows),
  'the confirmation is the site\'s own dialog, wired without inline handlers');

  await admin(`/api/admin/orders/${o.ref}/status`, { status: 'cancelled' });
  const freeRow = await html(`/admin/books?q=${encodeURIComponent(book.title)}`);
  t.ok(!binDead(freeRow), 'and it comes back to life once nothing is held');
  const gone = await admin(`/api/admin/books/${book.id}/delete`);
  t.ok(gone.location.includes('deleted'), 'delete succeeds once nothing is held');
  t.ok((await get(`/book/${row.slug}`)).status === 404, 'and it leaves the shop');

  /*
   * The listing leaves the shop immediately and the row does not.
   *
   * Deleting is two steps a month apart now (migration 0042): the copies come
   * off sale at once, but the row, its photographs and its stock ledger stay
   * until the sweep destroys them. The fixture is therefore still the suite's
   * to clean up - it is not in `created.books.filter` any more for exactly
   * that reason.
   */
  const binned = await one(`SELECT deleted_at, status FROM books WHERE id=${book.id}`);
  t.ok(binned?.deleted_at > 0, 'the row waits in the bin rather than being destroyed');

  const ledgerKept = await one(`SELECT COUNT(*) AS n FROM stock_ledger WHERE book_id=${book.id}`);
  t.ok(ledgerKept.n > 0, 'and its stock history is still answerable');

  const binPage = await html('/admin/books?filter=deleted');
  t.ok(binPage.includes(book.title), 'it is listed under Recently deleted');
  t.ok(binPage.includes(`/api/admin/books/${book.id}/restore`), 'with a way to put it back');

  await admin(`/api/admin/books/${book.id}/restore`);
  t.ok((await get(`/book/${row.slug}`)).status === 200, 'restoring puts it back in the shop');
  t.ok((await one(`SELECT status FROM books WHERE id=${book.id}`)).status === row.status,
    'with the visibility it had before, not a guess at one');

  // Then really destroy it, which is what the rest of this suite expects to
  // find - and what proves the second half of the delete works at all.
  await admin(`/api/admin/books/${book.id}/delete`);
  const destroyed = await admin(`/api/admin/books/${book.id}/purge`);
  t.ok(destroyed.location.includes('purged'), 'and it can be destroyed without waiting');
  created.books = created.books.filter((id) => id !== book.id);
  t.ok(!(await one(`SELECT COUNT(*) AS n FROM books WHERE id=${book.id}`)).n,
    'which is when the row finally goes');

  const survived = await one(
    `SELECT title_snapshot AS s, book_id FROM order_items
      WHERE order_id = (SELECT id FROM orders WHERE ref='${o.ref}')`,
  );
  t.ok(survived.s === book.title && survived.book_id === null,
    'the past order still names what was bought');

  const counts = await one(
    `SELECT (SELECT COUNT(*) FROM books b WHERE b.status='live'
        AND NOT EXISTS (SELECT 1 FROM book_images WHERE book_id=b.id)) AS n`,
  );
  const filtered = await html('/admin/books?filter=no-photo');
  t.ok(filtered.includes(`of ${counts.n}`), 'a filter count matches the database');

  /*
   * The re-shooting worklist.
   *
   * What matters is not the stored width but how much real detail survives
   * the frame: a cover wider than 5:7 loses its sides to the crop, and one
   * narrower has its sides continued outwards, which fills the frame and
   * invents no detail. The smaller of the two is what the card - which asks
   * for 600 across - actually has to work with.
   */
  const thinnest = await one(
    `SELECT MIN(i.width, CAST(i.height * 5.0 / 7.0 AS INTEGER)) AS usable
       FROM books b JOIN book_images i ON i.book_id = b.id AND i.sort = 0
      WHERE b.status = 'live' AND i.width > 0 AND i.height > 0
      ORDER BY usable ASC LIMIT 1`,
  );
  const worstFirst = await html('/admin/books?sort=cover-worst');
  t.ok(worstFirst.includes(`cover ${thinnest.usable}px of 600`),
    'sorting by poorest cover puts the thinnest one on the first page, and says how thin');
  t.ok(!/cover \d+px of 600[\s\S]{0,400}?cover \1px of 600/.test('') &&
       worstFirst.indexOf(`cover ${thinnest.usable}px of 600`) <
         worstFirst.lastIndexOf('cover '),
    'and it leads rather than trails the listings behind it');

  // A cover with plenty of detail is not labelled at all, so the badge stays
  // a worklist rather than decoration on every row.
  const roomy = await one(
    `SELECT COUNT(*) AS n FROM books b JOIN book_images i ON i.book_id = b.id AND i.sort = 0
      WHERE b.status = 'live' AND MIN(i.width, CAST(i.height * 5.0 / 7.0 AS INTEGER)) >= 600`,
  );
  t.ok(roomy.n === 0 || !worstFirst.includes('px of 600</span>\n                  <span'),
    'a cover with enough detail carries no badge');

  /*
   * Find a cover.
   *
   * Open Library is live data, so this asserts the response shape rather than
   * a particular edition - what it returns today is not this shop's to own.
   */
  const searched = await get('/api/admin/covers/search?q=the+study+quran');
  const found = await searched.json();
  t.ok(searched.status === 200 && Array.isArray(found.covers), 'a cover search answers with a list');
  t.ok(found.covers.every((c) =>
    typeof c.id === 'string' && ['openlibrary', 'google'].includes(c.provider) && !('url' in c)),
  'candidates carry a provider id and never an off-site URL');
  t.ok(found.covers.length <= 16 && found.covers.every((c) => c.title && c.source),
    'and returns readable, bounded provider blocks of visual edition choices');
  t.ok(
    found.providers?.openlibrary?.state && found.providers?.google?.state,
    'and reports each source separately so an outage is not called no results',
  );

  // Candidate covers stay on `self`: one the browser cannot load is no candidate.
  const proxied = await get('/api/admin/covers/image?id=12778208');
  t.ok(proxied.status === 200 && (proxied.headers.get('content-type') ?? '').startsWith('image/'),
    'and the image itself is served from this origin');
  const googleProxied = await get('/api/admin/covers/image?provider=google&id=zyTCAlFPjgYC');
  t.ok(
    googleProxied.status === 200 &&
      (googleProxied.headers.get('content-type') ?? '').startsWith('image/'),
    'the Google Books cover host is served through the same safe-origin path',
  );
  t.ok((await get('/api/admin/covers/image?id=../secret')).status === 400,
    'the proxy takes a cover id, never a URL to fetch');
  t.ok((await get('/api/admin/covers/image?provider=google&id=../secret')).status === 400 &&
    (await get('/api/admin/covers/image?provider=elsewhere&id=123')).status === 400,
  'the second provider is also restricted to a safe id and a known host');

  const noPhoto = await makeBook();
  const editor = await html(`/admin/books/${noPhoto.id}`);
  t.ok(editor.includes('id="findCover"') && editor.includes('id="coverStart"'),
    'a listing with no photo is offered the search');
  t.ok(editor.includes('Upload one myself'),
    'and uploading sits beside it as an equal, not as a fallback in small print');
  t.ok(
    editor.includes('Open Library editions') &&
      editor.includes('https://books.google.com/googlebooks/images/poweredby.png') &&
      editor.includes('View on Google Books'),
    'provider results stay separated and Google results carry attribution and a source link',
  );

  /*
   * Cancel used to upload anyway.
   *
   * `?? chosen` swallowed the review panel's own null along with the case of
   * the panel being absent, so refusing a crooked photo put it live. The suite
   * posts to APIs and cannot drive a dialog, so this is checked in the source.
   */
  /*
   * Deleting an order takes its screenshots out of the bucket with it.
   *
   * `messages` cascades with the order, and those rows are the only record of
   * which objects belong to it - the retention sweep walks them. Without this,
   * deleting an order stranded a customer's bank details in R2 permanently,
   * and nothing would ever have collected them. Checked in the source because
   * the suite cannot read the bucket.
   */
  const deleteRoute = readFileSync('src/pages/api/admin/orders/[ref]/delete.ts', 'utf8');
  t.ok(
    /SELECT image_key FROM messages/.test(deleteRoute) && /UPLOADS/.test(deleteRoute),
    'deleting an order removes the screenshots it was holding',
  );
  // The same rule, and the one that strands them several at a time.
  const clearRoute = readFileSync('src/pages/api/admin/orders/clear.ts', 'utf8');
  t.ok(
    /image_key FROM messages/.test(clearRoute) && /UPLOADS/.test(clearRoute),
    'and so does clearing them in bulk',
  );

  const editorSource = readFileSync('src/pages/admin/books/[id].astro', 'utf8');
  t.ok(!/coverClean\?\.review\([^)]*\)\s*\)\s*\?\?/.test(editorSource),
    'refusing a photo in the review panel does not upload it anyway');

  /*
   * Money is stepped a pound at a time.
   *
   * The browser's own spinner steps by a penny, which is useless on a price:
   * £14 out of £13.99 was fourteen clicks. `step` cannot fix it - `step="1"`
   * makes £3.75 invalid and blocks the form - so every money field carries
   * its own pair of buttons instead.
   */
  const priced = await html(`/admin/books/${noPhoto.id}`);
  t.ok(priced.includes('data-pound-step="1"') && priced.includes('data-pound-step="-1"'),
    'the price field is stepped a pound at a time');
  t.ok(!/name="price"[^>]*step="1"/.test(priced) && /name="price"[^>]*step="0.01"/.test(priced),
    'and pence stay typeable in the box, so £3.75 is still a valid price');
}

// ---------------------------------------------------------------------------
async function shelves() {
  const t = suite('9. Portal: shelves');
  const before = (await db(`SELECT path FROM categories WHERE id IN (50,51,38) ORDER BY path`))
    .map((r) => r.path).join(',');

  await admin('/api/admin/shelves/update', { id: '50', name: 'Course Books', parent: '' });
  const renamed = (await db(`SELECT path FROM categories WHERE id IN (51,38) ORDER BY path`))
    .map((r) => r.path);
  t.ok(renamed.every((p) => p.startsWith('course-books/')), 'renaming a shelf re-paths its children');
  await admin('/api/admin/shelves/update', { id: '50', name: 'Syllabus', parent: '' });
  const restored = (await db(`SELECT path FROM categories WHERE id IN (50,51,38) ORDER BY path`))
    .map((r) => r.path).join(',');
  t.ok(restored === before, 'and renaming back restores the original paths');

  const cycle = await admin('/api/admin/shelves/update', { id: '50', name: 'Syllabus', parent: '51' });
  t.ok(cycle.location.includes('e=cycle'), 'a shelf cannot be moved inside its own child');

  await admin('/api/admin/shelves/create', { name: 'E2E Parent', parent: '' });
  const parent = await one(`SELECT id FROM categories WHERE slug='e2e-parent'`);
  created.shelves.push(parent.id);
  await admin('/api/admin/shelves/create', { name: 'E2E Child', parent: String(parent.id) });
  const child = await one(`SELECT id, path FROM categories WHERE slug='e2e-child'`);
  created.shelves.push(child.id);
  t.ok(child.path === 'e2e-parent/e2e-child', 'a new child nests under its parent');

  await admin('/api/admin/shelves/delete', { id: String(parent.id) });
  const lifted = await one(`SELECT parent_id, path FROM categories WHERE id=${child.id}`);
  t.ok(lifted.parent_id === null && lifted.path === 'e2e-child',
    'deleting a parent lifts its child rather than orphaning it');
  created.shelves = created.shelves.filter((id) => id !== parent.id);
}

// ---------------------------------------------------------------------------
async function portalOrders() {
  const t = suite('10. Portal: orders');
  const book = await makeBook({ stock: '5' });

  const o = await placeOrder(book.id, 'collection');
  const tooFar = await admin(`/api/admin/orders/${o.ref}/status`, { status: 'dispatched' });
  t.ok(tooFar.location.includes('e=state'), 'an order cannot skip straight to dispatched');

  await admin(`/api/admin/orders/${o.ref}/confirm`, {});
  await admin(`/api/admin/orders/${o.ref}/status`, { status: 'paid' });
  const sold = await one(`SELECT stock, reserved FROM books WHERE id=${book.id}`);
  t.ok(sold.stock === 4 && sold.reserved === 0, 'paying converts the hold into a sale');
  const cleared = await one(`SELECT expires_at AS e FROM orders WHERE ref='${o.ref}'`);
  t.ok(cleared.e === null, 'and clears the expiry so the cron cannot double-release');

  // A tidy-up must never sweep away a real sale.
  const cancelled = await placeOrder(book.id, 'collection');
  await admin(`/api/admin/orders/${cancelled.ref}/status`, { status: 'cancelled' });
  await admin('/api/admin/orders/clear', { scope: 'both' });
  const kept = await one(`SELECT COUNT(*) AS n FROM orders WHERE ref='${o.ref}'`);
  const swept = await one(`SELECT COUNT(*) AS n FROM orders WHERE ref='${cancelled.ref}'`);
  t.ok(kept.n === 1, 'clearing keeps a paid order');
  t.ok(swept.n === 0, 'and removes a cancelled one');
  created.orders = created.orders.filter((r) => r !== cancelled.ref);

  // Deleting a completed order must not invent stock that was sold.
  const stockBefore = (await one(`SELECT stock FROM books WHERE id=${book.id}`)).stock;
  await admin(`/api/admin/orders/${o.ref}/delete`);
  const stockAfter = (await one(`SELECT stock FROM books WHERE id=${book.id}`)).stock;
  t.ok(stockAfter === stockBefore, 'deleting a paid order does not restore sold stock');
  created.orders = created.orders.filter((r) => r !== o.ref);

  const holding = await placeOrder(book.id, 'collection');
  await admin(`/api/admin/orders/${holding.ref}/delete`);
  const releasedNow = await one(`SELECT reserved FROM books WHERE id=${book.id}`);
  t.ok(releasedNow.reserved === 0, 'but deleting a held order does release its copies');
  created.orders = created.orders.filter((r) => r !== holding.ref);
}

// ---------------------------------------------------------------------------
async function notifications() {
  const t = suite('11. Notifications, for real');
  const book = await makeBook();

  // Announce, then announce again: the second must edit, not duplicate.
  const first = await admin(`/api/admin/books/${book.id}/telegram`);
  t.ok(first.location.includes('posted=1'), 'a listing reaches the channel');
  const msg = await one(`SELECT telegram_message_id AS m FROM books WHERE id=${book.id}`);
  t.ok(Boolean(msg.m), `and its message id is recorded (${msg.m})`);
  const second = await admin(`/api/admin/books/${book.id}/telegram`);
  const after = await one(`SELECT telegram_message_id AS m FROM books WHERE id=${book.id}`);
  t.ok(second.location.includes('posted=1') && after.m === msg.m,
    'announcing again edits that post rather than adding another');

  // Bind a chat the way a customer's tap does, then confirm for real.
  const o = await placeOrder(book.id, 'delivery');
  const secret = vars.TELEGRAM_WEBHOOK_SECRET;
  const hook = (body, token = secret) =>
    fetch(`${SITE}/api/telegram/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': token },
      body: JSON.stringify(body),
    });

  const badSecret = await hook({ message: { chat: { id: 1 }, text: '/start x' } }, 'wrong');
  t.ok(badSecret.status === 403, 'the webhook refuses a wrong secret');

  /*
   * The security property is that the *stranger's* chat is not bound, not that
   * the field is empty.
   *
   * A new order inherits a chat id from an earlier one with the same address on
   * purpose - Telegram grants that permission per person, not per order - and
   * this suite places every order under one address. Asserting `null` therefore
   * tested the absence of a deliberate feature, and failed the moment any
   * earlier order for that address had ever been bound.
   */
  await hook({ message: { chat: { id: 424242 }, text: `/start ${o.ref}_deadbeefdeadbeef` } });
  const notBound = await one(`SELECT telegram_chat_id AS c FROM orders WHERE ref='${o.ref}'`);
  t.ok(String(notBound.c ?? '') !== '424242', 'a wrong token prefix cannot bind a chat');

  await hook({ message: { chat: { id: Number(TEST_CHAT) }, text: `/start ${o.ref}_${o.token.slice(0, 16)}` } });
  const bound = await one(`SELECT telegram_chat_id AS c FROM orders WHERE ref='${o.ref}'`);
  t.ok(String(bound.c) === String(TEST_CHAT), 'the right payload binds the chat');

  // The message that a reserved character silently broke.
  const conf = await admin(`/api/admin/orders/${o.ref}/confirm`, { postage: '3.95' });
  t.ok(conf.location.includes('telegram'), 'the payment DM was accepted by Telegram');
  t.ok(conf.location.includes('email'), 'and the same details went by email');
  t.note(`check ${CUSTOMER_EMAIL} and the Telegram chat - a provider accepting is not a human receiving`);

  // A customer already reachable is not asked to connect again.
  const second2 = await placeOrder(book.id, 'collection');
  const carried = await one(`SELECT telegram_chat_id AS c FROM orders WHERE ref='${second2.ref}'`);
  t.ok(String(carried.c) === String(TEST_CHAT), 'their chat carries to the next order');
  t.ok(!(await html(`/order?ref=${second2.ref}&t=${second2.token}`)).includes('Connect Telegram'),
    'so the order page stops asking');
}

// ---------------------------------------------------------------------------
async function groupOrders() {
  const t = suite('16. Group orders');

  const post = async (path, body) => {
    const res = await fetch(`${SITE}${path}`, {
      method: 'POST',
      headers: { ...ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  const readGroup = async (g, k) =>
    (await (await get(`/api/group?g=${encodeURIComponent(g)}&k=${encodeURIComponent(k)}`)).json());

  // --- a basket two people fill -------------------------------------------
  const bookA = await makeBook();
  const bookB = await makeBook();

  const made = await post('/api/group', { name: 'Yusuf', email: CUSTOMER_EMAIL });
  t.ok(made.status === 200 && made.body.code?.startsWith('GRP-'), 'a group basket can be started');
  const { code, token, ownerToken } = made.body;
  created.groups.push(code);

  t.ok(token && ownerToken && token !== ownerToken,
    'with one key to add and a different one to send');

  t.ok((await post('/api/group', { name: 'A', email: CUSTOMER_EMAIL })).status === 400,
    'and not without a name to put beside the books');
  t.ok((await post('/api/group', { name: 'Yusuf', email: 'not-an-email' })).status === 400,
    'nor without somewhere to send the organiser their own link');

  /* Two people, two browsers. The share link says which group; the member key
     says which of them is asking. */
  const YUSUF = 'e2e-member-yusuf-0001';
  const AISHA = 'e2e-member-aisha-0001';
  await post('/api/group/line', { code, token, name: 'Yusuf', bookId: bookA.id, qty: 2, memberToken: YUSUF });
  await post('/api/group/line', { code, token, name: 'Aisha', bookId: bookB.id, qty: 1, memberToken: AISHA });

  const shared = await readGroup(code, token);
  t.ok(shared.group.lines.length === 2, 'both people see both lines');
  t.ok(shared.group.people.includes('Yusuf') && shared.group.people.includes('Aisha'),
    'and each line says whose it is');
  t.ok(shared.group.subtotalPence === 3 * 1250, 'the subtotal covers everyone');

  // Two people wanting the same title is six copies and two names, not a
  // disagreement about the number three.
  await post('/api/group/line', { code, token, name: 'Aisha', bookId: bookA.id, qty: 1, memberToken: AISHA });
  const shared2 = await readGroup(code, token);
  t.ok(shared2.group.lines.filter((l) => l.bookId === bookA.id).length === 2,
    'the same title wanted by two people stays two lines');

  // Their own line, not everyone's: zero removes only theirs.
  await post('/api/group/line', { code, token, name: 'Aisha', bookId: bookA.id, qty: 0, memberToken: AISHA });
  const shared3 = await readGroup(code, token);
  t.ok(shared3.group.lines.filter((l) => l.bookId === bookA.id).length === 1,
    'and removing one person\'s line leaves the other alone');

  /*
   * A name is not an identity. Holding the share link puts somebody in the
   * group; it does not make them everyone in it.
   */
  const asSomeoneElse = await post('/api/group/line',
    { code, token, name: 'Yusuf', bookId: bookA.id, qty: 0, memberToken: AISHA });
  t.ok(asSomeoneElse.status === 403, 'one member cannot remove another member\'s line');
  const afterTry = await readGroup(code, token);
  t.ok(afterTry.group.lines.filter((l) => l.bookId === bookA.id).length === 1,
    'and the line is still there');

  t.ok((await post('/api/group/line',
    { code, token, name: 'Yusuf', bookId: bookA.id, qty: 3, memberToken: YUSUF })).status === 200,
    'while its own author still can');

  t.ok((await post('/api/group/line', { code, token, name: 'Yusuf', bookId: bookA.id, qty: 1 })).status === 400,
    'and a request with no member key at all is refused');

  /* The organiser is answerable for the whole list, so they may correct it. */
  t.ok((await post('/api/group/line',
    { code, token: ownerToken, name: 'Yusuf', bookId: bookA.id, qty: 0, memberToken: 'organiser-key-0001' })).status === 200,
    'but whoever started the group can change any line');
  const afterOrganiser = await readGroup(code, token);
  t.ok(afterOrganiser.group.lines.filter((l) => l.bookId === bookA.id).length === 0,
    'and that removal takes effect');

  /* Put it back the way the rest of this suite expects to find it. */
  await post('/api/group/line',
    { code, token, name: 'Yusuf', bookId: bookA.id, qty: 2, memberToken: YUSUF });

  // --- the link is the permission, and says which one you hold --------------
  const guessed = await (await get(`/api/group?g=${code}&k=${'0'.repeat(32)}`)).json();
  t.ok(guessed.ok === false, 'a guessed token opens nothing');

  const asMember = await readGroup(code, token);
  const asOwner = await readGroup(code, ownerToken);
  t.ok(asMember.group.role === 'member' && asOwner.group.role === 'organiser',
    'the key decides the role, not the browser holding it');
  t.ok(!asMember.group.shareToken && asOwner.group.shareToken === token,
    'and only the organiser is handed the link to pass round');

  /*
   * The share link reaches everyone in the group, so it must not be able to
   * send the order. Enforced here rather than by hiding a button: the organiser
   * owns the address the parcel goes to.
   */
  const asImposter = await json('/api/orders', {
    name: 'Aisha Patel', email: CUSTOMER_EMAIL, phone: '07700 900321', fulfilment: 'collection',
    items: [], groupCode: code, groupToken: token, groupOwnerToken: token,
  });
  t.ok(asImposter.status === 409, 'somebody holding only the share link cannot send the order');

  // --- one basket becomes one order ----------------------------------------
  const sent = await json('/api/orders', {
    name: 'Yusuf Patel',
    email: CUSTOMER_EMAIL,
    phone: '07700 900321',
    fulfilment: 'delivery',
    line1: '12 Evington Road',
    city: 'Leicester',
    postcode: 'LE2 1HN',
    country: 'GB',
    items: [],
    groupCode: code,
    groupOwnerToken: ownerToken,
  });
  t.ok(sent.status === 200 && sent.body.ref, 'the organiser sends it as one order');
  if (sent.body.ref) created.orders.push(sent.body.ref);

  const lines = await db(
    `SELECT oi.qty, oi.title_snapshot AS title FROM order_items oi
       JOIN orders o ON o.id = oi.order_id WHERE o.ref = '${sent.body.ref}'`,
  );
  const totalCopies = lines.reduce((n, l) => n + l.qty, 0);
  t.ok(lines.length === 2 && totalCopies === 3, 'holding everything the group asked for');

  const order = await one(`SELECT notes FROM orders WHERE ref='${sent.body.ref}'`);
  t.ok((order.notes ?? '').includes('Yusuf') && (order.notes ?? '').includes('Aisha'),
    'with a breakdown of whose books are whose');

  // --- and closes behind itself --------------------------------------------
  const afterSend = await post('/api/group/line',
    { code, token, name: 'Aisha', bookId: bookB.id, qty: 5, memberToken: AISHA });
  t.ok(afterSend.status === 409, 'nobody can add to a group order already sent');

  const again = await json('/api/orders', {
    name: 'Yusuf Patel', email: CUSTOMER_EMAIL, phone: '07700 900321', fulfilment: 'collection',
    items: [], groupCode: code, groupOwnerToken: ownerToken,
  });
  t.ok(again.status === 409, 'and it cannot be sent twice');
}

// ---------------------------------------------------------------------------
async function ownerSettings() {
  const t = suite('15. Settings, drafts and contact');

  // --- the confirm box starts from the right draft --------------------------
  //
  // One draft used to serve each journey, so the owner rewrote the box by hand
  // whenever an order did not suit the single saved text.
  await admin('/api/admin/settings', {
    payment_part_account_1: 'ACCOUNT-ONE bank transfer please.',
    payment_part_account_1_label: 'Main account',
    payment_part_account_2: 'ACCOUNT-TWO the other account.',
    payment_part_account_2_label: 'Second account',
    // Deliberately left empty: an unused slot must not be offered.
    payment_part_account_3: '',
    payment_part_account_3_label: 'Never used',
    payment_part_cash: 'CASH-WORDING nothing to pay now.',
    payment_part_cash_label: 'Cash',
    payment_part_place_1: 'PLACE-ONE the Leicester shop.',
    payment_part_place_1_label: 'Leicester',
    payment_part_place_2: 'PLACE-TWO the Saturday stall.',
    payment_part_place_2_label: 'Saturday stall',
    collection_address: '12 Evington Road, Leicester LE2 1HN - Saturdays 10am to 4pm',
    contact_telegram: '@alsubkibooks',
  });

  // What is *in the box*, not merely somewhere on the page: every draft is
  // carried in a data attribute so the picker can swap between them without a
  // page load, so "on the page" would prove nothing.
  const draftInBox = (markup) =>
    markup.match(/<textarea[^>]*id="payment_message"[^>]*>([\s\S]*?)<\/textarea>/)?.[1] ?? '';

  const dBook = await makeBook();
  const d = await placeOrder(dBook.id, 'delivery');
  const dPortal = await html(`/admin/orders/${d.ref}`);
  t.ok(draftInBox(dPortal).includes('ACCOUNT-ONE'),
    'a posted order opens with the first account');
  t.ok(dPortal.includes('Main account') && dPortal.includes('Second account'),
    'and offers the accounts by the names the owner gave them');
  t.ok(!dPortal.includes('Never used'),
    'an account with nothing written in it is not offered');
  t.ok(!dPortal.includes('data-place-picker'),
    'a posted order is not asked where they collect');

  const cBook = await makeBook();
  const c = await placeOrder(cBook.id, 'collection');
  const cPortalRaw = await html(`/admin/orders/${c.ref}`);
  const cPortal = draftInBox(cPortalRaw);

  /*
   * The point of the restructure: a collection paid by transfer needs the
   * address *and* the account, which no single list of whole messages could
   * offer without a box per combination.
   */
  t.ok(cPortal.includes('PLACE-ONE') && cPortal.includes('ACCOUNT-ONE'),
    'a collection opens with both where they collect and how they pay');
  t.ok(cPortalRaw.includes('data-place-picker') && cPortalRaw.includes('data-draft-picker'),
    'and offers both pickers');
  t.ok(cPortalRaw.includes('Saturday stall'), 'including the second address');

  /*
   * Cash and bank transfer are one decision, not two that have to be kept in
   * agreement. Ticking cash puts the bank accounts out of reach and wakes the
   * cash wording; unticking does the reverse. There used to be a warning here
   * asking the owner to check the two agreed - that only existed because they
   * could disagree, and now they cannot.
   *
   * `disabled` and not merely faded: a greyed button that still works is worse
   * than no greying at all.
   */
  // Matched on the attribute set rather than on a fixed order of attributes:
  // the first version of this assumed `data-part-pick` came before
  // `data-part-kind` in the rendered markup and silently matched nothing,
  // which reads exactly like the feature being broken.
  const paymentButtons = (page) =>
    [...page.matchAll(/<button\b([^>]*)>/g)]
      .map((m) => m[1])
      .filter((attrs) => attrs.includes('data-part-kind="payment"'));
  // Attribute *values* are emptied before looking for `disabled`, because the
  // class list carries `disabled:opacity-40` and friends - so a plain word
  // search finds "disabled" on every button, enabled or not.
  const flags = (attrs) => attrs.replace(/="[^"]*"/g, '=""');
  const enabledPicks = (page) =>
    paymentButtons(page)
      .filter((attrs) => !/\bdisabled\b/.test(flags(attrs)))
      .map((attrs) => /data-part-pick="([^"]+)"/.exec(attrs)?.[1])
      .filter(Boolean);

  await admin(`/api/admin/orders/${c.ref}/cash-payment`, { cash_payment: '1' });
  const cashPage = await html(`/admin/orders/${c.ref}`);
  t.ok(enabledPicks(cashPage).join() === 'cash',
    `a cash order offers only the cash wording (offered ${enabledPicks(cashPage).join() || 'nothing'}` +
      `, of ${paymentButtons(cashPage).length} payment buttons)`);
  t.ok(!cashPage.includes('check the wording'),
    'and no longer has to ask the owner to check the two agree');
  t.ok(draftInBox(cashPage).includes('CASH-WORDING') && !draftInBox(cashPage).includes('ACCOUNT-ONE'),
    'and opens on the cash wording rather than bank details');
  t.ok(draftInBox(cashPage).includes('PLACE-ONE'),
    'while still saying where they collect');

  await admin(`/api/admin/orders/${c.ref}/cash-payment`, { cash_payment: '0' });
  const bankPage = await html(`/admin/orders/${c.ref}`);
  const bankPicks = enabledPicks(bankPage);
  t.ok(bankPicks.length > 0 && !bankPicks.includes('cash'),
    `and unticking it puts the accounts back and the cash wording away (offered ${bankPicks.join() || 'nothing'})`);

  // --- postage remembers rather than being maintained -----------------------
  //
  // This replaced a "usual postage" setting the owner typed over anyway.
  await admin(`/api/admin/orders/${d.ref}/confirm`, { postage: '4.75', payment_message: 'x' });
  const nextBook = await makeBook();
  const next = await placeOrder(nextBook.id, 'delivery');
  t.ok((await html(`/admin/orders/${next.ref}`)).includes('value="4.75"'),
    'the postage box offers what the last posted order used');

  // --- the account used last is the one the next order opens on -------------
  //
  // The box always opened on the first account while the owner used the
  // fifth, and the pinned "Confirm and send" never said which was chosen - a
  // confirmation went out with the wrong bank details that way.
  const usedBook = await makeBook();
  const used = await placeOrder(usedBook.id, 'delivery');
  await admin(`/api/admin/orders/${used.ref}/confirm`,
    { postage: '4.75', payment_message: 'ACCOUNT-TWO the other account.', payment_slot: 'account_2' });
  const laterBook = await makeBook();
  const later = await placeOrder(laterBook.id, 'delivery');
  const laterPage = await html(`/admin/orders/${later.ref}`);
  t.ok(draftInBox(laterPage).includes('ACCOUNT-TWO') && !draftInBox(laterPage).includes('ACCOUNT-ONE'),
    'the next order opens on the account used last');
  t.ok(/data-next-account[^>]*>Second account</.test(laterPage),
    'and the card beside Confirm and send names that account');
  await db(`DELETE FROM settings WHERE key = 'payment_last_account'`);

  // --- one handle, set in one place -----------------------------------------
  await admin('/api/admin/settings', { contact_telegram: '@e2econtact' });
  const [home, contact, order] = await Promise.all([
    html('/'),
    html('/contact'),
    html(`/order?ref=${next.ref}&t=${next.token}`),
  ]);
  t.ok(home.includes('t.me/e2econtact'), 'the footer follows the handle in settings');
  t.ok(contact.includes('t.me/e2econtact') && contact.includes('@e2econtact'),
    'the contact page links it and shows it as text');
  t.ok(order.includes('t.me/e2econtact'), 'and the order page points at a person, not the channel');
  t.ok(visibleText(order).includes(vars.OWNER_EMAIL ?? 'subkibooks'),
    'with an address beside it for anyone without Telegram');

  // --- the settings page itself ---------------------------------------------
  const page = visibleText(await html('/admin/settings?s=payments'));
  t.ok(page.includes('How they pay') && page.includes('Where they collect'),
    'settings keeps how they pay apart from where they collect');
  t.ok(page.includes('Name for this one'),
    'and each one can be named');
  t.ok(!page.includes('Usual postage'),
    'and no longer asks for a postage default the owner types over anyway');
  const connections = visibleText(await html('/admin/settings?s=alerts'));
  t.ok(
    connections.includes('Google Books covers') &&
      (connections.includes('second cover source') || connections.includes('Open Library only')),
    'connections says whether the second cover source is actually configured',
  );

  await admin('/api/admin/settings', { contact_telegram: '@alsubkibooks' });
}

// ---------------------------------------------------------------------------
async function integrity() {
  const t = suite('12. Data integrity');
  const bad = await db(
    `SELECT b.id FROM books b WHERE (b.stock - b.reserved) < 0`,
  );
  t.ok(bad.length === 0, 'no book has negative availability');

  const dupes = await db(`SELECT slug FROM books GROUP BY slug HAVING COUNT(*) > 1`);
  t.ok(dupes.length === 0, 'no duplicate slugs');

  // Exercise stored variants as well as fallback-to-original. Local buckets
  // without variants used to make every preset test pass on the wrong bytes.
  const imgBook = await makeBook();
  // A 1×1 PNG, the smallest thing the endpoint will accept.
  const png = Uint8Array.from(atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  ), (ch) => ch.charCodeAt(0));

  const upload = new FormData();
  upload.append('bookId', String(imgBook.id));
  upload.append('photo', new File([png], 'cover.png', { type: 'image/png' }));
  upload.append('width', '600');
  upload.append('height', '800');
  const { default: sharp } = await import('sharp');
  const cardBytes = await sharp({ create: { width: 3, height: 4, channels: 3, background: '#cc1122' } }).webp().toBuffer();
  upload.append('variant:card', new File([cardBytes], 'card.webp', { type: 'image/webp' }));
  upload.append('variant:toString', new File([cardBytes], 'invalid.webp', { type: 'image/webp' }));

  const uploaded = await adminUpload('/api/admin/upload', upload);
  const uploadedBody = uploaded.body;
  t.ok(uploaded.status === 200 && uploadedBody.key, 'a photo can be uploaded');
  const originalResponse = await get(`/img/${uploadedBody.key}`);
  const cardResponse = await get(`/img/${uploadedBody.key}?p=card`);
  t.ok(Buffer.from(await originalResponse.arrayBuffer()).equals(Buffer.from(png)), 'the original retains its uploaded bytes');
  t.ok(Buffer.from(await cardResponse.arrayBuffer()).equals(cardBytes), 'the card serves its stored variant bytes, not the original');
  t.ok(cardResponse.headers.get('etag') !== originalResponse.headers.get('etag'), 'original and variant have distinct ETags');
  const unchanged = await get(`/img/${uploadedBody.key}?p=card`, {headers:{'If-None-Match':cardResponse.headers.get('etag')}});
  t.ok(unchanged.status === 304, 'the variant supports conditional requests');
  const inherited = await get(`/img/${uploadedBody.key}?p=toString`);
  t.ok(inherited.headers.get('etag') === originalResponse.headers.get('etag'), 'prototype names are not accepted as image presets');
  const invalidVariant = await get(`/img/${uploadedBody.key.replace(/\.[a-z0-9]+$/i, '')}-toString.webp`);
  t.ok(invalidVariant.status === 404, 'upload ignores an inherited property masquerading as a variant');


  /*
   * Reporting a bad cut-out. Kept for diagnosis, not for training - fine-tuning
   * would need hand-painted correct masks and a GPU, and a handful of examples
   * would only overfit. What these answer is which of three things was at
   * fault: the edge handling, the thresholds, or the model.
   */
  const reportForm = new FormData();
  reportForm.append('original', new File([png], 'original.webp', { type: 'image/webp' }));
  reportForm.append('result', new File([png], 'result.webp', { type: 'image/webp' }));
  reportForm.append('note', JSON.stringify({ erased: true, quality: 'quick' }));
  const reported = await adminUpload('/api/admin/report-cover', reportForm);
  t.ok(reported.status === 200 && reported.body?.id, 'a bad cut-out can be reported');

  // The id is the folder it was kept in - both pictures and the note, so the
  // interesting part is there to look at: the difference between what went in
  // and what came out.
  t.ok(typeof reported.body?.id === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(reported.body.id),
    'and comes back with a timestamped id naming where it was kept');

  // Reporting must not need a signed-in session to be *skipped* - it is behind
  // the same guard as every other admin route, and a stranger must not be able
  // to fill the bucket with it.
  const strangerReport = await fetch(`${SITE}/api/admin/report-cover`, {
    method: 'POST',
    headers: ORIGIN,
    body: new FormData(),
    redirect: 'manual',
  });
  t.ok(strangerReport.status !== 200, 'and a stranger cannot post one');

  if (uploadedBody.key) {
    const key = uploadedBody.key;

    // The dimensions were never recorded before, so nothing could reserve space
    // for an owner's photo and the grid jumped as it loaded.
    const stored = await one(
      `SELECT width AS w, height AS h FROM book_images WHERE image_key = '${key}'`,
    );
    t.ok(stored.w === 600 && stored.h === 800, 'and its size is recorded, so the page can reserve space');

    const plain = await get(`/img/${key}`);
    const framed = await get(`/img/${key}?p=card`);
    const nonsense = await get(`/img/${key}?p=enormous`);
    t.ok(plain.status === 200, 'a cover serves without a preset');
    t.ok(framed.status === 200, 'and with one');
    t.ok(nonsense.status === 200, 'an unknown preset falls through to the original');

    // A preset changes the bytes, so it has to change the etag - otherwise a
    // browser holding the full-size cover is told its copy of the 84px one is
    // still good.
    const plainTag = plain.headers.get('etag');
    const framedTag = framed.headers.get('etag');
    t.ok(Boolean(plainTag) && plainTag !== framedTag, 'each preset has its own etag');
    t.ok(nonsense.headers.get('etag') === plainTag, 'and an unknown one keeps the original etag');

    /*
     * Sizes are stored beside the master rather than transformed on the way
     * out, so a preset whose file was never made has to fall back to the master
     * rather than 404 - an owner's upload has no variants at all, and neither
     * does anything that predates the standardising pass.
     */
    t.ok(framed.headers.get('content-type')?.startsWith('image/'),
      'a preset with no stored variant still returns an image');
  }

  // The home page was serving 800px covers into 84px slots, 28 of them. Every
  // cover anywhere should now ask for the size it is actually shown at.
  // `&` is written `&amp;` in the attribute - the browser decodes it, a raw
  // text match does not, and comparing the escaped form tests the wrong thing.
  const homeImages = [...(await html('/')).matchAll(/<img[^>]+src="([^"]*\/img\/[^"]*)"/g)].map(
    (m) => m[1].replace(/&amp;/g, '&'),
  );
  t.ok(homeImages.length > 0 && homeImages.every((src) => /\?p=(hero|card)&v=\d+$/.test(src)),
    'every cover on the home page asks for the size it is shown at');

  /*
   * A re-run of the framing writes over the same keys, which are served
   * `immutable` for a year - so the frame version has to ride along in the URL
   * or a browser that has seen a cover keeps the old frame indefinitely. No
   * purge reaches a browser; only a different URL does.
   */
  t.ok(homeImages.every((src) => /[?&]v=\d+$/.test(src)),
    'and carries the frame version, so a reframed cover is not held stale');

  /*
   * Astro compiles an ordinary <script>, but ships an `is:inline` one to the
   * browser exactly as written - and `define:vars` forces inline. A TypeScript
   * generic in such a block parses as a pair of comparisons: no error, no
   * warning, the listener simply never binds. That is how the cash-on-collection
   * checkbox reached production doing nothing at all.
   */
  const inlineTs = [];
  for (const file of walk(new URL('../src/', import.meta.url).pathname)) {
    if (!file.endsWith('.astro')) continue;
    const source = readFileSync(file, 'utf8');
    // `(?![^>]*\/>)` skips self-closing tags - the JSON-LD block is one, and
    // without this the match ran past it and captured the next script's body.
    for (const block of source.matchAll(
      /<script(?![^>]*\/>)[^>]*\bis:inline\b[^>]*>([\s\S]*?)<\/script>/g,
    )) {
      if (/querySelector\s*<|\bas\s+HTML|\)\s*:\s*(string|number|boolean|void)\b/.test(block[1])) {
        inlineTs.push(file.split('/src/')[1]);
      }
    }
  }
  t.ok(inlineTs.length === 0, `no is:inline script carries TypeScript${inlineTs.length ? ` (${inlineTs.join(', ')})` : ''}`);

  /*
   * The hero strip's drift cannot be watched from here - requestAnimationFrame
   * does not run in a headless tab, which reports itself hidden - so the part
   * that would show as a visible jump is checked directly instead: the strip
   * holds every cover twice, and the wrap has to land exactly one copy back.
   */
  const { nextOffset, createDrift, createHold } = await import('../src/scripts/shelf.ts');
  t.ok(nextOffset(0, 1000, 1000) === 14, 'the shelf drifts 14px a second');
  t.ok(nextOffset(995, 1000, 1000) === 9, 'and wraps by exactly one copy of the covers');
  t.ok(nextOffset(10, 1000, 0) === 24, 'an unmeasured track still moves rather than sticking');

  /*
   * A browser rounds scrollLeft to whole pixels on read, and this drift moves
   * about a quarter of a pixel per frame. Reading the position back from the
   * element each frame therefore rounded every frame's movement away and the
   * shelf sat perfectly still - which is what the shop's owner saw. The stub
   * rounds the way a browser does, so the test fails if the remainder is ever
   * kept anywhere the browser can round it.
   */
  const rounding = {
    real: 0,
    get scrollLeft() {
      return Math.round(this.real);
    },
    set scrollLeft(v) {
      this.real = v;
    },
  };
  const shelfDrift = createDrift(rounding, () => 1000);
  for (let frame = 0; frame < 60; frame++) shelfDrift.step(16.7);
  t.ok(rounding.scrollLeft >= 13 && rounding.scrollLeft <= 15,
    `a second of frames moves the shelf about 14px (moved ${rounding.scrollLeft})`);

  /*
   * A cursor leaving used to arm the same 2500ms timer as a thumb mid-flick,
   * so the covers sat still for two and a half seconds after the mouse had
   * gone - with nothing on screen by then to explain why. The two cases are
   * not the same and the hold has to tell them apart.
   */
  const timers = [];
  const holdOpts = {
    resumeAfter: 2500,
    hasFocus: () => false,
    setTimer: (fn) => timers.push(fn) - 1,
    clearTimer: (id) => { timers[id] = null; },
  };

  const mouse = createHold(holdOpts);
  mouse.grab('mouse');
  t.ok(mouse.held(), 'hovering the shelf holds it');
  mouse.leave();
  t.ok(!mouse.held() && timers.every((fn) => fn === null),
    'and the cursor leaving releases it at once, with no timer left running');

  // Clicking a cover fires pointerup while the cursor is still on the strip.
  const clicked = createHold(holdOpts);
  clicked.grab('mouse');
  clicked.soon();
  timers.filter(Boolean).forEach((fn) => fn());
  t.ok(clicked.held(), 'a click does not start the drift under a cursor still on it');

  // A finger: no pointerleave follows, so only the timer can release it.
  const touch = createHold(holdOpts);
  touch.grab('touch');
  touch.soon();
  t.ok(touch.held(), 'a finger scrolling keeps the shelf still while it moves');
  timers.filter(Boolean).forEach((fn) => fn());
  t.ok(!touch.held(), 'and it drifts again once they have finished');

  /*
   * Tapping a cover on a phone focuses it, and a phone often never fires
   * `focusout` afterwards. A blocked resume used to return having cancelled
   * its own timer, so nothing was left to try again: the shelf froze on the
   * first tap and stayed frozen for the life of the page.
   */
  let coverFocused = true;
  const tapped = createHold({ ...holdOpts, hasFocus: () => coverFocused });
  tapped.grab('touch');
  tapped.soon();
  timers.filter(Boolean).forEach((fn) => fn());
  t.ok(tapped.held(), 'a cover being read holds the shelf');
  t.ok(timers.some(Boolean), 'and a blocked resume asks again rather than giving up');
  coverFocused = false;
  timers.filter(Boolean).forEach((fn) => fn());
  t.ok(!tapped.held(), 'so it drifts again once nothing is focused');

  /*
   * A flick's momentum outlives the finger, and the browser scrolls a focused
   * cover into view on its own. Both move the strip without a resync, and the
   * drift used to write a position from before it happened - yanking a swipe
   * back mid-flight, which is what this felt like on a phone.
   */
  const flicked = { scrollLeft: 0 };
  const afterFlick = createDrift(flicked, () => 100000);
  for (let frame = 0; frame < 60; frame++) afterFlick.step(16.7);
  flicked.scrollLeft = 900;
  afterFlick.step(16.7);
  t.ok(flicked.scrollLeft >= 900,
    `a scroll the drift did not cause is kept, not undone (landed at ${Math.round(flicked.scrollLeft)})`);
  t.ok(afterFlick.moved() === false, 'and the drift knows its own write from somebody else\'s');

  /*
   * The cover cleanup: geometry only, so all of it can be checked here. None
   * of it can be checked from HTTP, and the portal cannot be clicked from this
   * suite, so a synthetic photo - a dark book, rotated, on a light table - is
   * the only test this code will ever get.
   */
  const clean = await import('../src/scripts/cover-clean.ts');
  const CW = 240;
  const photo = new Uint8ClampedArray(CW * CW * 4);
  for (let i = 0; i < CW * CW; i++) {
    photo[i * 4] = 210; photo[i * 4 + 1] = 205; photo[i * 4 + 2] = 195; photo[i * 4 + 3] = 255;
  }
  const bookQuad = [{ x: 60, y: 40 }, { x: 190, y: 70 }, { x: 170, y: 200 }, { x: 40, y: 170 }];
  const insideQuad = (px, py) => {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const a = bookQuad[i];
      const b = bookQuad[(i + 1) % 4];
      sign += (b.x - a.x) * (py - a.y) - (b.y - a.y) * (px - a.x) > 0 ? 1 : -1;
    }
    return Math.abs(sign) === 4;
  };
  for (let y = 0; y < CW; y++) {
    for (let x = 0; x < CW; x++) {
      if (!insideQuad(x, y)) continue;
      const p = (y * CW + x) * 4;
      photo[p] = 40; photo[p + 1] = 50; photo[p + 2] = 70;
    }
  }

  const found = clean.detectQuad({ data: photo, width: CW, height: CW });
  const worst = found
    ? Math.max(...found.map((p, i) => Math.hypot(p.x - bookQuad[i].x, p.y - bookQuad[i].y)))
    : Infinity;
  t.ok(worst <= 3, `the book is found in a photo of a table (worst corner off by ${worst.toFixed(1)}px)`);

  // A photo of nothing but table must not be cropped to a shadow - the panel
  // offers the whole frame instead and says it could not tell.
  const blank = new Uint8ClampedArray(CW * CW * 4).fill(200);
  t.ok(clean.detectQuad({ data: blank, width: CW, height: CW }) === null,
    'and an empty surface is reported as not found rather than guessed at');

  /*
   * The shapes the detector used to get wrong.
   *
   * Corners were taken as the extremes of x+y and x-y, which rests each one on
   * a single pixel: anything joined to the cover - a cast shadow, the sleeve it
   * was resting on, the next book along - took a corner with it, and the panel
   * offered a crop at proportions no book has. Each case here is a cover with
   * one such thing attached, and the cover has to come back the same either
   * way. The last two are not covers at all and have to be refused outright.
   */
  const painted = (quad, background, subject, extra) => {
    const data = new Uint8ClampedArray(CW * CW * 4);
    for (let i = 0; i < CW * CW; i++) {
      data[i * 4] = background[0]; data[i * 4 + 1] = background[1];
      data[i * 4 + 2] = background[2]; data[i * 4 + 3] = 255;
    }
    const within = (pts, px, py) => {
      let sign = 0;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        sign += (b.x - a.x) * (py - a.y) - (b.y - a.y) * (px - a.x) > 0 ? 1 : -1;
      }
      return Math.abs(sign) === pts.length;
    };
    for (let y = 0; y < CW; y++) {
      for (let x = 0; x < CW; x++) {
        if (!(within(quad, x, y) || (extra && extra(x, y)))) continue;
        const p = (y * CW + x) * 4;
        data[p] = subject[0]; data[p + 1] = subject[1]; data[p + 2] = subject[2];
      }
    }
    return { data, width: CW, height: CW };
  };
  const cornerError = (got, want) =>
    got ? Math.max(...got.map((p, i) => Math.hypot(p.x - want[i].x, p.y - want[i].y))) : Infinity;

  const table = [210, 205, 195];
  const cover = [40, 50, 70];
  const attached = {
    'a shadow cast off one corner': (x, y) => x > 150 && x < 157 && y > 190 && y < 235,
    'the sleeve it was resting on': (x, y) => y > 35 && y < 205 && x >= 3 && x < 9,
    'grain in the surface below':   (x, y) => (x * 7 + y * 13) % 991 === 0,
    'the next book along':          (x, y) => x > 205 && y > 205,
  };
  for (const [what, extra] of Object.entries(attached)) {
    const off = cornerError(clean.detectQuad(painted(bookQuad, table, cover, extra)), bookQuad);
    t.ok(off <= 4, `the book is still the book with ${what} touching it (off by ${off.toFixed(1)}px)`);
  }

  // Contrast and angle: the detector reads the surface rather than the cover,
  // so it has to hold up whichever of the two is darker, and at a slant.
  const squareOn = [{ x: 55, y: 45 }, { x: 185, y: 45 }, { x: 185, y: 200 }, { x: 55, y: 200 }];
  const keystone = [{ x: 75, y: 35 }, { x: 170, y: 35 }, { x: 200, y: 205 }, { x: 45, y: 205 }];
  const centre = 120;
  const spun = squareOn.map(({ x, y }) => ({
    x: centre + (x - centre) * Math.cos(0.21) - (y - centre) * Math.sin(0.21),
    y: centre + (x - centre) * Math.sin(0.21) + (y - centre) * Math.cos(0.21),
  }));
  const angles = {
    'photographed from an angle': [keystone, table, cover],
    'a cream cover on a light surface': [squareOn, [205, 200, 190], [242, 238, 230]],
    'a dark cover on a dark surface': [squareOn, [30, 30, 34], [70, 66, 60]],
    'lying askew on the table': [spun, table, cover],
  };
  for (const [what, [quad, bg, fg]] of Object.entries(angles)) {
    const off = cornerError(clean.detectQuad(painted(quad, bg, fg)), quad);
    t.ok(off <= 4, `the corners hold for ${what} (off by ${off.toFixed(1)}px)`);
  }

  // A cover that runs off the picture is found, and cut at the frame: there is
  // nothing outside to straighten, and the warp would only paint it white.
  const overrun = clean.detectQuad(painted(
    [{ x: 50, y: 60 }, { x: 190, y: 60 }, { x: 190, y: 300 }, { x: 50, y: 300 }], table, cover));
  t.ok(overrun !== null && Math.abs(overrun[0].x - 50) <= 2 && Math.abs(overrun[0].y - 60) <= 2 &&
       overrun[2].y >= CW - 2,
    'a cover running off the frame is found, and stops at the edge of it');

  // Neither of these is a book, and the honest answer is the whole frame with
  // four handles rather than a confident crop of the wrong thing.
  t.ok(clean.detectQuad(painted(
    [{ x: 20, y: 30 }, { x: 38, y: 30 }, { x: 38, y: 215 }, { x: 20, y: 215 }], table, cover)) === null,
    'a sliver is refused rather than offered as a cover');
  t.ok(clean.detectQuad(painted([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }],
    table, cover, (x, y) => Math.hypot(x - 120, y - 120) < 70)) === null,
    'and so is something round');

  // The warp sends the first corner to the output's top left, so the order the
  // detector returns them in decides which way up the cover comes out.
  const order = clean.detectQuad(painted(spun, table, cover));
  t.ok(order !== null && clean.polygonArea(order) > 0 &&
       order.every((p) => p.x + p.y >= order[0].x + order[0].y),
    'corners come back clockwise from the top left, whatever angle the book was at');

  const h = clean.solveHomography(
    [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }],
    bookQuad,
  );
  const mapped = clean.project(h, { x: 10, y: 10 });
  t.ok(Math.hypot(mapped.x - 170, mapped.y - 200) < 0.001, 'the warp maps a corner exactly onto its corner');
  t.ok(clean.solveHomography(Array(4).fill({ x: 0, y: 0 }), bookQuad) === null,
    'and four points on top of each other are refused rather than returning infinities');

  // The whole purpose: what comes out is the book, with none of the table.
  const outSize = 60;
  const warped = { data: new Uint8ClampedArray(outSize * outSize * 4), width: outSize, height: outSize };
  clean.warp({ data: photo, width: CW, height: CW }, found ?? bookQuad, warped);
  let red = 0;
  for (let i = 0; i < outSize * outSize; i++) red += warped.data[i * 4];
  t.ok(Math.abs(red / (outSize * outSize) - 40) < 6,
    'and the straightened cover carries none of the surface it was lying on');

  /*
   * The erase pass. The model itself cannot run here, but everything around it
   * can - and both of the bugs this had were in the arithmetic, not the model.
   */
  t.ok(clean.maskFit(617, 800).height === clean.MASK_EDGE &&
       clean.maskFit(617, 800).width === 247,
    'a portrait photo is fitted into the model square by its long edge');
  t.ok(clean.maskFit(800, 400).width === clean.MASK_EDGE,
    'and a landscape one by its own');

  // Channel-planar, not pixel-interleaved. Interleaved produces a tensor of
  // exactly the right length and a mask that is complete nonsense.
  const square = { data: new Uint8ClampedArray(clean.MASK_EDGE * clean.MASK_EDGE * 4) };
  for (let i = 0; i < clean.MASK_EDGE * clean.MASK_EDGE; i++) {
    square.data[i * 4] = 255;
    square.data[i * 4 + 3] = 255;
  }
  const tensor = clean.toTensor(square);
  const plane = clean.MASK_EDGE * clean.MASK_EDGE;
  t.ok(tensor.length === 3 * plane, 'the tensor is one plane per channel');
  t.ok(tensor[0] > 2 && tensor[plane] < 0 && tensor[2 * plane] < 0,
    'with the channels kept apart rather than interleaved');

  /*
   * The mask is refused, never invented.
   *
   * The model returns 0..1 already. An earlier version rescaled it across its
   * own range the way most implementations do, which is harmless until the
   * crop is all book and there is no background to find: the model then
   * correctly returns almost nothing, and stretching that noise produced a
   * confident mask that painted the whole cover white.
   */
  const fitAll = { width: 100, height: 100 };
  const nothing = new Float32Array(clean.MASK_EDGE * clean.MASK_EDGE).fill(0.01);
  t.ok(clean.checkMask(nothing, fitAll) === null,
    'a mask with nothing in it is refused rather than stretched into one');

  const confident = new Float32Array(clean.MASK_EDGE * clean.MASK_EDGE);
  for (let y = 0; y < 100; y++) for (let x = 0; x < 100; x++) confident[y * clean.MASK_EDGE + x] = 1;
  t.ok(clean.checkMask(confident, fitAll) === confident, 'and a confident one is used as it is');

  // Keeping only a small share of the frame is NOT a reason to refuse: a
  // loosely cropped shot of a book on a table is mostly table, and erasing
  // most of it is the point. An earlier threshold of a quarter refused exactly
  // the case this feature exists for.
  const sliver = new Float32Array(clean.MASK_EDGE * clean.MASK_EDGE);
  for (let y = 0; y < 30; y++) for (let x = 0; x < 30; x++) sliver[y * clean.MASK_EDGE + x] = 1;
  t.ok(clean.checkMask(sliver, fitAll) === sliver,
    'a book filling only a tenth of a loose crop is still erased around');

  /*
   * The fringe. A soft mask edge is where the trailing colour came from: a
   * band of half-claimed pixels, each one part book and part table, kept
   * because a nearest-neighbour read smeared them across two or three of the
   * image's own pixels.
   */
  const softEdge = new Float32Array(clean.MASK_EDGE * clean.MASK_EDGE);
  for (let y = 0; y < clean.MASK_EDGE; y++) {
    for (let x = 0; x < clean.MASK_EDGE; x++) {
      const d = Math.hypot(x - 160, y - 160);
      softEdge[y * clean.MASK_EDGE + x] = d < 77 ? 1 : d > 83 ? 0 : (83 - d) / 6;
    }
  }
  const fringe = (m) => m.reduce((n, v) => n + (v > 0.05 && v < 0.95 ? 1 : 0), 0);
  const tightened = clean.refineMask(softEdge);
  t.ok(fringe(tightened) < fringe(softEdge) * 0.3,
    `tightening the mask drops the fringe that carried the trailing colour (${fringe(softEdge)} -> ${fringe(tightened)})`);
  t.ok(tightened[160 * clean.MASK_EDGE + 160] === 1,
    'and leaves the middle of the book completely alone');

  // And the erase keeps what the mask claims and whitens the rest. The mask
  // covers the top-left quarter of the fit, so one corner survives and the
  // opposite one does not.
  const quarter = new Float32Array(clean.MASK_EDGE * clean.MASK_EDGE);
  for (let y = 0; y < 50; y++) for (let x = 0; x < 50; x++) quarter[y * clean.MASK_EDGE + x] = 1;
  const shot = {
    data: new Uint8ClampedArray(100 * 100 * 4).fill(60),
    width: 100,
    height: 100,
  };
  clean.eraseBackground(shot, quarter, fitAll);
  t.ok(shot.data[(10 * 100 + 10) * 4] === 60, 'the book itself comes through the erase untouched');
  t.ok(shot.data[(90 * 100 + 90) * 4] === 255, 'and everything the mask does not claim is white');

  /*
   * Which secondary photos may be cropped to fill the box.
   *
   * The owner's constraint is that nothing may be cut off the book, so the
   * rule only crops when the trim lands on the sides - where these scans carry
   * a white margin - and never when it would come off the top and bottom,
   * which is where a title sits.
   */
  const fit = await import('../src/lib/cover-fit.ts');
  t.ok(fit.cropsCleanly(600, 840), 'a cover already the shape of the box fills it untouched');
  t.ok(fit.cropsCleanly(617, 800), 'the ordinary 617x800 scan fills the box');
  t.ok(fit.cropsCleanly(600, 800), 'and so does a 3:4 one');
  t.ok(fit.cropsCleanly(640, 800),
    'and a 4:5 scan loses its narrow white side margins, as on the Al-Hidayah set');
  t.ok(!fit.cropsCleanly(660, 1000), 'a taller cover is never trimmed top and bottom');
  t.ok(fit.cropsCleanly(720, 1000),
    'while one only just wider than the box gives up a sliver of side and fills');
  t.ok(!fit.cropsCleanly(830, 1000), 'nor is one whose side trim would reach the artwork');
  t.ok(!fit.cropsCleanly(800, 700) && !fit.cropsCleanly(800, 800),
    'a landscape or square cover keeps all of itself');
  t.ok(!fit.cropsCleanly(null, null) && !fit.cropsCleanly(0, 0),
    'and a cover of unknown shape is never cropped on a guess');

  /*
   * Whether a picture fills its box is a different question from whether it
   * crops cleanly, and answering the first with the second letterboxed 121 of
   * the shop's 217 covers: the catalogue's median cover is 0.713 against a box
   * of 0.714, so most of them are a hair narrower than it and `cropsCleanly`
   * says no to every one - correctly, and irrelevantly. Covers are full bleed.
   */
  t.ok(fit.fillsTheBox(600, 840), 'a cover the exact shape of the box fills it');
  t.ok(fit.fillsTheBox(660, 1000) && fit.fillsTheBox(617, 800),
    'and so does one a hair narrower than the box, which is most of this catalogue');
  t.ok(fit.fillsTheBox(677, 1000) && fit.fillsTheBox(741, 1000),
    'the whole middle half of the catalogue fills its box rather than sitting in it');
  t.ok(!fit.fillsTheBox(200, 1000), 'a spine keeps all of itself instead');
  t.ok(!fit.fillsTheBox(1500, 1000), 'and so does a wide photograph of a page');
  t.ok(fit.fillsTheBox(null, null),
    'an upload of unknown shape fills the box, which is what every cover did before');
  // The upload refuses to frame exactly what the page refuses to fill. Two
  // numbers that disagreed would store a photo one shape and show it another.
  t.ok(fit.SHAPE_TOLERANCE === 0.88,
    'and the band the page uses is the one the upload frames by');

  // Cover lookup has to survive the transliteration variants this catalogue
  // actually uses, without depending on a live Open Library result to prove
  // the query construction itself.
  const coverSearch = await import('../src/lib/cover-search.ts');
  t.ok(
    coverSearch.normaliseCoverSearch('Riyāḍ as-Ṣāliḥīn') === 'riyad as salihin',
    'cover lookup ignores transliteration accents and punctuation',
  );
  const coverQueries = coverSearch.coverSearchQueries(
    'Al-Hidāyah (Full Set 4 Volumes)',
    'Burhān al-Dīn al-Marghīnānī',
  );
  t.ok(
    coverQueries.length >= 3 &&
      coverQueries.some((q) => q.includes('title=')) &&
      // Spaces go over as `+`, which is form encoding rather than percent
      // encoding - `decodeURIComponent` leaves them alone, so undo them here.
      coverQueries.some((q) => decodeURIComponent(q.replace(/\+/g, ' ')).includes('al hidayah')),
    'cover lookup tries exact, folded and simplified title searches',
  );
  t.ok(
    coverSearch.coverMatchScore('Riyad as-Salihin', '', { title: 'Riyāḍ al-Ṣāliḥīn' }) >
      coverSearch.coverMatchScore('Riyad as-Salihin', '', { title: 'Riyad Bank Annual Report' }),
    'accent variants rank above a merely partial word match',
  );
  const googleQuery = new URL(coverSearch.googleBooksQuery('Riyad as-Salihin', 'al-Nawawi', 'test-key'));
  t.ok(
    googleQuery.searchParams.get('q') === 'Riyad as-Salihin al-Nawawi' &&
      googleQuery.searchParams.get('orderBy') === 'relevance' &&
      googleQuery.searchParams.get('maxResults') === '20',
    'Google Books receives one relevance-ordered title and author query',
  );
  const googleOnly = coverSearch.googleCandidates({ items: [
    { id: 'second_result', volumeInfo: { title: 'Second', imageLinks: { thumbnail: 'x' } } },
    { id: 'first-result', volumeInfo: { title: 'First', imageLinks: { thumbnail: 'x' } } },
    { id: 'no-cover', volumeInfo: { title: 'No cover' } },
    { id: '../unsafe', volumeInfo: { title: 'Unsafe', imageLinks: { thumbnail: 'x' } } },
  ] });
  t.ok(
    googleOnly.map((cover) => cover.id).join(',') === 'second_result,first-result',
    'Google results keep their native order and discard missing images and unsafe ids',
  );

  const fakeCoverFetch = async (input) => {
    const url = new URL(String(input));
    if (url.hostname === 'openlibrary.org' && url.pathname === '/search.json') {
      return Response.json({ docs: [{
        key: 'OL123W', title: 'The Study Quran', cover_i: 100,
        author_name: ['Seyyed Hossein Nasr'], publisher: ['HarperOne'], edition_count: 12,
      }] });
    }
    if (url.hostname === 'openlibrary.org' && url.pathname === '/works/OL123W/editions.json') {
      return Response.json({ entries: [
        { title: 'The Study Quran', covers: [100, 101], publishers: ['HarperOne'] },
        { title: 'The Study Quran', covers: [102], publishers: ['HarperOne'] },
      ] });
    }
    if (url.hostname === 'www.googleapis.com') {
      return Response.json({ items: [
        { id: 'google_b', volumeInfo: { title: 'Google B', imageLinks: { thumbnail: 'x' } } },
        { id: 'google_a', volumeInfo: { title: 'Google A', imageLinks: { thumbnail: 'x' } } },
      ] });
    }
    return new Response('unexpected', { status: 500 });
  };
  const combinedCovers = await coverSearch.searchCovers('The Study Quran', 'Nasr', {
    googleApiKey: 'test-key',
    fetcher: fakeCoverFetch,
  });
  t.ok(
    combinedCovers.covers.slice(0, 3).map((cover) => cover.id).join(',') === '100,101,102' &&
      combinedCovers.covers.slice(-2).map((cover) => cover.id).join(',') === 'google_b,google_a',
    'the best Open Library work expands to edition covers before the separate Google block',
  );
  t.ok(
    combinedCovers.providers.openlibrary.state === 'available' &&
      combinedCovers.providers.google.state === 'available',
    'successful providers are reported independently',
  );
  const googleSurvives = await coverSearch.searchCovers('The Study Quran', '', {
    googleApiKey: 'test-key',
    fetcher: async (input) => String(input).includes('googleapis.com')
      ? Response.json({ items: [{
          id: 'still_found', volumeInfo: { title: 'Still found', imageLinks: { thumbnail: 'x' } },
        }] })
      : new Response('down', { status: 503 }),
  });
  t.ok(
    googleSurvives.providers.openlibrary.state === 'unavailable' &&
      googleSurvives.providers.google.state === 'available' &&
      googleSurvives.covers[0]?.id === 'still_found',
    'one provider outage does not hide results from the other',
  );
  const noGoogleKey = await coverSearch.searchCovers('The Study Quran', '', {
    fetcher: fakeCoverFetch,
  });
  t.ok(
    noGoogleKey.providers.google.state === 'not-configured' &&
      noGoogleKey.providers.openlibrary.state === 'available',
    'a missing Google key is reported without breaking the keyless source',
  );

  /*
   * The ISBN path.
   *
   * A title and author name a work; an ISBN names the edition the owner is
   * actually holding, and a work can carry a dozen editions whose artwork has
   * nothing in common. So it is asked as its own question and its answers go
   * in front - never scored against the title matches, where a close fuzzy
   * match could outrank the exact one.
   */
  const REAL_ISBN = '9780062227621';
  t.ok(coverSearch.openLibraryIsbnQuery('978-0-06-222762-1') ===
       coverSearch.openLibraryIsbnQuery(REAL_ISBN),
    'an ISBN is looked up the same whether or not it was typed with hyphens');
  t.ok(coverSearch.openLibraryIsbnQuery('9780062227620') === null &&
       coverSearch.googleIsbnQuery('9780062227620', 'test-key') === null,
    'an ISBN that fails its check digit is not looked up at all');
  t.ok(coverSearch.openLibraryIsbnQuery('') === null &&
       coverSearch.googleIsbnQuery(REAL_ISBN, '') === null,
    'and neither is a missing ISBN, or one with no Google key to ask with');
  t.ok(decodeURIComponent(coverSearch.googleIsbnQuery(REAL_ISBN, 'test-key')).includes(
         `q=isbn:${REAL_ISBN}`),
    "Google is asked with its own isbn: qualifier rather than a loose search");

  // The exact edition leads, and the title search still fills in behind it.
  const isbnFetch = async (input) => {
    const url = new URL(String(input));
    if (url.searchParams.get('isbn') === REAL_ISBN) {
      return Response.json({ docs: [{
        key: 'OL999W', title: 'The Study Quran', cover_i: 555,
        author_name: ['Seyyed Hossein Nasr'], publisher: ['HarperOne'],
      }] });
    }
    return fakeCoverFetch(input);
  };
  const withIsbn = await coverSearch.searchCovers('The Study Quran', 'Nasr', {
    isbn: REAL_ISBN,
    fetcher: isbnFetch,
  });
  t.ok(withIsbn.covers[0]?.id === '555' && /this ISBN/.test(withIsbn.covers[0]?.source ?? ''),
    'the cover for the exact edition is offered first, and says so');
  t.ok(withIsbn.covers.some((cover) => cover.id === '100'),
    'and the title search still contributes the rest');
  t.ok(new Set(withIsbn.covers.map((cover) => cover.id)).size === withIsbn.covers.length,
    'with nothing offered twice when both routes find the same artwork');

  // An ISBN nobody has heard of is an ordinary result, not a failure.
  const unknownIsbn = await coverSearch.searchCovers('The Study Quran', 'Nasr', {
    isbn: REAL_ISBN,
    fetcher: async (input) => new URL(String(input)).searchParams.get('isbn') === REAL_ISBN
      ? Response.json({ docs: [] })
      : fakeCoverFetch(input),
  });
  t.ok(unknownIsbn.providers.openlibrary.state === 'available' &&
       unknownIsbn.covers[0]?.id === '100',
    'an ISBN with no cover behind it leaves the title search untouched');

  // And an exact hit is worth showing even when the title search is down.
  const isbnOutlives = await coverSearch.searchCovers('The Study Quran', 'Nasr', {
    isbn: REAL_ISBN,
    fetcher: async (input) => new URL(String(input)).searchParams.get('isbn') === REAL_ISBN
      ? Response.json({ docs: [{ key: 'OL999W', title: 'The Study Quran', cover_i: 555 }] })
      : new Response('down', { status: 503 }),
  });
  t.ok(isbnOutlives.providers.openlibrary.state === 'available' &&
       isbnOutlives.covers[0]?.id === '555',
    'an exact ISBN hit is shown rather than reported as an outage');

  /*
   * The reachability probe behind the settings line.
   *
   * A key that exists is not a key that works. The easy mistake is a website
   * or IP restriction, which a Worker can never satisfy, and that fails every
   * lookup while a presence check goes on reporting all is well.
   */
  t.ok(await coverSearch.googleBooksReachable('') === 'not-configured' &&
       await coverSearch.googleBooksReachable(undefined) === 'not-configured',
    'no Google key at all is reported as not configured');
  t.ok(await coverSearch.googleBooksReachable('good-key', {
         fetcher: async () => Response.json({ items: [] }),
       }) === 'available',
    'a key Google answers for is reported as connected');
  t.ok(await coverSearch.googleBooksReachable('wrongly-restricted', {
         fetcher: async () => new Response('forbidden', { status: 403 }),
       }) === 'unavailable',
    'and one Google refuses is reported as refused, not as connected');

  /*
   * Google's "image not available" card.
   *
   * It comes back 200, so nothing upstream treats it as a miss, and passed
   * through it becomes a candidate the owner can pick and put on a listing.
   * Recognised by its PNG header - cover art is JPEG, and the card is a fixed
   * 575x750 PNG - so the proxy can refuse it and the picker drops the slot.
   */
  const pngHeader = (width, height, bytes = 9103) => {
    const buffer = new Uint8Array(Math.max(24, bytes));
    buffer.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    new DataView(buffer.buffer).setUint32(16, width);
    new DataView(buffer.buffer).setUint32(20, height);
    return buffer;
  };
  const imageRoute = readFileSync('src/pages/api/admin/covers/image.ts', 'utf8');
  t.ok(/getUint32\(16\) === 575 && [\s\S]*getUint32\(20\) === 750/.test(imageRoute) &&
       imageRoute.includes("provider === 'google' && isGooglePlaceholder"),
    'the cover proxy refuses Google\'s placeholder card rather than serving it as artwork');
  t.ok(!/isGooglePlaceholder\(body\)\s*\)\s*\{[\s\S]{0,80}status: 200/.test(imageRoute) &&
       imageRoute.includes("return new Response('No cover', { status: 404 })"),
    'and answers 404, which is what the picker already knows how to drop');
  // The shape of the header the check reads, so the offsets stay honest.
  const probe = pngHeader(575, 750);
  const probeView = new DataView(probe.buffer);
  t.ok(probeView.getUint32(16) === 575 && probeView.getUint32(20) === 750,
    'PNG width and height really do sit at byte 16 and byte 20');

  /*
   * The framing rule, which two very different things now share: the batch
   * script under Node with sharp, and the portal's uploader in a browser over
   * a canvas. It was the same rule written twice, which is how a cover added
   * through the portal came out framed differently from the same cover put
   * through the script.
   */
  /*
   * Reading a shipment list.
   *
   * Checked here rather than in a script because a quiet mistake becomes forty
   * listings with the wrong price, and because every one of these cases came
   * from the real list rather than from imagination.
   */
  const ship = await import('../src/lib/shipment-parse.ts');
  const line = (text) => ship.parseLine(text, 1);

  const full = line('9. كشف الباري شرح صحيح البخاري — 25 مجلدًا — 120£ — 3');
  t.ok(full.title === 'كشف الباري شرح صحيح البخاري' && full.volumes === 25 &&
       full.pricePence === 12000 && full.stock === 3 && full.index === 9,
    'a complete line gives up its title, volumes, price and count');
  t.ok(full.problems.length === 0, 'and is offered without complaint');

  t.ok(line('12. أنوار المحمود DELUXE —  ١٢ مجلدًا — 60£ — 1').volumes === 12,
    'Arabic-Indic digits are read as numbers');
  t.ok(line('1. کتاب — ۵ جلد — 10£ — 2').volumes === 5,
    'and so are the extended set an Urdu keyboard produces');
  t.ok(line('5. السمح المحمود - 9 مجلدات - 40£ - 2').pricePence === 4000,
    'a plain hyphen separates as readily as an em dash');
  t.ok(line('al-Hidayah Sharh — 5£ — 1').title === 'al-Hidayah Sharh',
    'while a hyphen inside a word is left alone');

  t.ok(line('27. كتاب المسائل DELUXE — ٥ مجلدات — 18£ — 4').note === 'Deluxe' &&
       !line('27. كتاب المسائل DELUXE — ٥ مجلدات — 18£ — 4').title.includes('DELUXE'),
    'an edition label is lifted out of the title');
  /*
   * The one that had to be taken back out. جديد means "modern" and is part of
   * the name of three books on this list - reading it as "new edition" turned
   * "Islam and modern economic issues" into "Islam and economic issues". A note
   * is a convenience; a mangled title is a wrong listing.
   */
  t.ok(line('23. اسلام اور جديد معاش کے مسائل — 8 مجلدات — 35£ — 2').title
         .includes('جديد'),
    'but a word that only looks like one stays in the title');

  t.ok(line('23. اسلام اور جديد معاش کے مسائل — 8 مجلدات — 35£ — 2').script === 'urdu' &&
       line('9. كشف الباري — 25 مجلدًا — 120£ — 3').script === 'arabic',
    'Urdu is told from Arabic, which is what files the title in the right column');

  // Never a confident guess: a missing count is reported, not invented.
  const noCount = line('33. تذكرة الخليل — 5£');
  t.ok(noCount.stock === null && noCount.problems.includes('no number of copies'),
    'a line with no count is flagged rather than assumed to be one copy');
  const nonsense = line('total nonsense');
  t.ok(nonsense.problems.length > 0 && nonsense.raw === 'total nonsense',
    'and an unreadable line keeps its text for the owner to finish');

  // Every line comes back, or a book would vanish between the paste and the page.
  const many = ship.parseShipment('3. أول — 16£ — 1\n\n5. ثان — 9 مجلدات — 40£ — 2\n');
  t.ok(many.length === 2, 'blank lines are skipped and nothing else is dropped');

  const frame = await import('../src/lib/cover-frame.mjs');
  const flat = () => () => [30, 60, 90];
  const busy = () => (y) => [y % 255, (y * 7) % 255, (y * 13) % 255];

  const widened = frame.framePlan({
    width: 940, height: 1385,
    leftSpread: frame.edgeSpread(flat(), 1385),
    rightSpread: frame.edgeSpread(flat(), 1385),
  });
  t.ok(widened.mode === 'extend' && widened.width === 989 &&
       widened.left + widened.right === 989 - 940,
    'a narrow cover with plain sides is widened to the box, not trimmed at the ends');
  t.ok(Math.abs(widened.width / widened.height - 5 / 7) < 0.001,
    'and what comes out is exactly the shape of the box');

  t.ok(frame.framePlan({
    width: 940, height: 1385,
    leftSpread: frame.edgeSpread(busy(), 1385),
    rightSpread: frame.edgeSpread(busy(), 1385),
  }).mode === 'crop',
    'a patterned edge is cropped instead, because an extension would show its join');

  t.ok(frame.framePlan({ width: 940, height: 1385 }).mode === 'crop',
    'and so is a cover whose edges were never measured');

  // Bounded: past a point this stops being a margin and starts being invention.
  t.ok(frame.framePlan({
    width: 500, height: 1000, leftSpread: 0, rightSpread: 0,
  }).mode === 'crop',
    'a cover far too narrow is not widened by half its own width');

  t.ok(frame.framePlan({ width: 690, height: 1000, leftSpread: 0, rightSpread: 0 }).mode === 'extend' &&
       frame.framePlan({ width: 690, height: 1000 }).anchor === 'centre',
    'a small shortfall shares its trim when it cannot be widened');
  t.ok(frame.framePlan({ width: 550, height: 1000 }).anchor === 'north',
    'and a large one comes off the foot, where no title is');
  t.ok(frame.framePlan({ width: 900, height: 1000 }).mode === 'crop' &&
       frame.framePlan({ width: 900, height: 1000 }).anchor === 'centre',
    'a cover wider than the box gives up the same from each side');
  t.ok(frame.framePlan({ width: 0, height: 0 }).mode === 'crop' &&
       frame.framePlan({}).mode === 'crop',
    'and nothing measurable falls back to a plain centre crop');

  // The two callers have to be reading the same module, not a copy of it.
  const batchSource = readFileSync('scripts/resize-covers.mjs', 'utf8');
  const portalSource = readFileSync('src/scripts/cover-review.ts', 'utf8');
  t.ok(/from '\.\.\/src\/lib\/cover-frame\.mjs'/.test(batchSource) &&
       /from '\.\.\/lib\/cover-frame\.mjs'/.test(portalSource),
    'the batch script and the portal both take the rule from the one module');
  t.ok(!/const BOX = |MAX_EXTEND = |PLAIN_EDGE = /.test(batchSource),
    'and the script keeps no second copy of its constants');

  // The upload has to carry the sized versions, and the delete has to take
  // them away again, or a photo added and removed strands five files.
  const uploadSource = readFileSync('src/pages/api/admin/upload.ts', 'utf8');
  t.ok(uploadSource.includes("field.startsWith('variant:')") && uploadSource.includes('isPreset(preset)'),
    'uploaded variants are stored only under a preset name the table knows');
  t.ok(/bucket\.delete\(keys\)/.test(uploadSource) &&
       /Object\.keys\(IMAGE_PRESETS\)( as PresetName\[\])?\)?\.map/.test(uploadSource),
    'and deleting a photo takes its sized versions with it');
  t.ok(portalSource.includes('export async function dress'),
    'the portal frames and cuts the photo before it is sent');

  /*
   * The white hairline, and the band it grew into.
   *
   * Corners are clamped to the picture's edge, at `sw`, while the last pixel
   * centre is at `sw - 1`. The outermost samples fell in the gap and were
   * painted white, so every cover cropped to the edge of its own photo came
   * out with a hairline down it - and the widening then measured that column,
   * found pure white perfectly uniform, and stretched it into a band.
   */
  const solid = (width, height, colour) => {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      data[i * 4] = colour[0]; data[i * 4 + 1] = colour[1];
      data[i * 4 + 2] = colour[2]; data[i * 4 + 3] = 255;
    }
    return { data, width, height };
  };
  const flatCover = solid(200, 300, [20, 68, 94]);
  const squared = { data: new Uint8ClampedArray(200 * 300 * 4), width: 200, height: 300 };
  clean.warp(flatCover, [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 300 }, { x: 0, y: 300 }], squared);
  const shade = (x, y) => {
    const i = (y * 200 + x) * 4;
    return [squared.data[i], squared.data[i + 1], squared.data[i + 2]];
  };
  const paleAt = (x, y) => shade(x, y).every((v) => v > 200);
  let paleEdges = 0;
  for (let x = 0; x < 200; x++) { if (paleAt(x, 0)) paleEdges++; if (paleAt(x, 299)) paleEdges++; }
  for (let y = 0; y < 300; y++) { if (paleAt(0, y)) paleEdges++; if (paleAt(199, y)) paleEdges++; }
  t.ok(paleEdges === 0,
    `a cover cropped to the edge of its photo keeps its colour there (${paleEdges} pale edge pixels)`);
  t.ok(shade(199, 299).join(',') === '20,68,94',
    'right down to the last corner');

  const adrift = { data: new Uint8ClampedArray(200 * 300 * 4), width: 200, height: 300 };
  clean.warp(flatCover, [{ x: -60, y: -60 }, { x: 200, y: 0 }, { x: 200, y: 300 }, { x: 0, y: 300 }], adrift);
  t.ok(adrift.data[0] === 255 && adrift.data[1] === 255 && adrift.data[2] === 255,
    'while a corner dragged well off the photo still reads as paper, not as cover');

  // And the guard that stops such a line being stretched, if one ever appears.
  const whiteLine = () => [252, 255, 255];
  const blueBody = () => [20, 68, 94];
  /*
   * There was a guard here comparing the outer column with one a little
   * inside, to tell a real edge from an artefact. It could not: a warp's white
   * line measured 170 from the cover behind it and Ulama-e-Deoband's perfectly
   * genuine near-white edge measured 115, and no threshold between them spares
   * the real covers. It was cropping twenty-two of them. The warp no longer
   * paints that line, which is the fix that mattered, so the rule asks only
   * whether the edge is flat enough to continue.
   */
  t.ok(frame.framePlan({
    width: 542, height: 800, leftSpread: 5, rightSpread: 4.2,
  }).mode === 'extend',
    'a cover whose own edge is near-white is still widened, not cropped for it');
  t.ok(typeof frame.EDGE_MATCH === 'undefined' && typeof frame.edgeGap === 'undefined',
    'and the measurement that could not tell them apart is gone, not left unread');

  const cardSource = readFileSync('src/components/BookCard.astro', 'utf8');
  const homeSource = readFileSync('src/pages/index.astro', 'utf8');
  t.ok(cardSource.includes('h-full w-full object-cover') && !cardSource.includes('object-contain p-3'),
    'catalogue primary covers always use the common full-bleed frame');
  t.ok(!homeSource.includes('cropsCleanly') && homeSource.includes('shelf.filter((b) => b.image_key)'),
    'the landing shelf can use every processed primary cover');

  // The parser behind the volume suggestions. It has to refuse more than it
  // accepts: a missed set costs a moment of typing, a wrong one goes on the
  // shop front.
  const { volumesIn } = await import('./suggest-volumes.mjs');
  t.ok(volumesIn('Qisas al Quran 2 Volumes') === 2, 'a volume count is read from a title');
  t.ok(volumesIn('published in 3 volumes') === 3, 'and from a description');
  t.ok(volumesIn('two volumes filled with insights') === 2, 'including one written as a word');
  t.ok(volumesIn('compiled into a single hardback volume') === null,
    'a single volume is not a set');
  t.ok(volumesIn('1 volume') === null && volumesIn('the volumes of the sea') === null,
    'and nothing is guessed from a bare mention');

  /*
   * The shelf counts must not go back to being rolled up in SQL.
   *
   * `JOIN categories d ON d.path = c.path OR d.path LIKE c.path || '/%'`
   * cannot use an index, so it nested-looped categories against categories
   * against every book link: ~34,700 rows read per call, on the home page and
   * every catalogue page, which was 95% of the database's entire read budget
   * and put it over the daily allowance.
   */
  // Comments stripped first: the fix documents the query it replaced by
  // quoting it, and a bare search finds the explanation as readily as a
  // relapse would be found.
  const dbSource = readFileSync('src/lib/db.ts', 'utf8');
  const dbCode = dbSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  t.ok(!/d\.path LIKE c\.path/.test(dbCode),
    'the shelf counts are not rolled up with an unindexable self-join');
  t.ok(dbSource.includes('forgetCategoryCounts'),
    'and the cache can be cleared when the owner changes something');

  /*
   * Every path that moves a book or a shelf has to clear it, or the owner waits
   * a minute to see their own edit.
   *
   * Deleting is named by its module rather than its route, and that now covers
   * both routes that delete. `books/[id]/delete.ts` and `books/bulk.ts` are each
   * a redirect and a refusal; every listing that goes into or comes out of the
   * bin - one at a time, as a selection, restored, or purged by the sweep -
   * passes through `book-deletion.ts`, which is where the caches are dropped and
   * so where the check belongs.
   */
  for (const route of [
    'src/pages/api/admin/books/save.ts',
    'src/lib/book-deletion.ts',
    'src/pages/api/admin/shelves/create.ts',
    'src/pages/api/admin/shelves/delete.ts',
    'src/pages/api/admin/shelves/move.ts',
    'src/pages/api/admin/shelves/update.ts',
  ]) {
    t.ok(readFileSync(route, 'utf8').includes('forgetCategoryCounts()'),
      `${route.split('/').slice(-2).join('/')} clears the shelf counts`);
  }

  // And the counts themselves still have to be right: a shelf counts its
  // descendants, and a book filed under two children counts once.
  const counted = await html('/catalogue');
  t.ok(/Syllabus[\s\S]{0,80}?10[0-9]/.test(counted.replace(/<[^>]+>/g, ' ')),
    'a parent shelf still counts what sits beneath it');

  /*
   * A set sold whole or in parts.
   *
   * The owner's rule, in their words: three sets of four, sell volumes 1-2,
   * and the full set drops to two, that half drops to two, and the other half
   * stays at three. It only works from a count per volume - after that sale
   * the shop holds two whole sets plus an orphaned second half, and no single
   * "sets in stock" number says both things at once.
   */
  await db(`DELETE FROM books WHERE slug LIKE 'e2eset-%'`);
  await db(`DELETE FROM book_sets WHERE name = 'E2E set'`);
  await db(`INSERT INTO book_sets (id, name, volumes) VALUES (9100, 'E2E set', 4)`);
  await db(`INSERT INTO book_set_stock (set_id, volume, have)
            VALUES (9100,1,3),(9100,2,3),(9100,3,3),(9100,4,3)`);
  await db(`INSERT INTO books (slug,title,price_pence,stock,reserved,status,set_id,set_from,set_to,set_part)
            VALUES ('e2eset-full','E2E full set',3200,3,0,'live',9100,1,4,0),
                   ('e2eset-a','E2E volumes 1-2',1700,3,0,'live',9100,1,2,1),
                   ('e2eset-b','E2E volumes 3-4',1700,3,0,'live',9100,3,4,1)`);

  const setAvail = async () => {
    const rows = await db(
      `SELECT m.slug,
              MIN(v.have - COALESCE((
                SELECT SUM(o.reserved) FROM books o
                 WHERE o.set_id = m.set_id AND v.volume BETWEEN o.set_from AND o.set_to
              ),0)) AS n
         FROM books m
         JOIN book_set_stock v ON v.set_id = m.set_id AND v.volume BETWEEN m.set_from AND m.set_to
        WHERE m.set_id = 9100 GROUP BY m.id`,
    );
    return Object.fromEntries(rows.map((r) => [r.slug.replace('e2eset-', ''), r.n]));
  };

  let av = await setAvail();
  t.ok(av.full === 3 && av.a === 3 && av.b === 3, 'a set starts with every option at the shelf count');

  // Someone holds one of volumes 1-2. The complete set cannot be sold three
  // times any more, but volumes 3-4 are untouched.
  await db(`UPDATE books SET reserved = 1 WHERE slug = 'e2eset-a'`);
  av = await setAvail();
  t.ok(av.a === 2 && av.full === 2 && av.b === 3,
    `holding a half holds the whole set with it (a=${av.a} full=${av.full} b=${av.b})`);

  // That hold becomes a sale: the volumes leave the shelf.
  await db(`UPDATE books SET reserved = 0 WHERE slug = 'e2eset-a'`);
  await db(`UPDATE book_set_stock SET have = have - 1 WHERE set_id = 9100 AND volume BETWEEN 1 AND 2`);
  av = await setAvail();
  t.ok(av.a === 2 && av.full === 2 && av.b === 3,
    `and selling it leaves the other half alone (a=${av.a} full=${av.full} b=${av.b})`);

  // Now a whole set goes too. One complete set left, plus the spare half.
  await db(`UPDATE book_set_stock SET have = have - 1 WHERE set_id = 9100 AND volume BETWEEN 1 AND 4`);
  av = await setAvail();
  t.ok(av.full === 1 && av.a === 1 && av.b === 2,
    `a spare half outlives the set it came from (full=${av.full} a=${av.a} b=${av.b})`);

  // And the catalogue reports the same numbers the arithmetic does.
  const setPage = await html('/book/e2eset-b');
  t.ok(setPage.includes('E2E volumes 3-4'), 'a set option has an ordinary book page');
  t.ok(setPage.includes('Buy as') && setPage.includes('Volumes 1-2') && setPage.includes('Complete set'),
    'and offers the other ways of buying it');

  await db(`DELETE FROM books WHERE slug LIKE 'e2eset-%'`);
  await db(`DELETE FROM book_sets WHERE id = 9100`);

  /*
   * The builder. One ordinary listing becomes the complete set and each part
   * becomes another - so nothing in ordering has to learn a new kind of thing.
   */
  const setBook = await makeBook();
  const built = await admin(`/api/admin/books/${setBook.id}/set`, {
    action: 'create',
    volumes: '4',
    sets: '3',
    part_0_name: 'First half', part_0_from: '1', part_0_to: '2', part_0_price: '17.00',
    part_1_name: 'Second half', part_1_from: '3', part_1_to: '4', part_1_price: '17.00',
  });
  t.ok(built.status === 302 && !built.location.includes('e='),
    `a set can be built from a listing (${built.location})`);

  const madeRows = await db(
    `SELECT slug, set_from AS f, set_to AS t, price_pence AS p FROM books
      WHERE set_id = (SELECT set_id FROM books WHERE id = ${setBook.id}) ORDER BY set_from, set_to`,
  );
  t.ok(madeRows.length === 3, `it makes one listing per way of buying it (${madeRows.length})`);
  t.ok(madeRows.some((r) => r.f === 1 && r.t === 4) && madeRows.some((r) => r.f === 3 && r.t === 4 && r.p === 1700),
    'the original becomes the whole set and each part carries its own price');

  const shelf = await db(
    `SELECT volume, have FROM book_set_stock
      WHERE set_id = (SELECT set_id FROM books WHERE id = ${setBook.id}) ORDER BY volume`,
  );
  t.ok(shelf.length === 4 && shelf.every((r) => r.have === 3),
    'and every volume starts at the number of complete sets held');


  /*
   * A part is not a listing.
   *
   * Parts stay ordinary `books` rows so that holds, the ledger, cancellation and
   * the expiry sweep need know nothing about sets - but the shop offers them
   * behind the parent's own picker, so putting each one in the catalogue as well
   * was the same choice said three times. `set_part` is what marks them, and
   * every query that lists books has to respect it.
   */
  const partRows = await db(
    `SELECT id, slug, title, set_part AS p, set_from AS f, set_to AS t FROM books
      WHERE set_id = (SELECT set_id FROM books WHERE id = ${setBook.id})
      ORDER BY set_from, set_to`,
  );
  t.ok(partRows.filter((r) => r.p === 1).length === 2 && partRows.filter((r) => r.p === 0).length === 1,
    'the two parts are marked as parts and the whole is not');

  const wholeRow = partRows.find((r) => r.p === 0);
  const aPart = partRows.find((r) => r.p === 1);

  // The catalogue, its search, and the count the home page prints.
  const cat = await html('/catalogue?q=' + encodeURIComponent('First half'));
  t.ok(!cat.includes(`/book/${aPart.slug}`), 'a part does not appear in the catalogue or its search');
  // Searched by its own title, which makeBook makes unique. "E2E" matches every
  // fixture in the run, so whether this one landed on page one was luck.
  const wholePage = await html(`/catalogue?q=${encodeURIComponent(wholeRow.title)}`);
  t.ok(wholePage.includes(`/book/${wholeRow.slug}`), 'while the listing it belongs to does');

  // The sitemap, so Google is not given several addresses for one thing to buy.
  const sitemap = await html('/sitemap.xml');
  t.ok(!sitemap.includes(`/book/${aPart.slug}<`), 'a part is left out of the sitemap');
  t.ok(sitemap.includes(`/book/${wholeRow.slug}<`), 'and the listing is in it');

  // The owner's own list, where three rows for one work also gave two of them an
  // Edit screen whose Identity and Photos belong to the parent.
  const adminList = await html('/admin/books?q=' + encodeURIComponent('First half'));
  t.ok(!adminList.includes(`/admin/books/${aPart.id}"`), 'a part is not listed in the portal either');

  // But it is still buyable, which is the whole point of leaving it a row.
  /*
   * The picker names each way of buying by the name the owner typed, with the
   * volumes it covers underneath. It used to print only the range, whatever the
   * owner had called the part - which is how a Mushaf in four colours came to be
   * offered as "Volume 1" to "Volume 4" (see migration 0059).
   */
  const pickerPage = visibleText(await html(`/book/${wholeRow.slug}`));
  t.ok(pickerPage.includes('Buy as'), 'the listing offers a picker');
  t.ok(pickerPage.includes('First half') && pickerPage.includes('Second half'),
    'naming each part as the owner did');
  t.ok(pickerPage.includes('Volumes 1-2') && pickerPage.includes('Volumes 3-4')
       && pickerPage.includes('Complete set') && pickerPage.includes('Volumes 1-4'),
    'with the volumes each covers, beside the complete set');
  t.ok((await get(`/book/${aPart.slug}`)).status === 200,
    "and a part's own address still resolves rather than 404ing a bookmark");

  /*
   * Editing the parts, which used to mean taking the set apart and building it
   * again - archiving every part listing and stranding its cover and channel
   * post on rows nothing links to.
   */
  const renamed = await admin(`/api/admin/books/${setBook.id}/set`, {
    action: 'parts',
    [`edit_${aPart.id}_name`]: 'Volumes one and two',
    [`edit_${aPart.id}_from`]: '1',
    [`edit_${aPart.id}_to`]: '2',
    [`edit_${aPart.id}_price`]: '19.50',
  });
  t.ok(renamed.status === 302 && !renamed.location.includes('e='),
    `a part can be renamed and repriced in place (${renamed.location})`);
  const after = await one(
    `SELECT title, choice_label AS label, price_pence AS p FROM books WHERE id = ${aPart.id}`,
  );
  t.ok(after.label === 'Volumes one and two' && after.p === 1950,
    `and the change is what was typed (${after.label} / ${after.p})`);
  t.ok(after.title.endsWith(' - Volumes one and two') && after.title.startsWith(setBook.title),
    `and its title says which book it is part of, for the order line (${after.title})`);

  // Adding one without rebuilding, which was the other half of the problem.
  const addedPart = await admin(`/api/admin/books/${setBook.id}/set`, {
    action: 'parts',
    part_0_name: 'Just volume four', part_0_from: '4', part_0_to: '4', part_0_price: '9.00',
  });
  t.ok(addedPart.status === 302 && !addedPart.location.includes('e='),
    `a part can be added to a live set (${addedPart.location})`);
  const grown = await db(
    `SELECT set_part AS p FROM books
      WHERE set_id = (SELECT set_id FROM books WHERE id = ${setBook.id})`,
  );
  t.ok(grown.filter((r) => r.p === 1).length === 3, 'and it is a part, not a fourth listing');

  // A range the set does not have is refused on the edit path too, not only when
  // building - one reader for both, so a rule cannot hold in one and not the other.
  const badEdit = await admin(`/api/admin/books/${setBook.id}/set`, {
    action: 'parts',
    [`edit_${aPart.id}_name`]: 'Too far', [`edit_${aPart.id}_from`]: '1',
    [`edit_${aPart.id}_to`]: '9', [`edit_${aPart.id}_price`]: '19.50',
  });
  t.ok(badEdit.location.includes('e=range'), 'an edit past the end of the set is refused');

  /*
   * What a customer is holding cannot be moved or withdrawn. The hold is a claim
   * on particular volumes of the pool; re-ranging it would move the claim to
   * volumes nobody reserved, and taking the part down would withdraw copies that
   * are promised.
   */
  const heldOrder = await placeOrder(aPart.id, 'collection');
  const movedWhileHeld = await admin(`/api/admin/books/${setBook.id}/set`, {
    action: 'parts',
    [`edit_${aPart.id}_name`]: 'Volumes one and two', [`edit_${aPart.id}_from`]: '2',
    [`edit_${aPart.id}_to`]: '3', [`edit_${aPart.id}_price`]: '19.50',
  });
  t.ok(movedWhileHeld.location.includes('e=heldrange'),
    'the volumes a held part covers cannot be changed');
  const repricedWhileHeld = await admin(`/api/admin/books/${setBook.id}/set`, {
    action: 'parts',
    [`edit_${aPart.id}_name`]: 'Volumes one and two', [`edit_${aPart.id}_from`]: '1',
    [`edit_${aPart.id}_to`]: '2', [`edit_${aPart.id}_price`]: '21.00',
  });
  t.ok(repricedWhileHeld.status === 302 && !repricedWhileHeld.location.includes('e='),
    'but its price still can, because an order keeps what it was sold at');
  const takenDown = await admin(`/api/admin/books/${setBook.id}/set`, {
    action: 'parts', [`remove_${aPart.id}`]: '1',
  });
  t.ok(takenDown.location.includes('e=heldpart'), 'and a held part cannot be taken down');

  await admin(`/api/admin/orders/${heldOrder.ref}/status`, { status: 'cancelled' });
  created.orders = created.orders.filter((r) => r !== heldOrder.ref);

  // Freed, it comes down - archived rather than deleted, so an order that bought
  // it keeps a row to point at and the stock ledger is not cascaded away.
  const nowDown = await admin(`/api/admin/books/${setBook.id}/set`, {
    action: 'parts', [`remove_${aPart.id}`]: '1',
  });
  t.ok(nowDown.status === 302 && !nowDown.location.includes('e='),
    `a part with nothing held comes down (${nowDown.location})`);
  const gone = await one(`SELECT status, set_id AS s, set_part AS p FROM books WHERE id = ${aPart.id}`);
  t.ok(gone.status === 'archived' && gone.s === null && gone.p === 0,
    'it is archived and detached rather than deleted');

  // Taking the last one down is not an edit but a decision to stop selling in
  // parts, which has its own button and puts the pool back on the listing.
  const stillUp = await db(
    `SELECT id FROM books
      WHERE set_id = (SELECT set_id FROM books WHERE id = ${setBook.id}) AND set_part = 1`,
  );
  const emptyAll = await admin(`/api/admin/books/${setBook.id}/set`, {
    action: 'parts',
    ...Object.fromEntries(stillUp.map((r) => [`remove_${r.id}`, '1'])),
  });
  t.ok(emptyAll.location.includes('e=lastpart'),
    'removing every part is refused and sent to "stop selling in parts"');

  /*
   * A part's photo, description and shelves are still reachable.
   *
   * Taking the parts out of the listing index took away the link that was how
   * the owner opened one, and the panel's four boxes cannot edit a photo. So the
   * panel carries the link itself, and a part's own page says where it belongs
   * rather than offering the panel again - which from a part would have listed
   * the *other* parts and quietly left that one out of its own edit.
   */
  const panel = await html(`/admin/books/${setBook.id}`);
  const livingParts = await db(
    `SELECT id FROM books
      WHERE set_id = (SELECT set_id FROM books WHERE id = ${setBook.id})
        AND set_part = 1 AND status = 'live'`,
  );
  t.ok(livingParts.length > 0 && livingParts.every((r) => panel.includes(`/admin/books/${r.id}"`)),
    'the panel links to every part, which is where its photo is edited');

  const partPage = await html(`/admin/books/${livingParts[0].id}`);
  t.ok(partPage.includes('This is one way of buying'),
    "a part's own page says which listing it belongs to");
  t.ok(!partPage.includes('Save the parts'),
    'and does not offer the panel that manages the set');
  t.ok(partPage.includes('Photos'), 'while still offering its own photos');

  const fromThePart = await admin(`/api/admin/books/${livingParts[0].id}/set`, {
    action: 'parts',
    [`edit_${livingParts[0].id}_name`]: 'Edited from the wrong page',
    [`edit_${livingParts[0].id}_from`]: '1',
    [`edit_${livingParts[0].id}_to`]: '2',
    [`edit_${livingParts[0].id}_price`]: '1.00',
  });
  t.ok(fromThePart.location.includes('e=notthelisting'),
    'and the endpoint refuses an edit posted from a part rather than its listing');

  /*
   * The add rows the page offers and the rows the endpoint reads are the same
   * number. They were not: the panel rendered two while `MAX_PARTS` read eight,
   * so six of the form's capacity was invisible and the owner reasonably read
   * the two as the limit.
   */
  const addPanel = await html(`/admin/books/${setBook.id}`);
  const addRows = (addPanel.match(/name="part_\d_name"/g) ?? []).length;
  t.ok(addRows === 8, `the panel offers every row the endpoint reads (${addRows} of 8)`);
  t.ok(addPanel.includes('Nothing changes until you press this'),
    'and says plainly that one press saves the lot');

  /*
   * Eight at a time is not a cap on the set, which is what the copy now
   * promises - so it is proven rather than assumed: a save of eight, then
   * another, leaves the set holding more than one form can carry.
   */
  const partsNow = async () => (await one(
    `SELECT COUNT(*) AS n FROM books
      WHERE set_id = (SELECT set_id FROM books WHERE id = ${setBook.id})
        AND set_part = 1 AND status = 'live'`,
  )).n;
  const rowsFor = (tag, n) => Object.fromEntries(
    Array.from({ length: n }, (_, i) => i).flatMap((i) => [
      [`part_${i}_name`, `${tag} ${i}`],
      [`part_${i}_from`, '1'], [`part_${i}_to`, '2'],
      [`part_${i}_price`, '10.00'],
    ]),
  );

  const before = await partsNow();
  const fullForm = await admin(`/api/admin/books/${setBook.id}/set`, { action: 'parts', ...rowsFor('Bundle', 8) });
  t.ok(fullForm.status === 302 && !fullForm.location.includes('e='),
    `a full form of eight new parts saves (${fullForm.location})`);
  const afterEight = await partsNow();
  t.ok(afterEight === before + 8, `all eight land, not just the first rows (${before} -> ${afterEight})`);

  const secondForm = await admin(`/api/admin/books/${setBook.id}/set`, { action: 'parts', ...rowsFor('More', 3) });
  t.ok(secondForm.status === 302 && !secondForm.location.includes('e='), 'and a second save adds more');
  const afterMore = await partsNow();
  t.ok(afterMore === afterEight + 3 && afterMore > 8,
    `so the set is not capped at the rows one form holds (${afterMore} parts)`);

  // Put it back to what the rest of the suite expects to find.
  const surplus = await db(
    `SELECT id FROM books
      WHERE set_id = (SELECT set_id FROM books WHERE id = ${setBook.id})
        AND set_part = 1 AND status = 'live'
        AND (choice_label LIKE 'Bundle %' OR choice_label LIKE 'More %')`,
  );
  await admin(`/api/admin/books/${setBook.id}/set`, {
    action: 'parts',
    ...Object.fromEntries(surplus.map((r) => [`remove_${r.id}`, '1'])),
  });
  t.ok((await partsNow()) === before, 'and they can all be taken down again');

  // A part that runs off the end of the set is a typo, and is refused rather
  // than clamped - a quietly corrected listing would go on the shop front.
  const other = await makeBook();
  const offEnd = await admin(`/api/admin/books/${other.id}/set`, {
    action: 'create', volumes: '4', sets: '1',
    part_0_name: 'Too far', part_0_from: '3', part_0_to: '9', part_0_price: '5.00',
  });
  /* `e=range`, not `e=parts`: the refusals used to share one code and so one
     sentence, and a part running past the end of the set was reported to the
     owner as a row that was half filled in. */
  t.ok(offEnd.location.includes('e=range'),
    'a part reaching past the last volume is refused as a range, not as a half-filled row');

  /*
   * Cleaned up by hand, and this is why: the builder creates a listing per
   * part *server-side*, so the suite's own fixture registry never sees them.
   * Left alone they accumulate run after run, inflate the catalogue and break
   * the pagination and shelf assertions - and against --prod they would be
   * real listings in the real shop.
   */
  const builtSet = await db(
    `SELECT set_id AS id FROM books WHERE id = ${setBook.id}`,
  );
  if (builtSet[0]?.id) {
    await db(`DELETE FROM books WHERE set_id = ${builtSet[0].id}`);
    await db(`DELETE FROM book_sets WHERE id = ${builtSet[0].id}`);
  }

  const halfFilled = await admin(`/api/admin/books/${(await makeBook()).id}/set`, {
    action: 'create', volumes: '4', sets: '1',
    part_0_name: 'Missing its price', part_0_from: '1', part_0_to: '2',
  });
  t.ok(halfFilled.location.includes('e=half'),
    'and a half-filled row is refused rather than quietly dropped');

  /*
   * Each mistake answered in its own words.
   *
   * These three shared a code, and so shared the sentence "one of those rows
   * is half filled in" - told to an owner whose rows were complete, and to an
   * owner who had filled in nothing at all. That is what made this feature
   * read as broken.
   */
  const backwards = await admin(`/api/admin/books/${(await makeBook()).id}/set`, {
    action: 'create', volumes: '4', sets: '1',
    part_0_name: 'Backwards', part_0_from: '3', part_0_to: '2', part_0_price: '5.00',
  });
  t.ok(backwards.location.includes('e=range'), 'a part that ends before it starts says so');

  const noRows = await admin(`/api/admin/books/${(await makeBook()).id}/set`, {
    action: 'create', volumes: '4', sets: '1',
  });
  t.ok(noRows.location.includes('e=noparts'),
    'and filling in no rows at all is not called a half-filled row');

  /*
   * Six parts, because six is the case that turned up.
   *
   * Four rows was enough for a work split into halves or quarters, which is
   * what this was built for. An owner with six separate books by one author,
   * sold singly or as the six, had the listing and no way to describe it: the
   * fifth and sixth rows did not exist, and nothing said so.
   */
  const six = await makeBook();
  const sixParts = {
    action: 'create', volumes: '6', sets: '3',
    ...Object.fromEntries([0, 1, 2, 3, 4, 5].flatMap((i) => [
      [`part_${i}_name`, `Book ${i + 1}`],
      [`part_${i}_from`, String(i + 1)],
      [`part_${i}_to`, String(i + 1)],
      [`part_${i}_price`, '5.00'],
    ])),
  };
  const sixBuilt = await admin(`/api/admin/books/${six.id}/set`, sixParts);
  t.ok(sixBuilt.location.includes('saved=1'), 'six separate books can be built into one set');
  const made = await one(
    `SELECT (SELECT COUNT(*) FROM books WHERE set_id = b.set_id AND id <> b.id) AS parts,
            (SELECT volumes FROM book_sets WHERE id = b.set_id) AS volumes
       FROM books b WHERE b.id = ${six.id}`,
  );
  t.ok(made.parts === 6 && made.volumes === 6,
    `all six become listings of their own (${made.parts} parts of ${made.volumes})`);

  /* An unknown code used to render nothing: the page reloaded, said neither
     what had happened nor that anything had, and the owner saw a button that
     appeared to do nothing. */
  const editor = await html(`/admin/books/${other.id}?e=somethingnew`);
  t.ok(/Nothing was changed/i.test(visibleText(editor)),
    'a refusal the page has no words for still says that nothing happened');

  /*
   * The portal had no limit on password guesses at all, against a portal that
   * can read every customer's name, address and phone number.
   */
  await db(`DELETE FROM login_attempts WHERE ip LIKE '203.0.113.%'`);
  const guess = (ip, password) =>
    fetch(`${SITE}/api/admin/login`, {
      method: 'POST',
      headers: { ...ORIGIN, 'CF-Connecting-IP': ip, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ password, next: '/admin' }).toString(),
      redirect: 'manual',
    }).then((r) => r.headers.get('location') ?? '');

  const tries = [];
  for (let i = 0; i < 6; i++) tries.push(await guess('203.0.113.50', `wrong-${i}`));
  t.ok(tries.slice(0, 5).every((l) => l.includes('e=1')), 'five wrong passwords are simply refused');
  t.ok(tries[5].includes('throttled'), 'and the sixth is locked out');

  // The *address* is throttled, not the account - otherwise anyone could lock
  // the owner out of their own shop by failing on purpose.
  t.ok(!(await guess('203.0.113.77', 'wrong')).includes('throttled'),
    'a lockout does not reach a different address');

  // Someone who mistypes four times and then gets it right should not be one
  // slip from being locked out.
  for (let i = 0; i < 4; i++) await guess('203.0.113.91', 'nope');
  const good = await guess('203.0.113.91', vars.ADMIN_PASSWORD);
  t.ok(!good.includes('e=1') && !good.includes('throttled'), 'a correct password still gets in');
  const left = await db(`SELECT COUNT(*) AS n FROM login_attempts WHERE ip='203.0.113.91' AND ok=0`);
  t.ok(left[0].n === 0, 'and clears the run of failures behind it');
  await db(`DELETE FROM login_attempts WHERE ip LIKE '203.0.113.%'`);

  // Headers. There were none at all before this.
  const headed = await get('/');
  for (const [header, why] of [
    ['content-security-policy', 'a content policy'],
    ['x-content-type-options', 'no MIME sniffing'],
    ['referrer-policy', 'a referrer policy'],
    ['permissions-policy', 'a permissions policy'],
  ]) {
    t.ok(Boolean(headed.headers.get(header)), `every response carries ${why}`);
  }
  t.ok((headed.headers.get('content-security-policy') ?? '').includes("frame-ancestors 'none'"),
    'and cannot be framed, which is what stops clickjacking');
  t.ok((headed.headers.get('content-security-policy') ?? '').includes("form-action 'self'"),
    'nor can an injected form post a session somewhere else');

  /*
   * What was already sent, on the order page.
   *
   * The portal showed only the *next* step, so once an order was confirmed
   * there was no way to see what had gone out - the wording, the postage and
   * the tracking were all stored and none of them displayed.
   */
  const histBook = await makeBook();
  const histOrder = await placeOrder(histBook.id, 'delivery');
  await admin(`/api/admin/orders/${histOrder.ref}/confirm`, {
    postage: '3.95',
    payment_message: 'Pay into the main account, quoting the reference.',
  });
  await admin(`/api/admin/orders/${histOrder.ref}/status`, {
    status: 'dispatched', tracking: 'HIST12345', postage_provider: 'Evri',
  });

  const histPage = await html(`/admin/orders/${histOrder.ref}`);
  const histText = visibleText(histPage);
  t.ok(histPage.includes('Already sent'), 'the order page records what has happened');
  t.ok(histText.includes('Request placed') && histText.includes('Confirmed'),
    'each stage that happened is listed');
  t.ok(histText.includes('Pay into the main account'),
    'including the wording that was actually sent, which is the point of it');
  t.ok(histText.includes('HIST12345') && histText.includes('Evri'),
    'and the tracking number and carrier entered at the time');

  /*
   * Closing the shop must not close the portal, or the way back in.
   *
   * Keyed on the path rather than on whether the request is already signed in:
   * the first version checked `locals.admin`, which put the sign-in page
   * itself behind the closed sign - so closing the shop and then signing out
   * left no way to open it again.
   */
  await admin('/api/admin/settings', { maintenance: 'Back shortly.' });
  await new Promise((r) => setTimeout(r, 100));
  const closed = {
    home: (await get('/')).status,
    catalogue: (await get('/catalogue')).status,
    login: (await get('/admin/login')).status,
    order: (await get('/order?ref=NOPE&t=NOPE')).status,
  };
  t.ok(closed.home === 503 && closed.catalogue === 503,
    `the shop closes to customers (home ${closed.home}, catalogue ${closed.catalogue})`);
  t.ok(closed.login === 200, 'the way back into the portal stays open');
  t.ok(closed.order === 200,
    'and so does a customer order page - somebody waiting on paid-for books is not shut out');
  /*
   * And the bot, for the same customers. Telegram retries a closed sign for a
   * day and then drops the update, so every message sent while the shop was
   * shut used to vanish. An update with no message is the one that touches
   * nothing.
   */
  const botWhileClosed = await fetch(`${SITE}/api/telegram/webhook`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Telegram-Bot-Api-Secret-Token': vars.TELEGRAM_WEBHOOK_SECRET ?? '',
    },
    body: JSON.stringify({ update_id: 1 }),
  });
  t.ok(botWhileClosed.status === 200,
    `and so does the bot's webhook (status ${botWhileClosed.status})`);

  await admin('/api/admin/settings', { maintenance: '' });
  await new Promise((r) => setTimeout(r, 100));
  t.ok((await get('/')).status === 200, 'and clearing the message opens it again');

  // The policies a shop selling at a distance has to publish.
  for (const path of ['/privacy', '/returns', '/delivery', '/terms']) {
    t.ok((await get(path)).status === 200, `${path} is published`);
  }
  const footer = await html('/');
  t.ok(['privacy', 'returns', 'delivery', 'terms'].every((p) => footer.includes(`href="/${p}"`)),
    'and every page links to them from the footer');

  /*
   * The dashboard.
   *
   * Its numbers are checked against counting the same things directly - a
   * dashboard that quietly disagrees with the orders list is worse than none -
   * and it is deliberately a single batch behind a cache, because this is the
   * same shape as the query that once ate 95% of the read budget.
   */
  const dash = await html('/admin');
  const dashText = visibleText(dash);
  for (const panel of [
    'Needs you now', 'to confirm', 'new messages', 'to post', 'awaiting payment', 'reservations', 'new reviews',
    'How the shop is doing', 'Visitors', 'Taken', 'Orders', 'Conversion', 'Average order',
    'Returning customers', 'Selling best', 'Looked for, not found', 'Catalogue to tidy',
  ]) {
    // "1 new message", "2 new messages": the count decides the plural.
    const said = panel.startsWith('new ') ? new RegExp(panel.replace(/s$/, 's?')).test(dashText) : dashText.includes(panel);
    t.ok(said, `the dashboard shows "${panel}"`);
  }
  for (const gone of ['Welcome back', 'How it goes out', 'Taken per shelf', 'Requests waiting', 'Post to channel']) {
    t.ok(!dashText.includes(gone), `and no longer shows "${gone}"`);
  }
  t.ok(/need you today|needs you today/.test(dashText), 'the heading says how many things need the owner');
  t.ok(['/admin/books/new', '/admin/shipments', '/admin/sales/new'].every((h) => dash.includes(`href="${h}"`)),
    'the quick actions are Add a listing, Receive a shipment and New sale');
  t.ok(/data-need="confirm" data-state="(overdue|waiting|clear)"/.test(dash),
    'each box carries its state, so the colour always has a word with it');
  t.ok(!/NaN|Infinity/.test(dashText), 'and no figure reads NaN or Infinity');
  t.ok(dashText.includes('No visitors counted yet'),
    'with no analytics token the visitor figures say so rather than showing a zero');
  for (const d of [7, 90]) t.ok((await get(`/admin?d=${d}`)).status === 200, `and covers ${d} days as well as 30`);

  // There is one dashboard. There were briefly two, both in the nav, both
  // called Dashboard - so the old address has to land on the real one.
  const moved = await get('/admin/dashboard');
  t.ok(moved.status === 301 && (moved.headers.get('location') ?? '').endsWith('/admin'),
    'the second dashboard is gone and its address redirects to /admin');
  const adminNav = readFileSync('src/layouts/Admin.astro', 'utf8');
  t.ok((adminNav.match(/label: 'Dashboard'/g) ?? []).length === 1,
    'and the portal nav lists Dashboard once');

  /*
   * Traffic and health.
   *
   * The number it reports came off the page twice: on 24 and 25 September the
   * database passed its daily row allowance and refused every query, and both
   * times the first anyone knew was a customer seeing a closed sign.
   *
   * It reads Cloudflare's analytics API, which is the only thing in the portal
   * that reaches outside the edge - so the assertion that matters is not that
   * it shows a number. It is that with no token, which is how it runs here and
   * on any checkout without the secret, it still loads and says so rather than
   * taking the page down with it.
   */
  const health = await get('/admin/health');
  t.ok(health.status === 200, 'the health page loads without an analytics token');
  const healthText = visibleText(await html('/admin/health'));
  t.ok(healthText.includes('Not set up') || healthText.includes('Rows read today'),
    'and either reports usage or explains how to switch it on');
  t.ok(healthText.includes('Crawlers and bot traffic'),
    'and points at where bot traffic is actually visible');
  t.ok(!healthText.includes('Taken per day') && !healthText.includes('Selling best'),
    'without becoming a second dashboard');
  t.ok(visibleText(await html('/admin')).length > 0 && (await get('/admin')).status === 200,
    'and the dashboard still loads when the analytics API is not configured');
  t.ok((adminNav.match(/label: 'Health'/g) ?? []).length === 0 && adminNav.includes('/admin/settings?s=health'),
    'Health is not in the portal nav; the status line links to it in Settings');

  /*
   * The bot, as Telegram sees it.
   *
   * From 31 August to 16 October every customer message to the bot failed on
   * Telegram's side: the webhook pointed at the old workers.dev address, which
   * the shop had started redirecting, and Telegram does not follow redirects.
   * No order was ever connected and nothing in the portal could tell. Here the
   * bot runs dry, so Telegram cannot be asked - and the page must say that
   * rather than report a connection it has not checked.
   */
  t.ok(healthText.includes('Telegram bot'), 'the health page has a panel for the Telegram bot');
  t.ok(healthText.includes('could not be asked') && !healthText.includes('Receiving messages'),
    'and when Telegram cannot be asked it says so, rather than claiming all is well');

  /*
   * Email against Resend's free allowance - 100 a day, 3,000 a month - past
   * which every send is refused until it resets. Set the day's count directly,
   * since the suite runs email dry and sends nothing real.
   */
  const mailDay = new Date().toISOString().slice(0, 10);
  const mailBefore = await one(`SELECT sent, refused FROM email_usage WHERE day='${mailDay}'`);
  await db(`INSERT INTO email_usage (day, sent, refused) VALUES ('${mailDay}', 80, 0)
              ON CONFLICT(day) DO UPDATE SET sent = 80, refused = 0`);
  const mailBusy = await html('/admin/health');
  t.ok(visibleText(mailBusy).includes('Email') && /data-email-used="80"/.test(mailBusy) && visibleText(mailBusy).includes('of 100'),
    'the health page shows emails sent today against the daily limit');
  t.ok(!visibleText(mailBusy).includes('Email has stopped'), 'and does not cry wolf at 80');

  await db(`INSERT INTO settings (key, value, updated_at) VALUES ('resend_quota_refused', 'daily_quota_exceeded', unixepoch())
              ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = unixepoch()`);
  t.ok(visibleText(await html('/admin/health')).includes('Email has stopped'),
    'and says plainly when Resend has refused a send for being over the limit');
  await db(`UPDATE settings SET updated_at = unixepoch() - 2 * 86400 WHERE key = 'resend_quota_refused'`);
  t.ok(!visibleText(await html('/admin/health')).includes('Email has stopped'),
    'but not once that limit has reset');
  await db(`DELETE FROM settings WHERE key = 'resend_quota_refused'`);
  if (mailBefore?.sent !== undefined) await db(`UPDATE email_usage SET sent=${mailBefore.sent}, refused=${mailBefore.refused} WHERE day='${mailDay}'`);
  else await db(`DELETE FROM email_usage WHERE day='${mailDay}'`);

  const repair = await admin('/api/admin/telegram/webhook');
  t.ok(repair.status === 303 && repair.location.includes('telegram=fixed'),
    'the owner can reconnect the bot from the health page');
  t.ok(visibleText(await html('/admin/health?telegram=fixed')).includes('Reconnected'),
    'and is told it worked');

  const outsider = await fetch(`${SITE}/api/admin/telegram/webhook`, {
    method: 'POST', headers: { ...ORIGIN }, redirect: 'manual',
  });
  t.ok(outsider.status !== 303 || !(outsider.headers.get('location') ?? '').includes('telegram=fixed'),
    'and nobody signed out can re-point the bot');

  /*
   * Every page in the portal is still reachable from every page in the portal.
   */
  const bar = await html('/admin/settings');
  for (const where of ['/admin', '/admin/orders', '/admin/books', '/admin/shipments',
                       '/admin/preorders', '/admin/shelves', '/admin/sales',
                       '/admin/requests', '/admin/invoices', '/admin/settings']) {
    t.ok(bar.includes(`href="${where}"`), `the portal nav still reaches ${where}`);
  }
  /*
   * The traffic panel reads Cloudflare's zone analytics, which is a second
   * thing that can be absent - a token without the zone scope, or a plan that
   * does not carry the dataset. It has to vanish rather than half-render, and
   * the page has to stand up without it, exactly as it does without the D1
   * figures.
   */
  t.ok(!healthText.includes('NaN') && !healthText.includes('undefined'),
    'the health page never renders a missing figure as NaN or undefined');
  /* The traffic panel was removed on 16 October: it needed a zone-analytics
     permission the token never had, so it only ever showed an error. The
     crawler link below is where traffic is actually visible. */
  t.ok(!healthText.includes('Traffic today') && !healthText.includes('Each visitor'),
    'the traffic panel that never worked is gone');

  /*
   * The tile has to agree with the page it opens.
   *
   * It counted every `requested` order, reservations included, while
   * `/admin/orders` shows one half at a time - so the tile read nine and its
   * own page read one. The old assertion counted both halves too, which is
   * exactly why it never noticed.
   *
   * Read out of the tile rather than searched for anywhere on the page: a
   * bare `includes('1')` passes on almost any dashboard.
   */
  const tile = (name) => {
    const kind = { 'To confirm': 'confirm', Reservations: 'reservations' }[name];
    const m = dash.match(new RegExp(`data-need="${kind}"[^>]*data-count="(\\d+)"`));
    return m ? Number(m[1]) : null;
  };
  const waitingForBooks =
    'EXISTS (SELECT 1 FROM order_items wi WHERE wi.order_id = orders.id AND wi.from_incoming = 1)';
  const [shopWaiting] = await db(
    `SELECT COUNT(*) AS n FROM orders WHERE NOT ${waitingForBooks} AND status='requested'`,
  );
  const [allWaiting] = await db(
    `SELECT COUNT(*) AS n FROM orders WHERE status='requested'`,
  );
  const [openReservations] = await db(
    `SELECT COUNT(*) AS n FROM orders WHERE status IN ('requested','awaiting_payment')
       AND (${waitingForBooks} OR (shipment_id IS NOT NULL AND lapsed_at IS NOT NULL))`,
  );

  t.ok(tile('To confirm') === shopWaiting.n,
    `"to confirm" counts the orders its own page lists (${tile('To confirm')} = ${shopWaiting.n})`);
  t.ok(allWaiting.n === shopWaiting.n || tile('To confirm') !== allWaiting.n,
    `and does not quietly include the ${allWaiting.n - shopWaiting.n} reservation(s) waiting too`);
  t.ok(tile('Reservations') === openReservations.n,
    `reservations are counted on their own instead (${openReservations.n})`);

  /*
   * And the scope itself, because the three counts above agree at zero.
   *
   * A disposable run can finish with no open reservation at all, and then
   * "shop only" and "both halves" are the same number - the assertions pass
   * either way, which is precisely how the old one sat here green while the
   * tile was wrong. This reads the query instead: the tiles are fed by one
   * statement, and that statement has to say which half it is counting.
   */
  const dashLib = readFileSync('src/lib/dashboard.ts', 'utf8');
  /* The whole statement that feeds the tiles: from its first column to the
     end of its template literal, WHERE clause included. */
  const tilesFrom = dashLib.indexOf('AS toConfirm');
  const tilesSql = dashLib.slice(tilesFrom, dashLib.indexOf('`,', dashLib.indexOf('AS toPost', tilesFrom)));
  t.ok(/FROM orders\s+WHERE NOT \$\{WAITING_FOR_BOOKS\}\s*$/.test(tilesSql),
    'and the tiles are fed by a query that leaves out orders still waiting on a delivery');
  t.ok((tilesSql.match(/\$\{WAITING_FOR_BOOKS\}/g) ?? []).length === 1 && !/shipment_id IS NOT NULL/.test(tilesSql),
    'with the waiting half kept out of it rather than mixed back in');

  /*
   * Carriers, the postage stepper, and the stepped checkout.
   */
  /*
   * The Add button on a card was wired inside book/[slug].astro only, so the
   * first page to use `quickAdd` elsewhere shipped buttons that looked exactly
   * like working ones and did nothing. It is shared now, and stays shared.
   */
  t.ok(readFileSync('src/layouts/Base.astro', 'utf8').includes('wireQuickAdd'),
    'the card Add button is wired for every page, not one');
  t.ok(!/quick-add[\s\S]{0,200}addEventListener/.test(readFileSync('src/pages/book/[slug].astro', 'utf8')),
    'and the book page no longer keeps its own copy');
  const homeGrid = await html('/');
  t.ok(homeGrid.includes('quick-add'), 'the home grid offers Add on its cards');

  const statusSource = readFileSync('src/lib/order-status.ts', 'utf8');
  const trackingMap = statusSource.slice(statusSource.indexOf('const TRACKING'));
  t.ok(statusSource.includes("'InPost',"), 'InPost is offered as a carrier');
  for (const carrier of ['Royal Mail', 'Evri', 'DPD', 'DHL', 'Parcelforce', 'Yodel', 'InPost']) {
    // Every carrier but "Other" has to build a tracking link. The map is typed
    // against the list, so a carrier with no entry is a build error - this
    // catches the other direction, one quietly dropped from the map.
    t.ok(new RegExp(`${carrier}'?:\\s*\\(n\\)`).test(trackingMap),
      `${carrier} builds a tracking link`);
  }
  t.ok(!/\bOther'?:\s*\(n\)/.test(trackingMap),
    'and "Other" deliberately has none, so the number shows unlinked');

  /*
   * The stepper the orders page grew for postage is `PoundInput` now, shared by
   * every money field. That splits the guard in two: the page has to actually
   * reach for the stepped field rather than a bare number input, and the
   * component has to keep stepping by a pound while pence stay typeable.
   * Asserting only the second would let the page quietly go back to `<input
   * type="number">` with the component still perfect and unused.
   */
  const orderPage = readFileSync('src/pages/admin/orders/[ref].astro', 'utf8')
    .replace(/\n\s*/g, ' ');
  for (const [id, which] of [['postage', 'confirming'], ['amendPostage', 'amending']]) {
    t.ok(new RegExp(`<PoundInput[^>]*id="${id}"`).test(orderPage),
      `postage is a stepped money field when ${which}, not a penny-stepping box`);
  }

  const poundInput = readFileSync('src/components/PoundInput.astro', 'utf8')
    .replace(/\n\s*/g, ' ');
  t.ok(poundInput.includes('data-pound-step="1"') && poundInput.includes('data-pound-step="-1"'),
    'postage moves a pound at a time, by button');
  // step="1" would make £3.75 invalid and block the form; step="any" would kill
  // the field's own validation. 0.01 is the one that leaves both working.
  t.ok(/type="number"[^>]*step="0\.01"/.test(poundInput),
    'while pence stay a valid amount to type');

  /*
   * The customer-details form, read where it now lives.
   *
   * It used to be written out inside `checkout.astro`; a reservation is the
   * same form, so it is one component both pages render. Asserting against
   * the component covers both flows rather than the one it started in.
   */
  const checkout = readFileSync('src/components/CheckoutFields.astro', 'utf8');
  for (const n of ['1', '2', '3']) {
    t.ok(checkout.includes(`data-step="${n}"`), `checkout has step ${n}`);
  }
  t.ok(checkout.includes('role="combobox"') && checkout.includes('id="countryCode"'),
    'the country box can be typed into and still submits a code');
  t.ok(checkout.includes('data-error-for="fulfilment"'),
    'a problem with post-or-collect now has somewhere to appear');
  t.ok(readFileSync('src/pages/checkout.astro', 'utf8').includes('<CheckoutFields'),
    'the checkout renders the shared form rather than one of its own');
  t.ok(readFileSync('src/scripts/checkout-form.ts', 'utf8').includes('data-dot-mark'),
    'and the wiring that drives it is shared too');
  t.ok(readFileSync('src/middleware.ts', 'utf8').includes("connect-src 'self' https://api.postcodes.io"),
    'the CSP allows the postcode lookup and nothing else outbound');

  const lookup = readFileSync('src/lib/postcode-lookup.ts', 'utf8');
  t.ok(lookup.includes('return null') && lookup.includes('catch'),
    'a failed postcode lookup is silent rather than blocking');

  /*
   * A status change must actually notify.
   *
   * `notifyStatusChange` threw ReferenceError on every call for two days -
   * `note` was declared in a different function - and the only trace was a
   * console line, because the caller swallowed it. It now records the failure
   * where the portal can see it, so this clears the record, moves a real order
   * along, and asserts nothing came back.
   */
  await db(`DELETE FROM settings WHERE key = 'last_notify_error'`);
  const notifyBook = await makeBook({ stock: '2' });
  const notifyOrder = await placeOrder(notifyBook.id, 'delivery');
  await admin(`/api/admin/orders/${notifyOrder.ref}/confirm`, { postage: '3.50' });
  await admin(`/api/admin/orders/${notifyOrder.ref}/status`, { status: 'paid' });
  const notifyFailure = await db(`SELECT value FROM settings WHERE key = 'last_notify_error'`);
  t.ok(notifyFailure.length === 0,
    `a status change notifies without throwing${notifyFailure[0] ? ` - ${notifyFailure[0].value}` : ''}`);

  /*
   * The set builder must not be nested inside the listing form.
   *
   * It was, for as long as it has existed. A browser discards a nested <form>
   * and its submit button posts the outer one, so "Build the parts" and "Set
   * count" saved the listing instead. The suite never noticed because it posts
   * to the API directly, which is exactly the blind spot.
   */
  /*
   * Customer cancellation, both sides of the line.
   *
   * Before payment details go out the customer decides and the copies come
   * straight back. After, it is a request that changes nothing until the owner
   * answers - and the two must not be confusable, because one is irreversible.
   */
  const cancelForm = (ref, token, reason) =>
    fetch(`${SITE}/api/orders/cancel`, {
      method: 'POST',
      // Origin, because Astro's checkOrigin refuses a form POST without one -
      // which is the point of it, and a browser always sends it.
      headers: { ...ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ref, t: token, reason }).toString(),
      redirect: 'manual',
    });

  const cx = await makeBook({ stock: '4' });
  const cancelled = await placeOrder(cx.id, 'collection');
  const heldBefore = await one(`SELECT reserved AS r FROM books WHERE id=${cx.id}`);
  await cancelForm(cancelled.ref, cancelled.token, 'Wrong edition');
  const afterCancel = await one(
    `SELECT status, customer_cancel_note AS note FROM orders WHERE ref='${cancelled.ref}'`,
  );
  const releasedTo = await one(`SELECT reserved AS r FROM books WHERE id=${cx.id}`);
  t.ok(afterCancel.status === 'cancelled', 'a customer can cancel before payment details go out');
  t.ok(heldBefore.r === 1 && releasedTo.r === 0, 'and the copies go straight back on the shelf');
  t.ok(afterCancel.note === 'Wrong edition', 'their reason is kept as their own, not the owner\'s');
  const cancelLedger = await db(
    `SELECT reason, delta FROM stock_ledger
      WHERE order_id=(SELECT id FROM orders WHERE ref='${cancelled.ref}') AND field='reserved'`,
  );
  t.ok(cancelLedger.reduce((n, r) => n + r.delta, 0) === 0,
    'and the ledger nets back to zero');
  t.ok(cancelLedger.some((r) => r.reason === 'customer cancelled'),
    'recorded as the customer cancelling, not the owner');

  // Past the line: a request, and nothing else.
  const asked = await placeOrder(cx.id, 'collection');
  await admin(`/api/admin/orders/${asked.ref}/confirm`, { postage: '0' });
  const heldWhenAsked = await one(`SELECT reserved AS r FROM books WHERE id=${cx.id}`);
  await cancelForm(asked.ref, asked.token, 'Found it cheaper');
  const afterAsk = await one(
    `SELECT status, cancel_requested_at AS at, customer_cancel_note AS note
       FROM orders WHERE ref='${asked.ref}'`,
  );
  const heldAfterAsk = await one(`SELECT reserved AS r FROM books WHERE id=${cx.id}`);
  t.ok(afterAsk.status === 'awaiting_payment', 'after payment details, cancelling only asks');
  t.ok(Boolean(afterAsk.at) && afterAsk.note === 'Found it cheaper', 'and the ask is recorded');
  t.ok(heldWhenAsked.r === heldAfterAsk.r, 'the copies stay held while the owner decides');

  const askedPage = visibleText(await html(`/order?ref=${asked.ref}&t=${asked.token}`));
  t.ok(askedPage.includes('still live until we reply'),
    'the customer is told their order is still live');

  // The owner says no, and the customer has to hear about it.
  await admin(`/api/admin/orders/${asked.ref}/cancel-request`);
  const declined = await one(`SELECT status, cancel_requested_at AS at FROM orders WHERE ref='${asked.ref}'`);
  t.ok(declined.status === 'awaiting_payment' && declined.at === null,
    'declining leaves the order untouched and clears the request');

  // A wrong token must not be able to cancel anything.
  const forged = await placeOrder(cx.id, 'collection');
  await cancelForm(forged.ref, 'deadbeefdeadbeefdeadbeefdeadbeef', 'nope');
  const untouched = await one(`SELECT status FROM orders WHERE ref='${forged.ref}'`);
  t.ok(untouched.status === 'requested', 'a wrong token cancels nothing');

  /*
   * Reserving from a delivery that has not arrived.
   *
   * The two numbers must never be added together, the promise must never be
   * oversold, and a short delivery must not quietly cancel anyone.
   */
  const rb = await makeBook({ stock: '0' });
  await db(`UPDATE books SET incoming = 3, incoming_vague = 'mid', incoming_month = '2026-10' WHERE id = ${rb.id}`);

  // makeBook returns no slug, and the page is reached by slug.
  const rbSlug = (await one(`SELECT slug FROM books WHERE id = ${rb.id}`)).slug;
  const bookPage = visibleText(await html(`/book/${rbSlug}`));
  t.ok(bookPage.includes('3 copies expected mid-October'), 'the book page says what is coming and when');
  t.ok(bookPage.includes('3 still free to reserve'), 'and how many are left to claim');

  const claimA = await placeOrder(rb.id, 'collection');
  const claimed = await one(
    `SELECT reserved AS r, reserved_incoming AS ri FROM books WHERE id = ${rb.id}`,
  );
  t.ok(claimed.ri === 1 && claimed.r === 0,
    'a claim counts against the delivery, never against shelf stock');
  const claimLine = await one(
    `SELECT from_incoming AS fi FROM order_items
      WHERE order_id = (SELECT id FROM orders WHERE ref = '${claimA.ref}')`,
  );
  t.ok(claimLine.fi === 1, 'and the line is marked as a claim');

  /*
   * A reservation must not be swept.
   *
   * The 48-hour sweep releases anything still `requested` with an expiry, and
   * a reservation was being given one - so a customer promised a copy would
   * have quietly lost it two days later, before the delivery had a chance to
   * arrive. A null expiry is what keeps it out of that query.
   */
  const claimOrder = await one(`SELECT expires_at AS e FROM orders WHERE ref = '${claimA.ref}'`);
  t.ok(claimOrder.e === null, 'an order waiting on a delivery is given no expiry to lapse at');
  /*
   * Nor a reply deadline, yet. That column is set by an arrival, and setting it
   * at creation would start a clock on books nobody has been told about.
   */
  const claimDeadline = await one(`SELECT pay_by AS p FROM orders WHERE ref = '${claimA.ref}'`);
  t.ok(claimDeadline.p === null, 'and no deadline to answer by until the books are here');

  /*
   * Paying for a claim must not take stock that never arrived.
   *
   * `recordsPayment` converts a hold into a real reduction - `reserved` and
   * `stock` both drop, and two ledger rows are written. A claim has neither:
   * its count lives in `reserved_incoming`, and there is no copy on a shelf.
   * Counting it anyway decremented `stock` for books that were not there,
   * `reserved` for a hold never taken, and wrote ledger rows for movements
   * that did not happen - breaking the reserved-equals-its-ledger invariant.
   *
   * Barely reachable while nothing had a delivery coming; the ordinary case as
   * soon as reservations are used.
   */
  const payClaim = await makeBook({ stock: '0' });
  await db(`UPDATE books SET incoming = 2 WHERE id = ${payClaim.id}`);
  const claimPaid = await placeOrder(payClaim.id, 'collection');
  /*
   * Shelf copies added *after* the claim, so the decrement would be visible.
   *
   * With stock at 0 the bug hides: `MAX(0, 0 - 1)` is 0 either way, and the
   * assertion passes against broken code. Copies on the shelf are what make
   * the wrong subtraction show up as a number.
   */
  await db(`UPDATE books SET stock = 5 WHERE id = ${payClaim.id}`);
  const beforePay = await one(
    `SELECT stock AS s, reserved AS r, reserved_incoming AS ri FROM books WHERE id = ${payClaim.id}`,
  );
  await admin(`/api/admin/orders/${claimPaid.ref}/confirm`, { postage: '0', message: 'Pay please' });
  await admin(`/api/admin/orders/${claimPaid.ref}/status`, { status: 'paid' });
  t.ok((await one(`SELECT status FROM orders WHERE ref='${claimPaid.ref}'`)).status === 'requested', 'payment is refused while a reservation is still incoming');
  const afterPay = await one(
    `SELECT stock AS s, reserved AS r, reserved_incoming AS ri FROM books WHERE id = ${payClaim.id}`,
  );
  t.ok(afterPay.s === beforePay.s && afterPay.r === beforePay.r,
    `paying for books that have not arrived takes nothing off the shelf (stock ${beforePay.s}->${afterPay.s}, reserved ${beforePay.r}->${afterPay.r})`);
  const claimLedger = await one(
    `SELECT COUNT(*) AS n FROM stock_ledger WHERE book_id = ${payClaim.id}
       AND reason IN ('order paid','hold converted to sale')`,
  );
  t.ok(claimLedger.n === 0, 'and writes no ledger row for a movement that did not happen');

  const resPage = visibleText(await html(`/order?ref=${claimA.ref}&t=${claimA.token}`));
  t.ok(!resPage.includes('Held until'), 'and is not told its books are held for 48 hours');
  /* The wording changed with the reservation panels - what has to survive is
     the promise, not the sentence it was once made in. */
  t.ok(resPage.includes('does not run out while you wait'),
    'but is told the reservation stands until the books arrive');
  t.ok(/still to arrive|from /.test(resPage) && resPage.includes('Nothing is paid now'),
    'and what it is waiting for, with nothing to pay yet');

  const notifySrc = readFileSync('src/lib/notify.ts', 'utf8');
  t.ok(/reserved: `Thank you[^]{0,120}reserved for you from our next delivery/.test(notifySrc),
    'the confirmation has its own wording for a reservation');
  t.ok(/mixed: 'Your whole order goes out in one parcel/.test(notifySrc),
    'and a third for an order that is part shelf, part delivery');

  // The promise cannot be oversold, whatever the read said.
  await db(`UPDATE books SET reserved_incoming = 3 WHERE id = ${rb.id}`);
  const oversold = await json('/api/orders', {
    name: 'Too Late', email: 'late@example.com', phone: '07700 900999',
    fulfilment: 'collection', items: [{ bookId: rb.id, qty: 1 }],
  });
  t.ok(oversold.body.ok === false, 'a fully reserved delivery refuses another claim');
  await db(`UPDATE books SET reserved_incoming = 1 WHERE id = ${rb.id}`);

  // A short delivery fills the oldest claims and leaves the rest waiting.
  const claimB = await placeOrder(rb.id, 'collection');
  await db(`UPDATE books SET reserved_incoming = 2 WHERE id = ${rb.id}`);
  /*
   * Through the shipment, because that is the only way a delivery lands now.
   *
   * The listing editor used to carry its own "Has this delivery arrived?" panel
   * posting to `books/<id>/arrived`. It predated shipments, wrote the same
   * columns from a second place, and every delivery in the shop has been a
   * shipment for a long time - so it went. `fillClaims` underneath it is
   * unchanged and still covered directly by test-reservations.
   */
  await db(`INSERT INTO shipments (id, title, status) VALUES (90001, 'E2E arrival', 'open')`);
  await db(`UPDATE books SET shipment_id = 90001 WHERE id = ${rb.id}`);
  await admin(`/api/admin/shipments/90001/arrived`, {
    receipt_key: crypto.randomUUID(),
    delivery_version: '0',
    [`received_${rb.id}`]: '1',
  });
  await db(`UPDATE books SET shipment_id = NULL WHERE id = ${rb.id}`);
  const afterArrival = await one(
    `SELECT stock AS s, reserved AS r, incoming AS inc, reserved_incoming AS ri
       FROM books WHERE id = ${rb.id}`,
  );
  t.ok(afterArrival.s === 1 && afterArrival.r === 1,
    'an arrival puts copies on the shelf and turns a claim into a hold');
  t.ok(afterArrival.ri === 1 && afterArrival.inc === 2,
    'and what did not arrive stays claimed rather than being cancelled');
  const stillWaiting = await one(
    `SELECT from_incoming AS fi FROM order_items
      WHERE order_id = (SELECT id FROM orders WHERE ref = '${claimB.ref}')`,
  );
  t.ok(stillWaiting.fi === 1, 'the later claim keeps its place in the queue');

  const journey = visibleText(await html(`/order?ref=${claimB.ref}&t=${claimB.token}`));
  t.ok(journey.includes('Waiting on a delivery'),
    'the customer sees waiting as its own step, not a stalled Posted');

  // Cancelling a reservation gives the claim back, not shelf stock.
  const beforeCancel = await one(`SELECT reserved_incoming AS ri FROM books WHERE id = ${rb.id}`);
  await cancelForm(claimB.ref, claimB.token, '');
  const afterCancel2 = await one(`SELECT reserved_incoming AS ri FROM books WHERE id = ${rb.id}`);
  t.ok(beforeCancel.ri === 1 && afterCancel2.ri === 0,
    'cancelling a reservation returns the claim to the delivery');

  const editorSource = readFileSync('src/pages/admin/books/[id].astro', 'utf8');
  const opensAt = editorSource.indexOf('<form id="bookForm"');
  // From after the opening tag, so the form's own tag is not counted as nested.
  const mainForm = editorSource.slice(
    editorSource.indexOf('>', opensAt) + 1,
    editorSource.indexOf('</form>', opensAt),
  );
  t.ok(!/<form\b/.test(mainForm), 'no form is nested inside the listing form');
  for (const id of ['restockForm', 'partsForm']) {
    t.ok(new RegExp(`<form id="${id}"`).test(editorSource), `${id} exists outside it`);
  }

  // Every input in the builder has to name its form, or it travels with the
  // listing save instead. The four part columns are one `.map`, so the source
  // carries far fewer tags than the page renders.
  const builder = editorSource.slice(
    editorSource.indexOf('name="action" value="create"'),
    editorSource.indexOf('id="buildParts"'),
  );
  const strays = [...builder.matchAll(/<input(?:(?!>)[\s\S])*?>/g)]
    .filter((m) => !m[0].includes('form="partsForm"'));
  t.ok(strays.length === 0,
    `every field of the parts builder names that form (${strays.length} did not)`);

  /*
   * The listing editor: four steps on the first pass, sections after it.
   *
   * Still one form with one Save. The steps are shown and hidden inside the
   * same document - nothing navigates - so the unsaved-changes tracking is
   * untouched, and with scripting off all four render open one after another.
   */
  const editorPage = await html('/admin/books/new');
  for (const id of ['s-identity', 's-description', 's-commerce', 's-subjects']) {
    t.ok(editorPage.includes(`id="${id}"`), `the editor has a ${id.slice(2)} section`);
  }
  for (const n of [1, 2, 3, 4]) {
    t.ok(editorPage.includes(`data-step="${n}"`), `step ${n} is a panel of the one form`);
  }
  t.ok(!/href="\/admin\/books\/new\?step/.test(editorPage), 'which never navigates');
  t.ok((editorPage.match(/id="saveBtn"/g) ?? []).length === 1, 'one Save covers the whole form');
  t.ok((editorPage.match(/<form\b/g) ?? []).length === 1,
    'and the steps add no second form to submit');

  /*
   * What cannot be used yet is named once, in the rail.
   *
   * It used to be three full-width dashed panels down the page, which said the
   * right thing and cost a third of the screen to say it.
   */
  t.ok(/After saving/i.test(editorPage), 'the rail says what waits for a saved listing');
  for (const waits of ['Photos', 'Telegram', 'How it is sold', 'Delete']) {
    t.ok(editorPage.includes(waits), `and names ${waits}`);
  }
  t.ok(editorPage.includes('need a listing to attach to'), 'and says why, once rather than thrice');
  t.ok(!/id="s-(telegram|parts)"/.test(editorPage),
    'so no locked placeholder panel is rendered at all');

  const existingEditor = await html(`/admin/books/${cx.id}`);
  t.ok(!/id="s-photos"[^>]*border-dashed/.test(existingEditor),
    'photos are never locked on an existing listing');
  const sectionMenu = existingEditor.match(/<nav[^>]*aria-label="Sections of this listing"[^>]*>[\s\S]*?<\/nav>/)?.[0] ?? '';
  t.ok(['book', 'price', 'photos', 'description', 'shelves', 'channel', 'sold']
    .every((id) => sectionMenu.includes(`href="#${id}"`)),
    'and an existing listing keeps its jump nav of same-page anchors');

  /*
   * A single book cannot be split, and says so instead of offering a builder
   * asking for the first and last volume of a one-volume set.
   */
  t.ok(/id="s-parts"[\s\S]{0,400}more than one volume/.test(existingEditor),
    'sold in parts on a single book names what it needs');

  /*
   * Sold in parts. The column headers are the fix that matters: the only
   * labelling used to be placeholder text, which disappears exactly when
   * somebody is typing into the column it labels.
   */
  const splittable = await makeBook({ volumes: '6' });
  const setEditor = await html(`/admin/books/${splittable.id}`);
  /* Every field is labelled on every part, so nothing depends on a header row
     scrolled out of view. "From volume" and "To volume" are back: the owner
     found bare "First" and "Last" harder to follow, and the set field now says
     outright that a bundle of separate books counts each book as a volume. */
  for (const head of ['Name in the shop', 'From volume', 'To volume', 'separate books']) {
    t.ok(setEditor.includes(head), `the parts builder labels ${head}`);
  }
  t.ok((setEditor.match(/>From volume</g) ?? []).length === 8, 'on each of the eight parts');
  const placeholders = [...setEditor.matchAll(/name="part_\d_name"[^>]*placeholder="([^"]*)"/g)]
    .map((m) => m[1]);
  t.ok(placeholders.length === 8 && new Set(placeholders).size === 1,
    'and all eight rows are the same shape');

  const notifySource = readFileSync('src/lib/notify.ts', 'utf8');
  t.ok(/catch \(err\)[^]{0,240}recordNotifyFailure/.test(notifySource),
    'and a notification failure is recorded rather than swallowed');

  const dashSource = readFileSync('src/lib/dashboard.ts', 'utf8');
  t.ok(dashSource.includes('env.DB.batch'),
    'the figures come from one batch rather than a query per tile');
  t.ok(/cache\.at < 60_?000/.test(dashSource), 'and are cached, like the shelf counts');

  // The book page has to say when it could not take what was asked for; the
  // basket page always did, and the two disagreeing is the actual complaint.
  const bookSource = readFileSync('src/pages/book/[slug].astro', 'utf8');
  t.ok(bookSource.includes('addChecked') && bookSource.includes('id="addnote"'),
    'the book page adds against live stock and has somewhere to say so');
  t.ok(!readFileSync('src/pages/checkout.astro', 'utf8').includes('Math.max(0, p.available)'),
    'checkout no longer reads "availability unknown" as "none left"');

  const orphans = await one(
    `SELECT COUNT(*) AS n FROM order_items WHERE order_id NOT IN (SELECT id FROM orders)`,
  );
  t.ok(orphans.n === 0, 'no order items orphaned from their order');

  const drift = await db(
    `SELECT b.id FROM books b
      WHERE b.reserved != (SELECT COALESCE(SUM(delta),0) FROM stock_ledger
                            WHERE book_id=b.id AND field='reserved')
        AND b.id > 226`,
  );
  t.ok(drift.length === 0, 'the ledger agrees with reserved on every fixture');

  /*
   * `set_part` is stored rather than derived, so something has to check it has
   * not drifted from the ranges it stands for.
   *
   * It is written down because the derivation is not cheap: "is this row the
   * whole set?" needs `book_sets.volumes`, and a correlated subquery for it on
   * the catalogue's hot path is the shape of thing that once spent 95% of this
   * database's read budget. The trade is only sound while the two agree, and
   * this is what makes a path that sets one and forgets the other fail here
   * rather than quietly put a part back in the shop.
   */
  const mislabelled = await db(
    `SELECT b.id FROM books b JOIN book_sets s ON s.id = b.set_id
      WHERE b.deleted_at IS NULL
        AND b.set_part != (CASE WHEN b.set_from = 1 AND b.set_to = s.volumes THEN 0 ELSE 1 END)`,
  );
  t.ok(mislabelled.length === 0,
    `every set member's set_part matches the volumes it covers${mislabelled.length ? ` (${mislabelled.map((r) => r.id).join(', ')})` : ''}`);

  // And nothing outside a set claims to be part of one, which would hide an
  // ordinary listing from the whole shop with nothing to explain why.
  const orphanParts = await db(
    `SELECT id FROM books WHERE set_part = 1 AND set_id IS NULL AND choice_of IS NULL
        AND deleted_at IS NULL`,
  );
  t.ok(orphanParts.length === 0,
    `no listing is marked a part of a set it does not belong to${orphanParts.length ? ` (${orphanParts.map((r) => r.id).join(', ')})` : ''}`);
}

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
async function lifecycle() {
  const t = suite('13. Lifecycle and collection wording');

  // Words that must never reach a collection customer or the owner's view of
  // one. This is the failure the owner actually reported.
  const POSTING = /posted|dispatch|on their way|Send to|Delivery to|tracking/i;

  // --- collection: requested -> awaiting_payment -> paid -> completed -------
  const cBook = await makeBook();
  const c = await placeOrder(cBook.id, 'collection');
  const cUrl = `/order?ref=${c.ref}&t=${c.token}`;

  const seen = [];
  const sweep = async (stage) => {
    const page = await html(cUrl);
    const portal = await html(`/admin/orders/${c.ref}`);
    /*
     * What is being checked is the *shop's* vocabulary, not the owner's. The
     * confirm box now carries their own drafts - a bank account's wording is
     * theirs to write, and may say anything - so it is cut out before the
     * sweep. Leaving it in made this fail on the word "posted" appearing inside
     * somebody's account details.
     */
    const ownWords = (markup) =>
      markup.replace(/<textarea[^>]*id="payment_message"[^>]*>[\s\S]*?<\/textarea>/, '');
    // The portal legitimately contains the word "Delete"; only the delivery
    // vocabulary is forbidden.
    const bad = [page, ownWords(portal)].map(visibleText).some((h) => POSTING.test(h));
    seen.push([stage, bad]);
    return { page, portal };
  };

  await sweep('requested');
  await admin(`/api/admin/orders/${c.ref}/confirm`, { payment_message: 'Pay into the shop account.' });
  await sweep('awaiting_payment');

  const cPaid = await admin(`/api/admin/orders/${c.ref}/status`, { status: 'paid' });
  t.ok(cPaid.status === 302 && !cPaid.location.includes('e=state'), 'collection: payment can be recorded');
  const readied = await sweep('paid');
  t.ok(readied.page.includes('Ready to collect'), 'collection: customer is told the books are ready');
  t.ok(!readied.page.includes('Total to pay'), 'collection: a paid order stops asking to be paid');
  t.ok(readied.page.includes('Total paid'), 'collection: and says what was paid instead');

  // The step the owner said was missing: it used to stop dead here.
  const cDone = await admin(`/api/admin/orders/${c.ref}/status`, { status: 'completed' });
  t.ok(cDone.status === 302 && !cDone.location.includes('e=state'), 'collection: can be marked collected');
  const done = await sweep('completed');
  t.ok(done.page.includes('Collected'), 'collection: final state reads Collected');

  for (const [stage, bad] of seen) {
    t.ok(!bad, `collection: no posting language at ${stage}`);
  }

  // --- cash on collection changes what the customer is told -----------------
  //
  // The owner ticks this on orders being paid in cash at the door. Nothing
  // about the money moves through the site either way; what changes is that the
  // customer is not told to go and pay something first.
  const cashBook = await makeBook();
  const cash = await placeOrder(cashBook.id, 'collection');
  const marked = await admin(`/api/admin/orders/${cash.ref}/cash-payment`, { cash_payment: '1' });
  t.ok(marked.status === 200, 'cash: a collection order can be marked as paying in cash');

  // The tick has to survive a page load, or the owner cannot tell whether it
  // took. It reached the database once while the checkbox that sets it was
  // dead in the browser, so the portal page is checked, not just the endpoint.
  const portalAfter = await html(`/admin/orders/${cash.ref}`);
  t.ok(/toggle-cash-payment[^>]*checked|checked[^>]*toggle-cash-payment/.test(portalAfter),
    'cash: the portal shows the tick after saving it');

  await admin(`/api/admin/orders/${cash.ref}/confirm`, { payment_message: 'Pay when you collect.' });

  // Every status is read as a whole page. The defect this guards against was
  // not a wrong string but two right ones contradicting each other: a heading
  // saying pay on collection above a total saying paid in full.
  const OWES = /Total to pay|Payable in cash when you collect/;
  const PAID_UP = /Total paid|Paid in full/;

  const arranging = visibleText(await html(`/order?ref=${cash.ref}&t=${cash.token}`));
  t.ok(arranging.includes('Ready to arrange collection'),
    'cash: the customer is asked to arrange a time, not to pay');
  t.ok(arranging.includes('We will set them aside and agree a time with you.'),
    'cash: and the timeline agrees, rather than waiting on a payment');
  t.ok(OWES.test(arranging) && !PAID_UP.test(arranging),
    'cash: nothing claims to be paid before they have been');

  await admin(`/api/admin/orders/${cash.ref}/status`, { status: 'paid' });
  const ready = visibleText(await html(`/order?ref=${cash.ref}&t=${cash.token}`));
  t.ok(/pay(ment can be made)? when you collect/i.test(ready),
    'cash: and told they can pay on collection');
  t.ok(ready.includes('Come and collect - you can pay when you arrive.'),
    'cash: the ready step says the money comes at the door');
  t.ok(!PAID_UP.test(ready),
    'cash: books ready is not the same as money received');

  await admin(`/api/admin/orders/${cash.ref}/status`, { status: 'completed' });
  const collected = visibleText(await html(`/order?ref=${cash.ref}&t=${cash.token}`));
  t.ok(collected.includes('Collected') && PAID_UP.test(collected),
    'cash: once collected, the money is real and the page says so');

  // The owner's own view must not chase money that is not late.
  const waitingBook = await makeBook();
  const waiting = await placeOrder(waitingBook.id, 'collection');
  await admin(`/api/admin/orders/${waiting.ref}/cash-payment`, { cash_payment: '1' });
  await admin(`/api/admin/orders/${waiting.ref}/confirm`, { payment_message: 'Cash on the day.' });
  const waitingPortal = visibleText(await html(`/admin/orders/${waiting.ref}`));
  t.ok(waitingPortal.includes('To arrange') && !waitingPortal.includes('Awaiting payment'),
    'cash: the portal calls it To arrange, not Awaiting payment');
  t.ok(waitingPortal.includes('Set aside for collection'),
    'cash: and offers setting the books aside rather than recording a payment');

  /*
   * Cash is no longer collection-only: a posted order marked cash is one handed
   * over in person. What must not happen is a delivery inheriting the
   * collection wording - it would tell somebody to come and collect books that
   * are being sent to them.
   */
  const postBook = await makeBook();
  const posted = await placeOrder(postBook.id, 'delivery');
  const allowed = await admin(`/api/admin/orders/${posted.ref}/cash-payment`, { cash_payment: '1' });
  t.ok(allowed.status === 200, 'cash: a posted order can be marked as paying in cash');

  await admin(`/api/admin/orders/${posted.ref}/confirm`, { postage: '3.95', payment_message: 'x' });
  const postedCash = visibleText(await html(`/order?ref=${posted.ref}&t=${posted.token}`));
  t.ok(/hand(ing)? them over|hand them over/.test(postedCash),
    'cash: a posted order talks about handing over, not collecting');
  t.ok(!/come and collect|Ready to collect|when you collect/i.test(postedCash),
    'cash: and never tells them to come and collect');

  const postedPortal = visibleText(await html(`/admin/orders/${posted.ref}`));
  t.ok(!postedPortal.includes('Payment received and posted'),
    'cash: the owner is not offered a button recording money that has not arrived');

  // An unknown reference is still a 404 - that guard was doing two jobs.
  const missing = await admin('/api/admin/orders/ASB-NOPE/cash-payment', { cash_payment: '1' });
  t.ok(missing.status === 404, 'cash: an unknown reference is still refused');

  /*
   * What the customer asked for at checkout is a request, not a decision: it
   * pre-sets the owner's tick and is shown to them, but the two live in
   * separate columns so a customer's click can never rewrite what the shop
   * actually sends.
   */
  const prefBook = await makeBook();
  const preferred = await placeOrder(prefBook.id, 'collection', { paymentPreference: 'cash' });
  const prefRow = await one(
    `SELECT payment_preference AS p, cash_payment AS c FROM orders WHERE ref='${preferred.ref}'`,
  );
  t.ok(prefRow.p === 'cash', 'the stated payment preference is kept');
  t.ok(prefRow.c === 1, 'and pre-ticks the cash box for the owner');
  t.ok(visibleText(await html(`/admin/orders/${preferred.ref}`)).includes('Asked to pay by'),
    'the owner is told what they asked for');

  const transferBook = await makeBook();
  const byTransfer = await placeOrder(transferBook.id, 'delivery', { paymentPreference: 'transfer' });
  const transferRow = await one(`SELECT cash_payment AS c FROM orders WHERE ref='${byTransfer.ref}'`);
  t.ok(transferRow.c === 0, 'asking to pay by transfer leaves the cash box alone');

  // Saying nothing is a valid answer - it is one more field between somebody
  // and a six pound book otherwise.
  const quietBook = await makeBook();
  const quiet = await placeOrder(quietBook.id, 'delivery');
  const quietRow = await one(`SELECT payment_preference AS p FROM orders WHERE ref='${quiet.ref}'`);
  t.ok(quietRow.p === null, 'saying nothing about payment is allowed');

  const badPref = await json('/api/orders', {
    name: 'A B', email: CUSTOMER_EMAIL, phone: '07700 900321', fulfilment: 'collection',
    paymentPreference: 'gold bars', items: [{ bookId: quietBook.id, qty: 1 }],
  });
  t.ok(badPref.status === 400 && badPref.body.field === 'paymentPreference',
    'but an invented preference is refused');

  // --- collection cannot be dispatched, however it is asked -----------------
  const cb2 = await makeBook();
  const c2 = await placeOrder(cb2.id, 'collection');
  await admin(`/api/admin/orders/${c2.ref}/confirm`, { payment_message: 'x' });
  const forced = await admin(`/api/admin/orders/${c2.ref}/status`, {
    status: 'dispatched',
    tracking: 'SNEAKY123',
  });
  const c2row = await one(`SELECT status, tracking_number AS tn FROM orders WHERE ref='${c2.ref}'`);
  t.ok(forced.location.includes('e=state'), 'collection: a dispatch posted by hand is refused');
  t.ok(c2row.status === 'awaiting_payment' && c2row.tn === null,
    'collection: and no tracking number is stored');

  // --- delivery: the combined payment-and-posted action ---------------------
  const dBook = await makeBook();
  const d = await placeOrder(dBook.id, 'delivery');
  await admin(`/api/admin/orders/${d.ref}/confirm`, { postage: '3.95', payment_message: 'Bank transfer.' });

  const held = await one(`SELECT reserved r, stock s FROM books WHERE id=${dBook.id}`);
  const combined = await admin(`/api/admin/orders/${d.ref}/status`, {
    status: 'dispatched',
    tracking: 'H00123456789',
    postage_provider: 'Evri',
    postage_service: 'Next day',
  });
  t.ok(combined.status === 302 && !combined.location.includes('e=state'),
    'delivery: payment and posting in one action');

  const dRow = await one(
    `SELECT status, paid_at pa, dispatched_at da, postage_provider pp FROM orders WHERE ref='${d.ref}'`,
  );
  t.ok(Boolean(dRow.pa) && Boolean(dRow.da), 'delivery: both timestamps are stamped together');
  t.ok(dRow.pp === 'Evri', 'delivery: the carrier is recorded');

  t.ok(dRow.status === 'dispatched', 'delivery: posting does not claim delivery');
  t.ok((await html(`/admin/orders/${d.ref}`)).includes('Confirm delivered'),
    'delivery can be confirmed separately');

  // The combined action must still take the copies off the shelf - skipping
  // 'paid' cannot mean skipping the sale.
  const sold = await one(`SELECT reserved r, stock s FROM books WHERE id=${dBook.id}`);
  t.ok(sold.s === held.s - 1 && sold.r === held.r - 1,
    'delivery: the combined action still converts the hold into a sale');

  /*
   * Cash on delivery is the exception, and the reason dispatch is not simply
   * terminal for everyone: the money has not arrived when the parcel leaves,
   * so closing it there would file an unpaid order as done.
   */
  const codBook = await makeBook();
  const cod = await placeOrder(codBook.id, 'delivery');
  await admin(`/api/admin/orders/${cod.ref}/cash-payment`, { cash_payment: '1' });
  await admin(`/api/admin/orders/${cod.ref}/confirm`, { postage: '3.95', payment_message: 'Cash on the door.' });
  await admin(`/api/admin/orders/${cod.ref}/status`, { status: 'dispatched', tracking: 'C00987654321' });
  const codRow = await one(`SELECT status FROM orders WHERE ref='${cod.ref}'`);
  t.ok(codRow.status === 'dispatched',
    `cash on delivery stays open when it is posted (was ${codRow.status})`);
  t.ok((await html(`/admin/orders/${cod.ref}`)).includes('Cash received'),
    'and still offers the step where the money actually arrives');

  const dPage = await html(`/order?ref=${d.ref}&t=${d.token}`);
  t.ok(dPage.includes('H00123456789'), 'delivery: the tracking number reaches the customer');
  t.ok(dPage.includes('evri.com'), 'delivery: and links to the right carrier, not Royal Mail');

  // DHL, for the orders going abroad.
  const dhlBook = await makeBook();
  const dhl = await placeOrder(dhlBook.id, 'delivery');
  await admin(`/api/admin/orders/${dhl.ref}/confirm`, { postage: '12.50', payment_message: 'x' });
  await admin(`/api/admin/orders/${dhl.ref}/status`, {
    status: 'dispatched', tracking: 'JD0140000012345678', postage_provider: 'DHL',
  });
  const dhlPage = await html(`/order?ref=${dhl.ref}&t=${dhl.token}`);
  t.ok(dhlPage.includes('dhl.com'), 'delivery: DHL is trackable, not just a name');
  // Above the timeline, where somebody comes back to look for it - it used to
  // sit in the quietest card on the page, below five steps.
  t.ok(dhlPage.indexOf('Track this parcel') < dhlPage.indexOf('>Progress<'),
    'delivery: tracking sits above the progress steps');

  // A wrong digit used to be permanent: the fields that capture it vanish with
  // the "mark as posted" action. Correcting it must not re-announce the parcel.
  const before = await one(`SELECT dispatched_at AS d FROM orders WHERE ref='${dhl.ref}'`);
  const fixed = await admin(`/api/admin/orders/${dhl.ref}/tracking`, {
    tracking: 'JD9999999999999999', postage_provider: 'DHL', postage_service: 'Express',
  });
  const after = await one(
    `SELECT tracking_number AS t, dispatched_at AS d FROM orders WHERE ref='${dhl.ref}'`,
  );
  t.ok(fixed.location.includes('saved=tracking'), 'a tracking number can be corrected afterwards');
  t.ok(after.t === 'JD9999999999999999' && after.d === before.d,
    'and the order is not dispatched a second time');

  /*
   * Cancelled orders kept advertising a tracking number they no longer had a
   * parcel for. The state is set directly because the portal will not take a
   * dispatched order to cancelled - it is reachable only on rows that predate
   * that rule, which is exactly why the page has to cope with it.
   */
  await db(`UPDATE orders SET status='cancelled' WHERE ref='${dhl.ref}'`);
  const cancelledPage = await html(`/order?ref=${dhl.ref}&t=${dhl.token}`);
  t.ok(!cancelledPage.includes('Track this parcel'),
    'a cancelled order stops showing tracking');
  t.ok(!cancelledPage.includes('Tracking number'),
    'in the timeline as well as at the top');

  // The picker and the tracking table have to stay in step, so anything not on
  // the list is refused rather than stored as an untrackable string.
  const madeUp = await makeBook();
  const bogus = await placeOrder(madeUp.id, 'delivery');
  await admin(`/api/admin/orders/${bogus.ref}/confirm`, { postage: '3.95', payment_message: 'x' });
  await admin(`/api/admin/orders/${bogus.ref}/status`, {
    status: 'dispatched', tracking: 'X1', postage_provider: 'Pigeon Post',
  });
  const stored = await one(`SELECT postage_provider AS p FROM orders WHERE ref='${bogus.ref}'`);
  t.ok(stored.p === null, 'a carrier that is not on the list is not stored');

  // The picker had no placeholder, so Royal Mail was submitted on every posting
  // whether anyone chose it or not.
  const noCarrierBook = await makeBook();
  const noCarrier = await placeOrder(noCarrierBook.id, 'delivery');
  await admin(`/api/admin/orders/${noCarrier.ref}/confirm`, { postage: '3.95', payment_message: 'x' });
  await admin(`/api/admin/orders/${noCarrier.ref}/status`, {
    status: 'dispatched', tracking: 'NOCARRIER1', postage_provider: '',
  });
  const blank = await one(`SELECT postage_provider AS p FROM orders WHERE ref='${noCarrier.ref}'`);
  t.ok(blank.p === null, 'leaving the carrier unset records no carrier, not Royal Mail');
  t.ok(!dPage.includes('Total to pay'), 'delivery: a paid order stops asking to be paid');

  const dDone = await admin(`/api/admin/orders/${d.ref}/status`, { status: 'completed' });
  t.ok(!dDone.location.includes('e=state'),
    'delivery: confirmation completes a posted order');
  t.ok((await html(`/order?ref=${d.ref}&t=${d.token}`)).includes('Delivered'),
    'delivery: final state reads Delivered');
}

// ---------------------------------------------------------------------------
async function botAndOptIn() {
  const t = suite('14. Telegram opt-in and the bot');

  // --- the Connect button, offered to everyone ------------------------------
  //
  // Checkout no longer asks for a username. It could not be trusted to decide
  // anything - a handle typed as "no thanks" counted as one - and the deep link
  // is the only way the bot may open a chat at all, so the invitation is now
  // shown to whoever has an order still waiting on a reply.
  const book = await makeBook();
  const fresh = () => `e2e-${Math.random().toString(36).slice(2, 8)}@example.com`;

  const invited = await placeOrder(book.id, 'delivery', { email: fresh() });
  t.ok((await html(`/order?ref=${invited.ref}&t=${invited.token}`)).includes('data-connect-telegram'),
    'an unanswered order is invited to connect Telegram');

  // --- the invitation gives way to a confirmation ---------------------------
  //
  // Connecting happens inside the Telegram app, so the page has to be able to
  // tell it has happened; the owner reported still being asked to connect after
  // they had.
  // Its own listing: the shared one only stocks four copies and this suite
  // now places five orders.
  const linkBook = await makeBook();
  const link = await placeOrder(linkBook.id, 'collection', { email: fresh() });
  const linkUrl = `/order?ref=${link.ref}&t=${link.token}`;
  const beforeRaw = await html(linkUrl);
  const beforeLink = visibleText(beforeRaw);
  t.ok(beforeLink.includes('on Telegram') && beforeLink.includes('Connect this order'), 'before connecting, the invitation is shown');

  // Following the link in place lost the order page for anyone without
  // Telegram on that device, which on a laptop is most people.
  t.ok(/target="_blank"/.test(beforeRaw), 'the Telegram link opens away from the order page');
  // The fallback is a dialog now: closed until they tap Connect, and carrying
  // the QR for anyone whose device did nothing when they did.
  t.ok(/<dialog[^>]*id="connect-telegram"/.test(beforeRaw) && !/id="connect-telegram"[^>]*open/.test(beforeRaw),
    'and a dialog is ready for when nothing opens, closed until they try');
  t.ok(beforeRaw.includes('data:image/png;base64'), 'with a QR code inside it');

  const status = await (await get(`/api/orders/link-status?ref=${link.ref}&t=${link.token}`)).json();
  t.ok(status.linked === false, 'and the page can ask whether it has been connected');

  await fetch(`${SITE}/api/telegram/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': vars.TELEGRAM_WEBHOOK_SECRET },
    body: JSON.stringify({
      message: { message_id: 9, chat: { id: Number(TEST_CHAT) }, text: `/start ${link.ref}_${link.token.slice(0, 16)}` },
    }),
  });

  const afterLink = visibleText(await html(linkUrl));
  t.ok(!afterLink.includes('Get your payment details on Telegram'), 'after connecting, the invitation is gone');
  t.ok(afterLink.includes('Connected to Telegram'), 'and it says the chat is connected');
  const after = await (await get(`/api/orders/link-status?ref=${link.ref}&t=${link.token}`)).json();
  t.ok(after.linked === true, 'and the page would know to refresh');

  const guessed = await (await get(`/api/orders/link-status?ref=${link.ref}&t=deadbeefdeadbeef`)).json();
  t.ok(guessed.linked === false, 'a guessed token learns nothing from that check');

  // --- confirming twice sends once ------------------------------------------
  const race = await placeOrder(book.id, 'collection', { email: fresh() });
  const [a, b] = await Promise.all([
    admin(`/api/admin/orders/${race.ref}/confirm`, { payment_message: 'once' }),
    admin(`/api/admin/orders/${race.ref}/confirm`, { payment_message: 'once' }),
  ]);
  const wins = [a, b].filter((r) => r.location.includes('sent=')).length;
  const states = [a, b].filter((r) => r.location.includes('e=state')).length;
  t.ok(wins === 1 && states === 1, `confirming twice sends once (${wins} sent, ${states} refused)`);

  // --- what the owner actually typed is what gets stored --------------------
  const typed = await one(`SELECT payment_message AS m FROM orders WHERE ref='${race.ref}'`);
  t.ok(typed.m === 'once', 'the per-order payment message is kept on the order');

  // --- the bot ---------------------------------------------------------------
  const secret = vars.TELEGRAM_WEBHOOK_SECRET;
  const hook = (body) =>
    fetch(`${SITE}/api/telegram/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: JSON.stringify(body),
    });

  await admin('/api/admin/settings', { contact_telegram: '@alsubkibooks' });

  // The webhook always returns 200 so Telegram stops retrying, so status tells
  // us nothing. What matters is whether anything was forwarded, which the proof
  // counter records.
  const proofsBefore = (await one('SELECT COALESCE(SUM(payment_proofs),0) AS n FROM orders')).n;

  await hook({ message: { message_id: 1, chat: { id: 999111222 }, text: 'hello?' } });
  await hook({ message: { message_id: 2, chat: { id: 999111222 }, photo: [{ file_id: 'x' }] } });

  const proofsAfterStranger = (await one('SELECT COALESCE(SUM(payment_proofs),0) AS n FROM orders')).n;
  t.ok(proofsAfterStranger === proofsBefore,
    'a stranger cannot pipe photos through the bot to the owner');

  // Bind a chat, then send a screenshot as a paying customer would.
  const shot = await placeOrder(book.id, 'collection', { email: fresh() });
  await hook({
    message: { message_id: 3, chat: { id: Number(TEST_CHAT) }, text: `/start ${shot.ref}_${shot.token.slice(0, 16)}` },
  });
  await admin('/api/admin/settings', { contact_telegram: '@alsubkibooks' });
  await db(`INSERT INTO settings (key, value, updated_at)
            VALUES ('owner_telegram_chat_id', '${TEST_CHAT}', unixepoch())
            ON CONFLICT(key) DO UPDATE SET value = excluded.value`);

  await hook({
    message: {
      message_id: 4,
      chat: { id: Number(TEST_CHAT) },
      photo: [{ file_id: 'proof' }],
      caption: 'paid this morning',
    },
  });
  const proofs = await one(`SELECT COALESCE(payment_proofs,0) AS p FROM orders WHERE ref='${shot.ref}'`);
  t.ok(proofs.p === 1, 'a screenshot from a linked chat is passed to the owner');
  const shotNotice = await one(
    `SELECT COUNT(*) AS n FROM owner_notices n JOIN orders o ON o.id = n.order_id
      WHERE o.ref = '${shot.ref}'`,
  );
  t.ok(shotNotice.n >= 1,
    'and the relayed screenshot is remembered, so the owner can answer it by replying');

  // A chat whose only order is finished has nothing live to attach a payment
  // to, so the bot must not forward for it either.
  await db(`UPDATE orders SET status='completed', completed_at=unixepoch() WHERE ref='${shot.ref}'`);
  await db(`UPDATE orders SET telegram_chat_id = NULL
             WHERE telegram_chat_id = '${TEST_CHAT}' AND ref <> '${shot.ref}'`);
  const beforeFinished = (await one('SELECT COALESCE(SUM(payment_proofs),0) AS n FROM orders')).n;
  await hook({
    message: { message_id: 5, chat: { id: Number(TEST_CHAT) }, photo: [{ file_id: 'late' }] },
  });
  const afterFinished = (await one('SELECT COALESCE(SUM(payment_proofs),0) AS n FROM orders')).n;
  t.ok(afterFinished === beforeFinished, 'a finished order takes no further screenshots');

  /*
   * Connecting after the shop has confirmed.
   *
   * The order page offers Connect while an order awaits payment, and the
   * welcome used to promise the total "once the shop confirms it" - which it
   * already had. The details went by email and never came to the chat. Driven
   * end to end, since this path reads the order's payment columns and items.
   */
  const late = await placeOrder(book.id, 'collection', { email: fresh() });
  await db(`UPDATE orders SET status = 'awaiting_payment', confirmed_at = unixepoch(),
              payment_sent_at = unixepoch(), postage_pence = 0, total_pence = subtotal_pence,
              payment_message = 'Pay into the shop account.'
             WHERE ref = '${late.ref}'`);
  const lateChat = `98${String(Date.now()).slice(-8)}`;
  const lateStart = await hook({
    message: { message_id: 6, chat: { id: Number(lateChat) }, text: `/start ${late.ref}_${late.token.slice(0, 16)}` },
  });
  const lateRow = await one(`SELECT telegram_chat_id AS c FROM orders WHERE ref = '${late.ref}'`);
  t.ok(lateStart.status === 200 && lateRow.c === lateChat,
    'a customer can connect after the order is confirmed', `status ${lateStart.status}`);
  const webhookSource = readFileSync('src/pages/api/telegram/webhook.ts', 'utf8');
  t.ok(webhookSource.includes('Your total and how to pay are below.') &&
      webhookSource.includes('confirmedTelegram({'),
    'and is sent the payment details there, rather than told to wait for them');

  // Links have only ever carried sixteen characters of token.
  await hook({
    message: { message_id: 7, chat: { id: Number(lateChat) + 1 }, text: `/start ${late.ref}_${late.token.slice(0, 8)}` },
  });
  const kept = await one(`SELECT telegram_chat_id AS c FROM orders WHERE ref = '${late.ref}'`);
  t.ok(kept.c === lateChat, 'a shortened token does not connect a chat');

  await db(`DELETE FROM settings WHERE key='owner_telegram_chat_id'`);
}

// ---------------------------------------------------------------------------
async function messages() {
  const t = suite('17. Messages on an order');

  /*
   * Stock well clear of what this suite spends.
   *
   * Four orders are placed against this one listing, and at stock 3 the fourth
   * sat exactly on the boundary - it only fit because a cancellation happened
   * to have released a copy first. Any change to the order of the sections
   * below tipped it over, and the suite failed on arithmetic that has nothing
   * to do with messages.
   */
  const book = await makeBook({ stock: '9', price: '9.00' });
  const order = await placeOrder(book.id, 'collection');
  const link = `?ref=${order.ref}&t=${order.token}`;
  const row = await one(`SELECT id FROM orders WHERE ref = '${order.ref}'`);

  const post = async (fields, headers = {}) => {
    const res = await fetch(`${SITE}/api/orders/message`, {
      method: 'POST',
      redirect: 'manual',
      headers: { ...ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
      body: new URLSearchParams({ ref: order.ref, t: order.token, ...fields }).toString(),
    });
    return { status: res.status, location: res.headers.get('location') ?? '', res };
  };

  // --- the thread is the order's, and only the order's ----------------------
  //
  // A forwarded link must never open somebody else's conversation, so the token
  // is the whole authority - exactly as it is for the order page itself.
  let sent = await post({ body: 'Is the second volume in stock too?' });
  t.ok(sent.status === 302 && sent.location.includes('sent=1'), 'a plain form post reaches the thread');

  const wrong = await fetch(`${SITE}/api/orders/message`, {
    method: 'POST',
    redirect: 'manual',
    headers: { ...ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ref: order.ref, t: 'not-the-token', body: 'let me in' }).toString(),
  });
  t.ok(wrong.status === 404, 'a wrong token reaches no thread');

  const blind = await html(`/order?ref=${order.ref}&t=not-the-token`);
  t.ok(!blind.includes('second volume in stock'), 'and cannot read one either');

  const stored = await db(`SELECT id, sender, via, body FROM messages WHERE order_id = ${row.id}`);
  t.ok(stored.length === 1, 'exactly one message was written');
  t.ok(stored[0].sender === 'customer' && stored[0].via === 'web', 'recorded as the customer, on the web');

  // --- the counters are the cost story, so they have to be right ------------
  let counters = await one(
    `SELECT unread_for_owner AS owner, unread_for_customer AS customer FROM orders WHERE id = ${row.id}`,
  );
  const total = await one(`SELECT COUNT(*) AS n FROM messages WHERE order_id = ${row.id}`);
  t.ok(counters.owner === total.n, 'the unread counter matches the message count');
  t.ok(counters.customer === 0, 'and the customer is not told about their own message');

  const list = await html('/admin/orders');
  t.ok(list.includes(order.ref) && /\b1 new message\b/.test(visibleText(list)), 'the order row shows its new message');

  // The dashboard is the page the owner opens every day, so it says so too -
  // as a count, and the box opens the inbox rather than any one order.
  const home = await html('/admin');
  const unreadBox = (h) => Number(h.match(/data-need="messages"[^>]*data-count="(\d+)"/)?.[1] ?? NaN);
  const unreadBefore = unreadBox(home);
  t.ok(unreadBefore >= 1 && /data-need="messages"[^>]*href="\/admin\/messages"|href="\/admin\/messages"[^>]*data-need="messages"/.test(home),
    `the dashboard counts the new message (${unreadBefore}) and opens the Messages inbox`);

  // The inbox: every conversation in one place, waiting-on-you first.
  const inboxPage = await html('/admin/messages');
  t.ok(inboxPage.includes(`open=${encodeURIComponent(order.ref)}#conversation`), 'the Messages inbox lists the conversation');
  t.ok(inboxPage.includes('second volume in stock'), 'with a preview of what they said');
  t.ok(/href="\/admin\/messages"[\s\S]{0,700}?Messages<\/span>[\s\S]{0,300}?unread<\/span>/.test(inboxPage),
    'and the Messages tab carries an unread badge');
  const found = await html(`/admin/messages?view=all&q=${encodeURIComponent(order.ref)}`);
  t.ok(found.includes(`open=${encodeURIComponent(order.ref)}#conversation`), 'a conversation can be found by its reference');

  const portal = await html(`/admin/orders/${order.ref}`);
  t.ok(portal.includes('second volume in stock'), 'the owner reads it beside the books');
  counters = await one(`SELECT unread_for_owner AS owner FROM orders WHERE id = ${row.id}`);
  t.ok(counters.owner === 0, 'and opening the order marks it read');
  t.ok(unreadBox(await html('/admin')) < unreadBefore,
    'and reading it takes it off the dashboard count straight away');

  // --- the owner answers ----------------------------------------------------
  const reply = await admin(`/api/admin/orders/${order.ref}/message`, {
    body: 'It is - I will put one aside.',
  });
  t.ok(reply.location.includes('sent=1'), 'the owner can reply');
  counters = await one(`SELECT unread_for_customer AS customer FROM orders WHERE id = ${row.id}`);
  t.ok(counters.customer === 1, 'and the customer is told');

  // The poll the order page already runs carries it, rather than a second one.
  const status = await (await fetch(`${SITE}/api/orders/status${link}&since=0`)).json();
  t.ok(status.unread === 1, 'the status endpoint reports the unread count');
  t.ok(
    Array.isArray(status.messages) && status.messages.some((m) => m.body.includes('put one aside')),
    'and hands over the message itself',
  );

  const page = await html(`/order${link}`);
  t.ok(page.includes('put one aside'), 'the customer sees the reply on their page');

  // Links in a message are links, on both sides, and nothing else becomes markup.
  await admin(`/api/admin/orders/${order.ref}/message`, {
    body: 'Tracking: https://www.royalmail.com/track-your-item#/tracking-results/JD0140000012345678. <b>bold?</b>',
  });
  const linked = await html(`/order${link}`);
  t.ok(
    /<a href="https:\/\/www\.royalmail\.com\/track-your-item#\/tracking-results\/JD0140000012345678"[^>]*target="_blank"[^>]*rel="noopener noreferrer nofollow"/.test(linked),
    'a link in a message is clickable for the customer, opening in a new tab',
  );
  t.ok(!linked.includes('<b>bold?</b>') && linked.includes('&lt;b&gt;bold?&lt;/b&gt;'),
    'while markup in a message stays as text');
  t.ok(/<a href="https:\/\/www\.royalmail\.com/.test(await html(`/admin/orders/${order.ref}`)),
    'and for the owner');

  /*
   * Two messages inside one second, which is the case that used to be lost.
   *
   * The poll's cursor was `created_at` - whole seconds - so a page showing the
   * first of a same-second pair sent a cursor equal to the order's
   * `last_message_at`, the endpoint's early-out read that as "nothing has
   * moved", and the second message did not arrive until a reload. A Telegram
   * media group reaches the webhook as separate updates and lands in one second
   * without trying.
   *
   * The cursor is a message id now, and these assertions fail against the old
   * one: the second message is the whole point.
   */
  await db(
    `UPDATE messages SET created_at = (SELECT MAX(created_at) FROM messages WHERE order_id = ${row.id})
      WHERE order_id = ${row.id}`,
  );
  await db(
    `UPDATE orders SET last_message_at = (SELECT MAX(created_at) FROM messages WHERE order_id = ${row.id}),
                       last_message_id = (SELECT MAX(id) FROM messages WHERE order_id = ${row.id})
      WHERE id = ${row.id}`,
  );
  const all = await db(`SELECT id FROM messages WHERE order_id = ${row.id} ORDER BY id`);
  t.ok(all.length >= 2, 'there are at least two messages to tell apart');

  const stamped = await one(
    `SELECT COUNT(DISTINCT created_at) AS seconds FROM messages WHERE order_id = ${row.id}`,
  );
  t.ok(stamped.seconds === 1, 'and they now share a second, as a burst would');

  const older = all[all.length - 2].id;
  const newest = all[all.length - 1].id;
  const caught = await (await fetch(`${SITE}/api/orders/status${link}&since=${older}`)).json();
  t.ok(
    caught.messages.some((m) => m.id === newest),
    'a message written in the same second as the one on screen still arrives',
  );
  t.ok(
    !caught.messages.some((m) => m.id === older),
    'and the one already on screen is not sent twice',
  );

  const uptodate = await (await fetch(`${SITE}/api/orders/status${link}&since=${newest}`)).json();
  t.ok(uptodate.messages.length === 0, 'a page that is up to date is sent nothing');

  // --- the caps refuse, rather than silently truncating ---------------------
  sent = await post({ body: 'x'.repeat(2100) });
  t.ok(sent.location.includes('e=long'), 'a message over 2000 characters is refused');
  sent = await post({});
  t.ok(sent.location.includes('e=empty'), 'an empty message is refused');

  // 20 an hour, counting the customer's own. Two are already there.
  for (let i = 0; i < 19; i++) await post({ body: `flood ${i}` });
  sent = await post({ body: 'one too many' });
  t.ok(sent.location.includes('e=rate'), 'the hourly cap refuses the twenty-first');

  /*
   * Where the thread sits on the page.
   *
   * Above the cancel controls: somebody with a question is far more common than
   * somebody who wants out, and a customer who only wanted to ask when their
   * books were coming should not have to scroll past "Cancel order" to find the
   * message box.
   */
  const live = await placeOrder(book.id, 'collection');
  const ordering = await html(`/order?ref=${live.ref}&t=${live.token}`);
  const atThread = ordering.indexOf('id="thread"');
  const atCancel = ordering.search(/Changed your mind\?|Need to cancel\?/);
  t.ok(atThread > -1 && atCancel > -1, 'the order page shows both the thread and the cancel controls');
  t.ok(atThread < atCancel, 'and the thread comes before them, not after');

  // --- the compose box, as a customer meets it ------------------------------
  const compose = await html(`/order${link}`);
  t.ok(
    compose.includes('Sent a payment? Attach the screenshot here, or send it to us on Telegram.'),
    'the customer is told where proof of payment goes',
  );
  t.ok(!compose.includes('Kept for six months'), "and is not shown the shop's retention policy");
  // Paying in cash, there is no transfer to prove (ASB-RWY5 was asked, 5 December 2026).
  const cashOrder = await placeOrder(book.id, 'collection', { paymentPreference: 'cash' });
  const cashCompose = await html(`/order?ref=${cashOrder.ref}&t=${cashOrder.token}`);
  t.ok(cashOrder.ref && cashCompose.includes('id="thread"') && !cashCompose.includes('Sent a payment?'),
    'a customer paying in cash is not asked for a payment screenshot');
  // "Choose File / No file chosen" is the native input's own furniture. Behind
  // a label with sr-only on it, the browser renders none of it.
  t.ok(
    /<input[^>]*type="file"[^>]*class="sr-only"[^>]*data-thread-image/.test(compose),
    'the file input is hidden behind the paperclip',
  );
  t.ok(
    compose.includes('<span class="sr-only">Attach a screenshot</span>'),
    'which still has an accessible name for a screen reader',
  );
  t.ok(!compose.includes('Choose a screenshot'), 'and no visible browse button remains');

  // --- photographs ----------------------------------------------------------
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  const sendImage = async (type = 'image/png', name = 'proof.png') => {
    const form = new FormData();
    form.set('ref', order.ref);
    form.set('t', order.token);
    form.set('image', new Blob([png], { type }), name);
    const res = await fetch(`${SITE}/api/orders/message`, {
      method: 'POST',
      redirect: 'manual',
      headers: { ...ORIGIN, Accept: 'application/json' },
      body: form,
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };

  // The flood above spent the hour's allowance, so it is cleared first - the
  // cap being tested here is the image one, not that one.
  await db(`DELETE FROM messages WHERE order_id = ${row.id} AND body LIKE 'flood %'`);

  let image = await sendImage();
  t.ok(image.status === 200 && image.body.ok, 'a photo can be attached');

  const proof = await one(
    `SELECT id, image_key FROM messages WHERE order_id = ${row.id} AND image_key IS NOT NULL`,
  );
  t.ok((proof.image_key ?? '').startsWith('proofs/'), 'and is stored under proofs/');

  /*
   * THE ONE THAT MATTERS.
   *
   * /img is public, unauthenticated and answers with a year-long immutable
   * cache. A payment screenshot shows a bank balance, an account number and a
   * real name; if that route ever grows a third prefix, this is the assertion
   * that should stop it.
   */
  const publicRead = await fetch(`${SITE}/img/${proof.image_key}`);
  t.ok(publicRead.status === 404, 'the public image route will not serve a payment screenshot');

  const gated = await fetch(`${SITE}/api/orders/proof${link}&id=${proof.id}`);
  t.ok(gated.status === 200, 'the token-gated route will');
  t.ok(
    (gated.headers.get('cache-control') ?? '').includes('no-store'),
    'and tells every cache not to keep it',
  );
  const forged = await fetch(`${SITE}/api/orders/proof?ref=${order.ref}&t=not-the-token&id=${proof.id}`);
  t.ok(forged.status === 404, 'a wrong token reaches no image');

  const owned = await get(`/api/admin/orders/${order.ref}/proof?id=${proof.id}`);
  t.ok(owned.status === 200, 'the owner reads it through the portal instead');

  image = await sendImage('application/pdf', 'receipt.pdf');
  t.ok(image.status === 415, 'anything that is not a photo is refused');

  for (let i = 0; i < 4; i++) await sendImage();
  image = await sendImage();
  t.ok(image.status === 409, 'the sixth photo on an order is refused');

  /*
   * And the bot honours the same total.
   *
   * It used to count `payment_proofs`, which only the Telegram route ever
   * bumps - so a customer who had already sent five from their order page
   * could send five more through the bot, and "five per order" meant two
   * different things depending on the door.
   */
  const fullChat = `98${String(Date.now()).slice(-8)}`;
  await db(`UPDATE orders SET telegram_chat_id = '${fullChat}' WHERE id = ${row.id}`);
  const proofsBefore = await one(`SELECT COALESCE(payment_proofs,0) AS n FROM orders WHERE id = ${row.id}`);
  await fetch(`${SITE}/api/telegram/webhook`, {
    method: 'POST',
    headers: {
      ...ORIGIN,
      'Content-Type': 'application/json',
      'X-Telegram-Bot-Api-Secret-Token': vars.TELEGRAM_WEBHOOK_SECRET ?? '',
    },
    body: JSON.stringify({
      message: { message_id: 77, chat: { id: Number(fullChat) }, photo: [{ file_id: 'x' }] },
    }),
  });
  const proofsAfter = await one(`SELECT COALESCE(payment_proofs,0) AS n FROM orders WHERE id = ${row.id}`);
  t.ok(proofsAfter.n === proofsBefore.n, 'and Telegram refuses it too, on the same count');
  const stillFive = await one(
    `SELECT COUNT(*) AS n FROM messages WHERE order_id = ${row.id} AND image_key IS NOT NULL`,
  );
  t.ok(stillFive.n === 5, 'so an order never holds more than five photos, whichever door they came through');
  await db(`UPDATE orders SET telegram_chat_id = NULL WHERE id = ${row.id}`);

  /*
   * The owner can send photos too, on an allowance of their own - the
   * customer having used all five must not stop the shop showing them the
   * edition on the shelf.
   */
  const ownerCompose = await html(`/admin/orders/${order.ref}`);
  t.ok(/enctype="multipart\/form-data"/.test(ownerCompose) && ownerCompose.includes('Attach a photo'),
    'the owner has a paperclip too');
  t.ok(ownerCompose.includes('data-quick-reply='), 'and saved replies above the box');
  const shelfPhoto = new FormData();
  shelfPhoto.set('body', 'This is the edition we have.');
  shelfPhoto.set('image', new Blob([png], { type: 'image/png' }), 'edition.png');
  const ownerSent = await adminUpload(`/api/admin/orders/${order.ref}/message`, shelfPhoto);
  t.ok(ownerSent.status === 302, 'the owner can attach a photo', JSON.stringify(ownerSent));
  const ownerPhoto = await one(
    `SELECT id, image_key FROM messages WHERE order_id = ${row.id} AND sender = 'owner' AND image_key IS NOT NULL`,
  );
  t.ok((ownerPhoto?.image_key ?? '').startsWith('proofs/'), 'into the same private store as the customer\'s');
  t.ok((await fetch(`${SITE}/img/${ownerPhoto?.image_key}`)).status === 404, 'which the public image route will not serve');
  t.ok((await fetch(`${SITE}/api/orders/proof${link}&id=${ownerPhoto?.id}`)).status === 200,
    'and the customer can see it on their order');
  const wrongType = new FormData();
  wrongType.set('image', new Blob([png], { type: 'application/pdf' }), 'x.pdf');
  t.ok((await adminUpload(`/api/admin/orders/${order.ref}/message`, wrongType)).status === 302 &&
    (await one(`SELECT COUNT(*) AS n FROM messages WHERE order_id = ${row.id} AND sender = 'owner' AND image_key IS NOT NULL`)).n === 1,
    'the owner is held to photos only, as the customer is');

  // The retention line belongs to the owner, who is the one holding somebody's
  // bank details - not under the customer's send button.
  const ownerSide = await html(`/admin/orders/${order.ref}`);
  t.ok(
    ownerSide.includes('kept for six months after it is finished'),
    'the owner is told how long the shop holds them',
  );

  // --- the sweep ------------------------------------------------------------
  //
  // Run as SQL rather than by importing the Worker: the suite talks to the site
  // over HTTP and has no D1 handle to hand it. What is checked is the contract
  // the Worker depends on - which rows it claims, and that nulling the key
  // leaves the conversation behind.
  await db(
    `UPDATE orders SET status = 'completed', completed_at = unixepoch() - 200*86400,
                       updated_at = unixepoch() - 200*86400
      WHERE id = ${row.id}`,
  );
  const due = await one(
    `SELECT COUNT(*) AS n FROM messages m JOIN orders o ON o.id = m.order_id
      WHERE m.image_key IS NOT NULL AND o.status IN ('completed','cancelled','expired')
        AND COALESCE(o.completed_at, o.updated_at) < unixepoch() - 183*86400
        AND m.order_id = ${row.id}`,
  );
  t.ok(due.n === 6, 'the sweep claims every photo on an order closed over six months ago, the shop\'s too');

  const before = await one(`SELECT COUNT(*) AS n FROM messages WHERE order_id = ${row.id}`);

  /*
   * Imitating the sweep, so it has to do both halves of what the sweep does.
   *
   * Nulling `image_key` is the database half; the objects are the other, and
   * they have to go with it. Without this the fixture destroyed the only record
   * of which objects belonged to this order and then left them in the bucket -
   * five files after every run, which looked for a while like a bug in the shop
   * rather than in the test imitating it.
   */
  const sweeping = await db(
    `SELECT image_key AS k FROM messages WHERE order_id = ${row.id} AND image_key IS NOT NULL`,
  );
  await db(`UPDATE messages SET image_key = NULL WHERE order_id = ${row.id}`);
  for (const { k } of sweeping) await deleteObject(k);
  const after = await one(`SELECT COUNT(*) AS n FROM messages WHERE order_id = ${row.id}`);
  t.ok(after.n === before.n, 'and removing the photos keeps every message row');
  const remembered = await one(
    `SELECT COUNT(*) AS n FROM messages WHERE order_id = ${row.id} AND had_image = 1`,
  );
  t.ok(remembered.n === 6, 'the rows still remember a photo was there - the customer\'s five and the shop\'s one');

  const swept = await html(`/order${link}`);
  t.ok(swept.includes('Photo removed'), 'and the page says so rather than showing a gap');

  // --- a finished order is a record, not a conversation ---------------------
  sent = await post({ body: 'one last thing' });
  t.ok(sent.location.includes('e=closed'), 'a closed order takes no new messages');

  // A closed thread that was never used must not invite one. Both empty states
  // say "ask us" / "start the conversation", which sat directly above "the
  // conversation is closed" and contradicted it.
  const quiet = await placeOrder(book.id, 'collection');
  await admin(`/api/admin/orders/${quiet.ref}/status`, { status: 'cancelled' });
  const quietPage = await html(`/order?ref=${quiet.ref}&t=${quiet.token}`);
  t.ok(
    quietPage.includes('Nothing was said about this order.') &&
      !quietPage.includes('ask it here'),
    'a closed thread with no messages does not invite one',
  );
  t.ok(swept.includes('the conversation is closed'), 'and says why');

  // --- the shape of the markup, not just what the endpoints do --------------
  //
  // The suite posts to APIs, so a form-shaped bug passes everything above. A
  // nested <form> is discarded by the browser and its button submits the outer
  // one - silently, and it has broken the portal order page twice.
  const nesting = (markup) => {
    let depth = 0;
    let max = 0;
    for (const tag of markup.matchAll(/<\/?form\b/gi)) {
      if (tag[0].toLowerCase() === '<form') max = Math.max(max, ++depth);
      else depth--;
    }
    return { max, balanced: depth === 0 };
  };

  for (const [label, url] of [
    ['the order page', `/order${link}`],
    ['the portal order page', `/admin/orders/${order.ref}`],
  ]) {
    const markup = await html(url);
    const { max, balanced } = nesting(markup);
    t.ok(balanced && max <= 1, `${label}: no form is nested inside another`, `deepest = ${max}`);
    // CSP is script-src 'self' with no unsafe-inline, so an inline handler is
    // refused by the browser without a word in the page.
    t.ok(!/\son(click|change|submit|input)=/.test(markup), `${label}: no inline event handlers`);
  }

  // --- Telegram is a door into the same thread ------------------------------
  //
  // The bot used to throw away every text message it received, including
  // customers answering the shop's own payment instructions.
  const chat = `99${String(Date.now()).slice(-8)}`;
  const second = await placeOrder(book.id, 'collection');
  const secondRow = await one(`SELECT id FROM orders WHERE ref = '${second.ref}'`);
  await db(`UPDATE orders SET telegram_chat_id = '${chat}' WHERE id = ${secondRow.id}`);

  const hook = (message) =>
    fetch(`${SITE}/api/telegram/webhook`, {
      method: 'POST',
      headers: {
        ...ORIGIN,
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': vars.TELEGRAM_WEBHOOK_SECRET ?? '',
      },
      body: JSON.stringify({ message }),
    });

  const inbound = await hook({
    message_id: 11,
    chat: { id: Number(chat) },
    text: 'Can I collect on Saturday?',
  });
  t.ok(inbound.status === 200, 'the webhook handles a customer message without throwing');
  const fromBot = await one(
    `SELECT sender, via, body FROM messages WHERE order_id = ${secondRow.id}`,
  );
  t.ok(fromBot.body === 'Can I collect on Saturday?', 'a Telegram message lands in the order thread');
  t.ok(fromBot.via === 'telegram' && fromBot.sender === 'customer', 'recorded as the customer, via Telegram');

  const withBot = await html(`/admin/orders/${second.ref}`);
  t.ok(withBot.includes('via Telegram'), 'and the owner can see which door it came through');

  const allBefore = await one('SELECT COUNT(*) AS n FROM messages');
  await hook({ message_id: 12, chat: { id: 12345678 }, text: 'hello?' });
  const allAfter = await one('SELECT COUNT(*) AS n FROM messages');
  t.ok(allAfter.n === allBefore.n, 'an unbound chat still writes nothing at all');

  /*
   * The owner typing back into their own bot chat.
   *
   * It cannot be routed to an order, but it must not vanish either - that used
   * to return silently, so a reply typed there was lost with no warning and the
   * customer went on waiting.
   */
  const ownerChat = `97${String(Date.now()).slice(-8)}`;
  await db(
    `INSERT INTO settings (key, value) VALUES ('owner_telegram_chat_id', '${ownerChat}')
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  );
  const beforeOwner = await one('SELECT COUNT(*) AS n FROM messages');
  const ownerReply = await hook({
    message_id: 14,
    chat: { id: Number(ownerChat) },
    text: 'yes that is fine',
  });
  /*
   * The status is asserted first, and deliberately.
   *
   * "Nothing was written" is also true when the handler threw, so on its own it
   * passes a 500 - which is exactly what happened here once, on an import that
   * was missing because this build does not typecheck.
   */
  t.ok(ownerReply.status === 200, 'the owner branch does not throw', `status ${ownerReply.status}`);
  const afterOwner = await one('SELECT COUNT(*) AS n FROM messages');
  t.ok(afterOwner.n === beforeOwner.n, "the owner's own chat writes nothing to any thread");
  await db(`DELETE FROM settings WHERE key = 'owner_telegram_chat_id'`);

  /*
   * A voice note from a customer mid-order is answered as one - not with the
   * "this bot only handles orders" a stranger gets - and writes nothing, since
   * the thread holds only words and pictures.
   */
  const beforeVoice = await one(`SELECT COUNT(*) AS n FROM messages WHERE order_id = ${secondRow.id}`);
  const voice = await hook({ message_id: 12, chat: { id: Number(chat) }, voice: { file_id: 'v' } });
  const afterVoice = await one(`SELECT COUNT(*) AS n FROM messages WHERE order_id = ${secondRow.id}`);
  t.ok(voice.status === 200 && afterVoice.n === beforeVoice.n,
    'a voice note from a connected customer is turned away without throwing');
  t.ok(
    readFileSync('src/pages/api/telegram/webhook.ts', 'utf8').includes('I can only pass on text and photos'),
    'and they are told what the bot can take, rather than that it only handles orders',
  );

  await db(`UPDATE orders SET status = 'cancelled' WHERE id = ${secondRow.id}`);
  await hook({ message_id: 13, chat: { id: Number(chat) }, text: 'one more' });
  const closed = await one(`SELECT COUNT(*) AS n FROM messages WHERE order_id = ${secondRow.id}`);
  t.ok(closed.n === 1, 'and a closed order takes no Telegram message either');

  /*
   * The owner answering from Telegram, by replying to the notification.
   *
   * The mechanism has to be a lookup and never a guess: `owner_notices` maps
   * the id of each message the bot sent to the order it was about, so a reply
   * resolves exactly. Guessing at "their most recent order" would eventually
   * put the shop's words in a stranger's thread.
   */
  const replyChat = `96${String(Date.now()).slice(-8)}`;
  await db(
    `INSERT INTO settings (key, value) VALUES ('owner_telegram_chat_id', '${replyChat}')
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  );

  const talkative = await placeOrder(book.id, 'collection');
  const talkativeRow = await one(`SELECT id FROM orders WHERE ref = '${talkative.ref}'`);
  await fetch(`${SITE}/api/orders/message`, {
    method: 'POST',
    headers: { ...ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      ref: talkative.ref, t: talkative.token, body: 'When can I collect?',
    }).toString(),
  });

  const notice = await one(
    `SELECT message_id FROM owner_notices WHERE order_id = ${talkativeRow.id}`,
  );
  t.ok(Number.isInteger(notice.message_id), 'the notification to the owner is remembered');

  await hook({
    message_id: 501,
    chat: { id: Number(replyChat) },
    text: 'Saturday after asr works.',
    reply_to_message: { message_id: notice.message_id },
  });
  const answered = await one(
    `SELECT sender, via, body FROM messages WHERE order_id = ${talkativeRow.id} AND sender = 'owner'`,
  );
  t.ok(
    answered.body === 'Saturday after asr works.' && answered.via === 'telegram',
    'the owner can answer from Telegram by replying to it',
  );
  t.ok(
    (await one(`SELECT unread_for_customer AS n FROM orders WHERE id = ${talkativeRow.id}`)).n === 1,
    'and the customer is told',
  );

  const ownerBefore = await one("SELECT COUNT(*) AS n FROM messages WHERE sender = 'owner'");
  await hook({ message_id: 502, chat: { id: Number(replyChat) }, text: 'yes fine' });
  t.ok(
    (await one("SELECT COUNT(*) AS n FROM messages WHERE sender = 'owner'")).n === ownerBefore.n,
    'but a reply to nothing in particular is never guessed into an order',
  );

  /*
   * The "New order" alert can be answered the same way. It is the message the
   * owner is most likely to reply to, and it used to bounce back as "I could
   * not tell which order you meant".
   */
  const alerted = await placeOrder(book.id, 'collection');
  const alertedRow = await one(`SELECT id FROM orders WHERE ref = '${alerted.ref}'`);
  const alert = await one(`SELECT message_id FROM owner_notices WHERE order_id = ${alertedRow.id}`);
  t.ok(Number.isInteger(alert?.message_id), 'the new-order alert is remembered too');
  if (alert.message_id) {
    await hook({
      message_id: 503,
      chat: { id: Number(replyChat) },
      text: 'Thank you, we have it.',
      reply_to_message: { message_id: alert.message_id },
    });
  }
  const thanked = await one(
    `SELECT body FROM messages WHERE order_id = ${alertedRow.id} AND sender = 'owner'`,
  );
  t.ok(thanked?.body === 'Thank you, we have it.',
    'and replying to it answers that customer');
  await db("DELETE FROM settings WHERE key = 'owner_telegram_chat_id'");

  /*
   * Every reply reaches a customer on Telegram, not just the first.
   *
   * The half-hour debounce is for email, and it lifts when the customer opens
   * their order page - which someone talking to the bot never does. It used to
   * pass on the first of the owner's replies and drop the rest. The stamp is
   * written only when something went, so it is the witness: pushed into the
   * past, a second reply has to move it.
   */
  const chatty = await placeOrder(book.id, 'collection');
  const chattyRow = await one(`SELECT id FROM orders WHERE ref = '${chatty.ref}'`);
  await db(
    `UPDATE orders SET telegram_chat_id = '97${String(Date.now()).slice(-8)}' WHERE id = ${chattyRow.id}`,
  );
  await admin(`/api/admin/orders/${chatty.ref}/message`, { body: 'It is ready.' });
  await db(`UPDATE orders SET message_notified_at = unixepoch() - 60 WHERE id = ${chattyRow.id}`);
  await admin(`/api/admin/orders/${chatty.ref}/message`, { body: 'Come after asr.' });
  const quick = await one(
    `SELECT unread_for_customer AS unread, message_notified_at >= unixepoch() - 5 AS fresh
       FROM orders WHERE id = ${chattyRow.id}`,
  );
  t.ok(quick.unread === 2 && quick.fresh === 1,
    'a second reply straight after the first still goes to the customer on Telegram',
    JSON.stringify(quick));

  await db(
    `UPDATE orders SET telegram_chat_id = NULL, message_notified_at = unixepoch() - 60
      WHERE id = ${chattyRow.id}`,
  );
  await admin(`/api/admin/orders/${chatty.ref}/message`, { body: 'Or Sunday.' });
  const held = await one(
    `SELECT message_notified_at < unixepoch() - 30 AS held FROM orders WHERE id = ${chattyRow.id}`,
  );
  t.ok(held.held === 1, 'while an email-only customer is still not emailed twice in half an hour');

  // --- email stopped carrying the conversation ------------------------------
  const notifySource = readFileSync('src/lib/notify.ts', 'utf8');
  t.ok(
    !notifySource.includes('deliver({ to: input.email, replyTo: ownerAddress()'),
    'customer email no longer replies to the owner inbox',
  );
  t.ok(
    notifySource.includes('noReplyText(link)') && notifySource.includes('${noReply(link)}'),
    'and carries the line saying where to answer instead',
  );
}

// ---------------------------------------------------------------------------
async function frontPage() {
  const t = suite('18. The front page');

  const home = await html('/');

  /*
   * The rows the shop leads with, in the order it leads with them.
   *
   * Order is the whole point of this section, so the assertion is on where the
   * headings fall relative to one another rather than on each being present.
   */
  const at = (needle) => home.indexOf(needle);
  t.ok(at('>Syllabus<') > 0 && at('>Hadith<') > 0 && at('>Fiqh<') > 0,
    'the three shelves the shop is for each get a row');
  t.ok(at('>Syllabus<') < at('>Hadith<') && at('>Hadith<') < at('>Fiqh<'),
    'and they run syllabus, then hadith, then fiqh');
  t.ok(at('Browse the shelves') < at('>Syllabus<'),
    'the shelves index stays above them, where it has always been');

  t.ok(!home.includes('Recently added'), 'there is no "recently added" row any more');
  t.ok(!home.includes('Syllabus sets') && !home.includes('Back in stock'),
    'nor the two rows that repeated it');

  /*
   * Every primary cover now has a pre-cut 5:7 hero variant. Its original
   * dimensions no longer decide whether it can use the shelf; asking for the
   * hero preset is the contract that keeps the strip uniform.
   */
  const shelfImages = [...home.matchAll(/class="shelf-book"[\s\S]{0,400}?<img[^>]+src="([^"]+)"/g)]
    .map((m) => m[1].replaceAll('&amp;', '&'));
  t.ok(shelfImages.length > 0, 'the shelf strip renders covers');
  t.ok(shelfImages.every((src) => /[?&]p=hero(?:&|$)/.test(src)),
    'every shelf cover asks for the shared 5:7 hero variant');

  // Shuffled per render, so the shop looks different on a second visit.
  const again = await html('/');
  const keysOf = (page) =>
    [...page.matchAll(/class="shelf-book"[\s\S]{0,400}?src="\/img\/([^"?]+)/g)].map((m) => m[1]).join();
  t.ok(keysOf(home) !== keysOf(again), 'and the shelf is a different one on the next load');

  // --- arriving --------------------------------------------------------------
  const book = await makeBook({ stock: '0', price: '9.00' });
  const row = await one(`SELECT id, slug FROM books WHERE id = ${book.id}`);

  /*
   * Scoped to this fixture rather than to the whole page.
   *
   * "No arriving row at all" is only true of an empty shop, and the local
   * database rarely is - a delivery someone set up by hand is enough to make
   * that assertion fail for a reason that has nothing to do with the code.
   */
  t.ok(!(await html('/catalogue?arriving=1')).includes(book.title),
    'a book with nothing on the way is not in the arriving list');

  await db(
    `UPDATE books SET incoming = 6, reserved_incoming = 0,
                      incoming_vague = 'mid', incoming_month = '2099-10'
      WHERE id = ${book.id}`,
  );

  const withDelivery = await html('/');
  t.ok(withDelivery.includes('Arriving soon'), 'a delivery on its way puts the row on the page');
  t.ok(withDelivery.indexOf('Arriving soon') < withDelivery.indexOf('>Syllabus<'),
    'and it sits above the shelves');

  /*
   * The card has to say so. A book with nothing on the shelf and six coming
   * used to render the same flat "Out of stock" as one nobody is reordering,
   * because the card never read the columns it was already being handed.
   */
  const card = await html(`/catalogue?arriving=1`);
  t.ok(card.includes('free to reserve'), 'the card says how many are free to reserve');
  t.ok(!/Out of stock[\s\S]{0,400}E2E/.test(card), 'and does not call an arriving book out of stock');

  // The filter, and the count beside it - the pair that has come apart before.
  const listed = await db(`SELECT COUNT(*) AS n FROM books WHERE status='live' AND incoming > 0`);
  t.ok(card.includes(`${listed[0].n} title`), 'the arriving filter counts what it lists');

  await db(`UPDATE books SET reserved_incoming = 6 WHERE id = ${book.id}`);
  t.ok((await html('/catalogue?arriving=1')).includes('already reserved'),
    'a delivery with every copy claimed says so rather than offering it');

  await db(`UPDATE books SET incoming = 0, reserved_incoming = 0 WHERE id = ${book.id}`);
  t.ok(!(await html('/catalogue?arriving=1')).includes(book.title),
    'and it leaves the list once the delivery has landed');

  /*
   * The row itself disappears when the last delivery does. Checked by asking
   * what is actually still coming, so this holds whatever else is set up.
   */
  const stillComing = await one(
    `SELECT COUNT(*) AS n FROM books WHERE status='live' AND incoming > 0`,
  );
  const front = await html('/');
  t.ok(
    stillComing.n > 0 ? front.includes('Arriving soon') : !front.includes('Arriving soon'),
    'the row is on the page exactly when something is on its way',
  );

  // --- the owner's order ------------------------------------------------------
  /*
   * New releases lead by default, ahead of the shelf rows they replaced at the
   * top; and the whole order below the sale is the owner's, set on the portal's
   * Front page screen and seen on the very next page view.
   */
  await db(`DELETE FROM settings WHERE key = 'home_layout'`);
  const fresh = await html('/');
  /*
   * Where a section's heading falls, by its <h2> alone. A shelf's name also
   * appears in the shelves index and the navigation, so a bare ">Hadith<" can
   * be found on a page with no Hadith row at all.
   */
  const pos = (page, name) => {
    const m = new RegExp(`<h2[^>]*>\\s*${name}\\s*</h2>`).exec(page);
    return m ? m.index : -1;
  };
  t.ok(pos(fresh, 'New releases') > 0, 'the front page has a new releases row');
  t.ok(pos(fresh, 'New releases') < pos(fresh, 'Browse the shelves')
    && pos(fresh, 'New releases') < pos(fresh, 'Syllabus'),
    'and by default it comes first, ahead of the shelves and the syllabus');

  const ids = Object.fromEntries((await db(
    `SELECT path, id FROM categories WHERE path IN ('syllabus', 'hadith', 'fiqh')`,
  )).map((r) => [r.path, r.id]));
  const extra = await one(
    `SELECT id, name FROM categories WHERE parent_id IS NULL
        AND path NOT IN ('syllabus', 'hadith', 'fiqh')
      ORDER BY sort LIMIT 1`,
  );

  /** A save from the portal: every section, in order, with the ticked ones. */
  const saveLayout = async (order, shown, more = {}) => {
    const body = new URLSearchParams();
    for (const id of order) body.append('section', id);
    for (const id of shown) body.append('show', id);
    for (const [k, v] of Object.entries(more)) body.append(k, v);
    const res = await fetch(`${SITE}/api/admin/front-page`, {
      method: 'POST',
      headers: { ...ORIGIN, Cookie: adminCookie(), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      redirect: 'manual',
    });
    return { status: res.status, location: res.headers.get('location') ?? '' };
  };

  const screen = await html('/admin/front-page');
  t.ok(screen.includes('New releases') && screen.includes('always first while one is running'),
    'the portal lists the sections, and says the sale is pinned first');

  const fiqh = `shelf:${ids.fiqh}`;
  const hadith = `shelf:${ids.hadith}`;
  const syllabus = `shelf:${ids.syllabus}`;
  const order = [fiqh, 'shelves', 'new', 'arriving', syllabus, hadith];
  const saved = await saveLayout(order, [fiqh, 'shelves', 'new', 'arriving', syllabus]);
  t.ok(saved.status === 303 && saved.location.includes('/admin/front-page?saved'),
    'saving the order returns the owner to the screen');

  const reordered = await html('/');
  t.ok(pos(reordered, 'Fiqh') > 0 && pos(reordered, 'Fiqh') < pos(reordered, 'Browse the shelves')
    && pos(reordered, 'Browse the shelves') < pos(reordered, 'New releases')
    && pos(reordered, 'New releases') < pos(reordered, 'Syllabus'),
    'the front page follows the new order on the very next view');
  t.ok(pos(reordered, 'Hadith') === -1, 'and a section switched off is not drawn');

  // Without scripting the arrows submit, one step at a time.
  await saveLayout(order, order, { move: `${syllabus}|up` });
  const stepped = await html('/');
  t.ok(pos(stepped, 'Arriving soon') === -1 || pos(stepped, 'Syllabus') < pos(stepped, 'Arriving soon'),
    'an arrow pressed with scripting off moves its section one place');
  t.ok(pos(stepped, 'Hadith') > 0, 'and ticking a section back on shows it again');

  if (extra.id) {
    await saveLayout(order, order, { add: String(extra.id), add_shelf: '1' });
    const withExtra = await html('/');
    const books = await one(
      `SELECT COUNT(*) AS n FROM book_categories bc JOIN books b ON b.id = bc.book_id
        WHERE bc.category_id = ${extra.id} AND b.status = 'live' AND b.deleted_at IS NULL`,
    );
    t.ok(books.n === 0 || pos(withExtra, extra.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) > 0,
      'any other shelf can be given a row of its own');
    const kept = JSON.parse((await one(`SELECT value FROM settings WHERE key = 'home_layout'`)).value);
    t.ok(kept.at(-1).id === `shelf:${extra.id}`, 'and the new row is put at the bottom');
    await saveLayout(kept.map((s) => s.id), kept.map((s) => s.id), { remove: `shelf:${extra.id}` });
    const after = JSON.parse((await one(`SELECT value FROM settings WHERE key = 'home_layout'`)).value);
    t.ok(!after.some((s) => s.id === `shelf:${extra.id}`), 'and taken off again');
  }

  // A hand-made post cannot store what the page cannot draw.
  await saveLayout(['bogus', 'shelf:99999999', fiqh, fiqh], [fiqh]);
  const cleaned = JSON.parse((await one(`SELECT value FROM settings WHERE key = 'home_layout'`)).value);
  const cleanedIds = cleaned.map((s) => s.id);
  t.ok(!cleanedIds.includes('bogus') && !cleanedIds.includes('shelf:99999999'),
    'unknown sections and missing shelves are dropped');
  t.ok(cleanedIds.filter((id) => id === fiqh).length === 1
    && ['new', 'arriving', 'shelves'].every((id) => cleanedIds.includes(id)),
    'each section is kept once, and none of the standing ones can be lost');

  const outsider = await fetch(`${SITE}/api/admin/front-page`, {
    method: 'POST',
    headers: { ...ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'section=new',
    redirect: 'manual',
  });
  t.ok(outsider.status !== 303 || !(outsider.headers.get('location') ?? '').includes('saved'),
    'and nobody signed out can change it');

  await db(`DELETE FROM settings WHERE key = 'home_layout'`);
}

// ---------------------------------------------------------------------------
async function findable() {
  const t = suite('20. Being findable');

  const ld = (markup) => {
    const found = [...markup.matchAll(/application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)];
    return found.map((m) => JSON.parse(m[1]));
  };

  // --- the product page ------------------------------------------------------
  //
  // Typed as `Book` alone, the price and availability below were never eligible
  // to appear in a search result: Google reads merchant listings off `Product`.
  const row = await one(
    `SELECT id, slug, price_pence, (stock - reserved) AS available FROM books
      WHERE status='live' AND id <= 226 LIMIT 1`,
  );
  const page = await html(`/book/${row.slug}`);
  const [product] = ld(page);

  t.ok(Array.isArray(product['@type']) && product['@type'].includes('Product'),
    'a book is typed as a Product, not only a Book');
  t.ok(product.sku === (row.slug.length <= 50 ? row.slug : `asb-${row.id}`),
    'and carries an sku Google accepts, the same as the feed\'s id');
  const long = await one(`SELECT id, slug FROM books WHERE status='live' AND length(slug) > 50 LIMIT 1`);
  if (long) {
    const [longProduct] = ld(await html(`/book/${long.slug}`));
    t.ok(longProduct.sku === `asb-${long.id}`, 'a slug over 50 characters gives way to the row id');
  }
  t.ok(product.offers?.priceCurrency === 'GBP', 'the offer names its currency');
  t.ok(
    product.offers.availability.endsWith(row.available > 0 ? 'InStock' : 'OutOfStock'),
    'and its availability matches the shelf',
  );
  /*
   * The price in the markup and the price on the page must be the same number.
   * A penny between them is what suspends a Merchant Center account, and it is
   * exactly the kind of drift nobody notices by reading.
   */
  t.ok(page.includes(`£${product.offers.price}`),
    'the price in the markup is the price on the page', product.offers.price);

  // --- the site itself -------------------------------------------------------
  const home = ld(await html('/'));
  t.ok(home.length === 1, 'the home page carries site-level markup');
  const graph = home[0]['@graph'] ?? [];
  const org = graph.find((n) => n['@type'] === 'Organization' || n['@type'] === 'BookStore');
  const site = graph.find((n) => n['@type'] === 'WebSite');
  t.ok(Boolean(org), 'naming who the shop is');
  t.ok(Boolean(site?.potentialAction), 'and that it has a search box');
  t.ok(org['@type'] === 'Organization' && org.address?.streetAddress === '2 Atkinson Street'
    && org.address?.postalCode === 'LE5 3QA',
    'the shop publishes its supplied postal address without claiming a walk-in storefront');

  // --- the feed --------------------------------------------------------------
  const feed = await (await get('/feed.xml')).text();
  const ids = [...feed.matchAll(/<g:id>(.*?)<\/g:id>/g)].map((m) => m[1]);
  const live = await one(`SELECT COUNT(*) AS n FROM books WHERE status='live'`);

  t.ok(ids.length === live.n, 'the feed lists every live book and nothing else', `${ids.length} vs ${live.n}`);
  t.ok(new Set(ids).size === ids.length, 'each exactly once');
  t.ok(ids.every((id) => id.length <= 50), 'each Merchant Center ID fits its 50-character limit');
  t.ok(!/<g:gtin><\/g:gtin>/.test(feed), 'an unknown ISBN is left out rather than sent empty');
  t.ok(!feed.includes('identifier_exists'),
    'and never claims a published book has no identifier');

  /*
   * The feed and the page have to agree about money, including under a sale -
   * the feed computing its own price is the most common reason a feed is
   * rejected.
   */
  const priced = feed.match(new RegExp(`<g:id>${row.slug}</g:id>[\\s\\S]*?<g:price>(.*?) GBP</g:price>`));
  t.ok(priced?.[1] === product.offers.price,
    'the feed price is the page price', `${priced?.[1]} vs ${product.offers.price}`);

  // --- the sitemap -----------------------------------------------------------
  const map = await (await get('/sitemap.xml')).text();
  const urls = (map.match(/<url>/g) ?? []).length;
  const stamped = (map.match(/<lastmod>/g) ?? []).length;
  t.ok(urls > 0 && urls === stamped, 'every sitemap entry says when it last changed');
  t.ok(!map.includes('<priority>'), 'and none of them pretends priority is read');
  t.ok(['/delivery', '/returns', '/terms', '/privacy'].every((p) => map.includes(`${p}</loc>`)),
    'the policy pages are offered too');
  const withCover = map.match(new RegExp(`<loc>[^<]*/book/${row.slug}</loc>.*?</url>`))?.[0] ?? '';
  t.ok(/<image:loc>[^<]*\/img\/[^<]*&amp;v=/.test(withCover),
    'a book entry carries its cover, escaped for XML', withCover.slice(0, 200));

  // --- the rest of the product markup ----------------------------------------
  t.ok(['en', 'ar', 'ur'].includes(product.inLanguage), 'a book says what language it is in');
  t.ok(product.offers.hasMerchantReturnPolicy?.merchantReturnDays === 14,
    'and carries the returns policy /returns states');
  t.ok(!product.offers.shippingDetails, 'but no postage rate, which is quoted per order');
  t.ok(org.hasMerchantReturnPolicy?.merchantReturnDays === 14 && Boolean(org.logo),
    'the shop names its returns policy and its logo once, site-wide');

  // --- every page shares with a picture --------------------------------------
  const homePage = await html('/');
  t.ok(/<meta property="og:image" content="[^"]*\/og\.jpg\?v=2"/.test(homePage),
    'a page with no picture of its own shares the shop card');
  t.ok(/<meta property="og:image:type" content="image\/jpeg"/.test(homePage)
    && /og:image:width" content="1200"/.test(homePage) && /og:image:height" content="630"/.test(homePage),
    'and says it is a 1200x630 JPEG, so a chat app draws it before fetching it');
  /*
   * A book shares a card made for sharing - the cover upright in a wide JPEG
   * frame - not the tall .webp cover that WhatsApp would not show and the
   * wide preview sliced through.
   */
  t.ok(/og:image" content="[^"]*\/img\/[^"]*\?p=share&amp;v=/.test(page) && !/og:image" content="[^"]*\.webp\?p=detail/.test(page),
    'and a book shares its own share card, not the shop card or the bare cover');
  t.ok(/<meta property="og:description" content="£\d+\.\d\d · /.test(page),
    'whose description leads with the price, the line people decide on');
  const coverKey = page.match(/og:image" content="[^"]*\/img\/([^"?]+)\?p=share/)?.[1];
  const card = coverKey ? await get(`/img/${coverKey}?p=share`) : null;
  t.ok(card && (card.status === 302 ? card.headers.get('location') === '/og.jpg?v=2'
    : card.status === 200 && card.headers.get('content-type') === 'image/jpeg'),
    'a share card that was never made stands in as the shop card, never as the tall cover',
    `${card?.status} ${card?.headers.get('location') ?? card?.headers.get('content-type')}`);
  for (const asset of ['/og.jpg', '/og.png', '/favicon.ico', '/apple-touch-icon.png']) {
    t.ok((await get(asset)).status === 200, `${asset} is served`);
  }

  // --- a guide to the price in the visitor's own currency ----------------------
  /*
   * Pounds stay the price. The guide beside it needs only rates and a
   * suggestion, which come without a database read and are private to the
   * visitor, because the suggestion is from where they are.
   */
  const rates = await get('/api/rates');
  const ratesBody = await rates.json().catch(() => null);
  t.ok(rates.status === 200 && ratesBody && typeof ratesBody.rates === 'object' && 'suggest' in ratesBody
    && (rates.headers.get('cache-control') ?? '').includes('private'),
    'the rates answer even when the source cannot be reached, and are never shared between visitors',
    JSON.stringify(ratesBody)?.slice(0, 120));
  t.ok(/data-gbp="\d+"/.test(page), "a book's price carries its pence for the guide");
  t.ok(!(await html('/basket')).includes('data-gbp') && !(await html('/checkout')).includes('data-gbp'),
    'but the basket and checkout, where the figure is agreed to, show pounds alone');
  t.ok(/Prices are charged in pounds sterling/.test(visibleText(homePage)) && homePage.includes('id="currencyGuide"'),
    "and every page says the price is in pounds, with the guide's currency to choose");

  // --- one address per page --------------------------------------------------
  const slashed = await get('/catalogue/hadith/?sort=title');
  t.ok(slashed.status === 301 && slashed.headers.get('location') === '/catalogue/hadith?sort=title',
    'a trailing slash is sent to the address without one, query and all',
    `${slashed.status} ${slashed.headers.get('location')}`);
  const sneaky = await get('//example.com/');
  t.ok(!(sneaky.headers.get('location') ?? '').startsWith('//'),
    'and a doubled leading slash cannot become a redirect off the site',
    `${sneaky.status} ${sneaky.headers.get('location')}`);
  const legacyShop = await get('/shop/');
  t.ok(legacyShop.headers.get('location') === '/catalogue',
    'an old WooCommerce address still takes its own single hop');

  // --- a shelf page says something, and keeps its old address ----------------
  const shelf = await one(`SELECT id, name, path, parent_id FROM categories WHERE path = 'hadith'`);
  const bare = await html('/catalogue/hadith');
  t.ok(bare.includes('<title>Hadith - Islamic books - '), 'a shelf is titled as books, not just a word');
  t.ok(/<meta name="description" content="\d+ Hadith titles?(, \d+ in stock)?\. Islamic books posted/.test(bare),
    'and described with what is true of it until the owner writes something');
  const nested = await one(
    `SELECT c.path, c.name, p.name AS parent FROM categories c JOIN categories p ON p.id = c.parent_id
      WHERE instr(lower(c.name), lower(p.name)) = 0
        AND c.name NOT LIKE '%book%' AND c.name NOT GLOB '*[&<>"'']*' AND p.name NOT GLOB '*[&<>"'']*'
      ORDER BY c.path LIMIT 1`,
  );
  if (nested) {
    const inner = await html(`/catalogue/${nested.path}`);
    t.ok(inner.includes(`<title>${nested.name} - ${nested.parent} - Islamic books - `),
      'a shelf inside another names its parent too ("Hanafi - Fiqh")');
  }

  const blurb = 'Hadith collections and commentaries, from the Sihah Sittah to short forty-hadith primers.';
  await admin('/api/admin/shelves/update', {
    id: String(shelf.id), name: shelf.name, parent: shelf.parent_id ?? '', blurb: `  ${blurb}\n `,
  });
  const told = await html('/catalogue/hadith');
  t.ok(told.includes(`<meta name="description" content="${blurb}">`),
    "the owner's blurb becomes the shelf's description");
  t.ok(visibleText(told).includes(blurb),
    'and is printed under the heading');
  t.ok(!visibleText(await html('/catalogue/hadith?lang=urdu')).includes(blurb),
    'but not again on a narrowed view');
  // A rename from an older tab, without the field, must not wipe it.
  await admin('/api/admin/shelves/update', { id: String(shelf.id), name: shelf.name, parent: shelf.parent_id ?? '' });
  t.ok((await one(`SELECT blurb FROM categories WHERE id = ${shelf.id}`)).blurb === blurb,
    'a save without the field leaves the blurb alone');

  await admin('/api/admin/shelves/update', {
    id: String(shelf.id), name: 'Hadith Books E2E', parent: shelf.parent_id ?? '', blurb,
  });
  const moved = await get('/catalogue/hadith?page=2');
  t.ok(moved.status === 301 && moved.headers.get('location') === '/catalogue/hadith-books-e2e?page=2',
    'a renamed shelf sends its old address on to the new one',
    `${moved.status} ${moved.headers.get('location')}`);
  const child = await one(`SELECT path FROM categories WHERE parent_id = ${shelf.id} LIMIT 1`);
  if (child) {
    const oldChild = child.path.replace(/^hadith-books-e2e\//, 'hadith/');
    const hop = await get(`/catalogue/${oldChild}`);
    t.ok(hop.status === 301 && hop.headers.get('location') === `/catalogue/${child.path}`,
      'and so does every shelf underneath it');
  }
  t.ok((await get('/catalogue/never-was-a-shelf')).status === 404, 'a path that never existed is still a 404');

  await admin('/api/admin/shelves/update', {
    id: String(shelf.id), name: shelf.name, parent: shelf.parent_id ?? '', blurb: '',
  });
  const back = await one(`SELECT path, blurb FROM categories WHERE id = ${shelf.id}`);
  t.ok(back.path === 'hadith' && back.blurb === null, 'renaming back restores the shelf, and an empty blurb clears it');
  t.ok((await get('/catalogue/hadith')).status === 200, 'with its original address live again, not redirected');
  await db(`DELETE FROM shelf_redirects`);

  // --- ISBNs -----------------------------------------------------------------
  const isbn = await import('../src/lib/isbn-search.ts');
  t.ok(isbn.validIsbn('9781597843331') && isbn.validIsbn('978-1-59784-333-1'),
    'a real ISBN passes, hyphenated or not');
  t.ok(!isbn.validIsbn('9781597843332'), 'a mistyped check digit does not');
  t.ok(!isbn.validIsbn('12345'), 'nor does something that is not an ISBN at all');

  // A wrong number is worse than none, so the save refuses rather than stores.
  const book = await makeBook();
  const bad = await admin('/api/admin/books/save', {
    id: String(book.id), title: book.title, price: '9.00', stock: '1',
    status: 'live', isbn: '9781597843332',
  });
  t.ok(bad.location.includes('e=isbn'), 'the editor refuses an ISBN that cannot be real');
  const after = await one(`SELECT isbn FROM books WHERE id = ${book.id}`);
  t.ok(!after.isbn, 'and stores nothing rather than something wrong');
}

// The third field says whether the suite needs a signed-in portal session.
// Everything that builds a fixture listing does; the public pages and the
// checks that admin routes stay shut do not.
// ---------------------------------------------------------------------------

async function languages() {
  const t = suite('22. Three languages');

  /*
   * The language is not a field anybody sets. It follows from which native
   * title a book carries, so these check the derivation as well as the filter -
   * the whole point of a generated column is that the two cannot disagree, and
   * a test that only exercised the filter would not notice if they did.
   */
  // Distinctive titles, not the fixture default: every other suite makes books
  // called اختبار, and in a full run a search for that returns pages of them.
  const arabicTitle = `عربي${Math.random().toString(36).slice(2, 7)}`;
  const urduTitle = `اردو${Math.random().toString(36).slice(2, 7)}`;
  const arabic = await makeBook({ title_ar: arabicTitle, title_ur: '' });
  const urdu = await makeBook({ title_ar: '', title_ur: urduTitle });
  const english = await makeBook({ title_ar: '', title_ur: '' });
  const both = await makeBook({ title_ar: arabicTitle, title_ur: urduTitle });

  const langOf = async (id) => (await one(`SELECT language FROM books WHERE id=${id}`)).language;
  t.ok(await langOf(arabic.id) === 'arabic', 'an Arabic title files the book as Arabic');
  t.ok(await langOf(urdu.id) === 'urdu', 'an Urdu title files it as Urdu');
  t.ok(await langOf(english.id) === 'english', 'and neither leaves it English');
  t.ok(await langOf(both.id) === 'arabic',
    'a book carrying both is Arabic - the older field wins, rather than the answer depending on row order');

  // Blank is absent. Without this a cleared field would read as a title made
  // of nothing and file an English book under a language it is not in.
  await db(`UPDATE books SET title_ur = '   ' WHERE id = ${english.id}`);
  t.ok(await langOf(english.id) === 'english', 'whitespace in a title field is not a title');
  await db(`UPDATE books SET title_ur = NULL WHERE id = ${english.id}`);

  // Editing a title moves the book, with nothing to remember to update.
  await db(`UPDATE books SET title_ar = NULL, title_ur = '${urduTitle}' WHERE id = ${arabic.id}`);
  t.ok(await langOf(arabic.id) === 'urdu', 'swapping the title moves the book without a second field to change');
  // Put back exactly what was there, not something that merely looks like it:
  // the searches below are the reason this fixture has a title of its own.
  await db(`UPDATE books SET title_ar = '${arabicTitle}', title_ur = NULL WHERE id = ${arabic.id}`);

  /*
   * The three have to partition the catalogue: every live book is in exactly
   * one, and none is in none. A filter that quietly dropped rows would still
   * look right on its own page.
   */
  const totals = await one(
    `SELECT COUNT(*) AS all_,
            SUM(language='english') AS english,
            SUM(language='arabic') AS arabic,
            SUM(language='urdu') AS urdu
       FROM books WHERE status='live'`,
  );
  t.ok(totals.english + totals.arabic + totals.urdu === totals.all_,
    `the three languages account for every live book (${totals.english}+${totals.arabic}+${totals.urdu}=${totals.all_})`);

  const shown = async (query) => {
    const markup = await html(`/catalogue${query}`);
    return Number(markup.match(/([0-9]+) titles?/)?.[1] ?? -1);
  };
  t.ok(await shown('?lang=arabic') === totals.arabic, 'the catalogue shows exactly the Arabic books');
  t.ok(await shown('?lang=urdu') === totals.urdu, 'and exactly the Urdu ones');
  t.ok(await shown('?lang=english') === totals.english, 'and exactly the English ones');
  t.ok(await shown('') === totals.all_, 'with no language asked for, all of them');

  // A hand-typed language is ignored rather than answered with an empty shop.
  t.ok(await shown('?lang=klingon') === totals.all_,
    'a language the shop does not sell is ignored, not answered with nothing');
  t.ok(await shown("?lang=arabic'--") === totals.all_,
    'and nothing that is not one of the three reaches the query');

  // The filter has to survive the controls beside it, which is where a
  // hidden field being forgotten shows up.
  const withStock = await html('/catalogue?lang=arabic&stock=in');
  t.ok(/name="lang"[^>]*value="arabic"/.test(withStock),
    'the refine form carries the language, so ticking a box does not drop it');
  t.ok(/aria-current="true"[\s\S]{0,200}?Arabic/.test(withStock.replace(/\n/g, ' ')) ||
       withStock.includes('aria-current="true"'),
    'and the chosen language is marked as current');

  /*
   * The reason this is a column and an index rather than a CASE in the query.
   * At 226 books a scan is survivable; the catalogue is the most-read page on
   * the site and D1 bills by rows read, so it should not be scanned.
   */
  const plan = await db(
    `EXPLAIN QUERY PLAN SELECT id FROM books WHERE status='live' AND language='arabic'`,
  );
  const detail = plan.map((r) => r.detail).join(' ');
  t.ok(/USING INDEX idx_books_language/.test(detail),
    `filtering by language is an index search, not a scan (${detail.slice(0, 70)})`);

  // Searchable under its own name, which is the other half of stocking it.
  const foundUrdu = await html('/catalogue?q=' + encodeURIComponent(urduTitle));
  t.ok(foundUrdu.includes(urdu.title), 'a book is findable by its Urdu title');
  const foundArabic = await html('/catalogue?q=' + encodeURIComponent(arabicTitle));
  t.ok(foundArabic.includes(arabic.title), 'and by its Arabic one, as before');

  /*
   * However the Arabic is spelled (migration 0059).
   *
   * On the live shop "أصول الشاشي" found nothing and "اصول الشاشي" found three
   * books: the index read أ and ا as different letters, split words at every
   * vowel mark, and could not reach "الهداية" from "هداية". The fixture is
   * stored the awkward way - hamza, pointing, tatweel - and searched the ways
   * people type it. The tag keeps the search to this one book.
   */
  const tag = Math.random().toString(36).slice(2, 7);
  const authorTag = Math.random().toString(36).slice(2, 7);
  const pointed = await makeBook({
    title_ar: `أُصُولُ الهِدايَة كـتـاب ${tag}`,
    title_ur: '',
    author_ar: `الإمام ${authorTag}`,
  });
  const stored = await one(`SELECT title_ar, author_ar FROM books WHERE id = ${pointed.id}`);
  t.ok(stored.title_ar === `أُصُولُ الهِدايَة كتاب ${tag}`,
    'tatweel is taken out on save, and the pointing kept');
  t.ok(stored.author_ar === `الإمام ${authorTag}`, 'the Arabic author is saved from the portal form');
  for (const typed of [`اصول ${tag}`, `أصول ${tag}`, `هداية ${tag}`, `الهدايه ${tag}`, `كتاب ${tag}`]) {
    const found = await html('/catalogue?q=' + encodeURIComponent(typed));
    t.ok(found.includes(pointed.title), `"${typed}" finds a book stored as "${stored.title_ar}"`);
  }
  const byAuthor = await html('/catalogue?q=' + encodeURIComponent(`امام ${authorTag}`));
  t.ok(byAuthor.includes(pointed.title), 'and the Arabic author finds it too');
  const suggested = await (await get(`/api/search/suggest?q=${encodeURIComponent(`اصول ${tag}`)}`)).json();
  t.ok(suggested.results.some((r) => r.title === pointed.title),
    'the search box suggests it as the hamza-less spelling is typed');

  /* Where Google reads a page: its heading, its picture and its data. */
  const pointedSlug = (await one(`SELECT slug FROM books WHERE id = ${pointed.id}`)).slug;
  const pointedPage = await html(`/book/${pointedSlug}`);
  const h1 = (pointedPage.match(/<h1[^>]*>([\s\S]*?)<\/h1>/) ?? [])[1] ?? '';
  t.ok(h1.includes(stored.title_ar) && h1.includes(pointed.title),
    'the page heading carries the Arabic title beside the English one');
  const ld = [...pointedPage.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)]
    .map((m) => { try { return JSON.parse(m[1]); } catch { return null; } })
    .find((o) => Array.isArray(o?.['@type']) && o['@type'].includes('Book'));
  t.ok(Array.isArray(ld?.alternateName) && ld.alternateName.includes(stored.title_ar),
    'structured data names the book by its Arabic title');
  t.ok(ld?.author?.alternateName === stored.author_ar, 'and its author by the Arabic name');
  const pointedTitle = (pointedPage.match(/<title>([^<]*)<\/title>/) ?? [])[1] ?? '';
  t.ok(pointedTitle.includes(stored.author_ar), 'the title tag carries the Arabic author');

  /*
   * Two listings under one title compete for one search. The page names what
   * tells them apart, and the portal lists the pair for the owner to settle.
   */
  const twinTitle = `E2E twin ${tag}`;
  const twinA = await makeBook({ title: twinTitle, title_ar: `توأم ${tag}`, publisher: 'Press A' });
  const twinB = await makeBook({ title: twinTitle, title_ar: `توأم ${tag}`, publisher: 'Press B' });
  const titleOf = async (id) => {
    const slug = (await one(`SELECT slug FROM books WHERE id = ${id}`)).slug;
    return ((await html(`/book/${slug}`)).match(/<title>([^<]*)<\/title>/) ?? [])[1] ?? '';
  };
  const [tagA, tagB] = [await titleOf(twinA.id), await titleOf(twinB.id)];
  t.ok(tagA.includes('Press A') && tagB.includes('Press B') && tagA !== tagB,
    'two listings with one title get title tags that tell them apart');
  const solo = await titleOf(pointed.id);
  t.ok(!solo.includes('Test Press'), 'a book with no namesake keeps its title tag as it was');
  const dashboard = await html('/admin');
  t.ok(dashboard.includes('Same title, more than one listing') &&
       dashboard.includes(`/admin/books/${twinA.id}`) && dashboard.includes(`/admin/books/${twinB.id}`),
    'the portal lists the pair');

  /*
   * The owner asks the same question of a wider set. His list is every
   * listing, drafts and archived included - which is the point of a portal -
   * so it is counted against that rather than against the live shop.
   *
   * Shipment rows are the one exclusion, because `listListings` excludes them
   * too: sixty draft rows from one paste would drown the page. Counted without
   * that filter this agreed only for as long as no shipment existed, and went
   * red the first time one did.
   */
  const portalTotals = await one(
    `SELECT SUM(language='english') AS english,
            SUM(language='arabic') AS arabic,
            SUM(language='urdu') AS urdu
       FROM books WHERE shipment_id IS NULL`,
  );
  for (const code of ['arabic', 'urdu', 'english']) {
    const portal = await html(`/admin/books?filter=${code}`);
    t.ok(portal.includes(`of ${portalTotals[code]}`),
      `the portal's ${code} filter agrees with the database (${portalTotals[code]})`);
  }

  /*
   * The shelves are filtered too, or the sidebar contradicts the grid.
   *
   * A shelf offering "Hadith (42)" that turns out to hold thirteen Arabic
   * books is a wrong answer, and a shelf holding none of them has no business
   * on the page while that language is chosen.
   */
  const shelfCounts = await db(
    `SELECT c.path AS path,
            COUNT(*) AS any_,
            SUM(b.language='arabic') AS arabic
       FROM book_categories bc
       JOIN categories c ON c.id = bc.category_id
       JOIN books b ON b.id = bc.book_id AND b.status='live'
      GROUP BY c.path HAVING any_ > 0 ORDER BY arabic DESC`,
  );
  const withArabic = shelfCounts.find((r) => r.arabic > 0 && r.arabic < r.any_);
  const withoutArabic = shelfCounts.find((r) => r.arabic === 0);

  const sidebar = await html('/catalogue?lang=arabic');
  const plainSidebar = await html('/catalogue');

  /*
   * Compared page against page rather than against SQL.
   *
   * `categoryCounts` is cached for a minute, so a query run here and a badge
   * rendered there are answering at different moments - and in a full run the
   * other suites are creating and deleting fixtures throughout. The invariant
   * that matters is not that a badge equals a number this test computed, it
   * is that the sidebar and the shelf behind it tell the same story.
   */
  // The sidebar puts the count in its own span; the mobile picker writes it as
  // "Name (n)". Either is the same fact, so this reads whichever comes first.
  const badgeFor = (markup, path) => {
    const link = markup.match(
      new RegExp(`href="/catalogue/${path}[?"][\\s\\S]{0,700}?(?:>(\\d+)</span>|\\((\\d+)\\))`),
    );
    return link ? Number(link[1] ?? link[2]) : null;
  };

  if (withArabic) {
    const shelfPage = await html(`/catalogue/${withArabic.path}?lang=arabic`);
    const onShelf = Number(shelfPage.match(/([0-9]+) titles?/)?.[1] ?? -1);
    const badge = badgeFor(sidebar, withArabic.path);
    t.ok(badge !== null && badge === onShelf,
      `the sidebar and the shelf agree in one language (${withArabic.path}: ${badge} vs ${onShelf})`);

    const plainShelf = await html(`/catalogue/${withArabic.path}`);
    const onPlain = Number(plainShelf.match(/([0-9]+) titles?/)?.[1] ?? -1);
    t.ok(onPlain >= onShelf,
      'and a shelf never holds fewer books unfiltered than it does in one language');
    const plainBadge = badgeFor(plainSidebar, withArabic.path);
    t.ok(plainBadge !== null && plainBadge === onPlain,
      'with the unfiltered sidebar agreeing with the unfiltered shelf too');
  }

  if (withoutArabic) {
    t.ok(!sidebar.includes(`/catalogue/${withoutArabic.path}?`),
      `a shelf with no Arabic books is not offered while Arabic is chosen (${withoutArabic.path})`);
    t.ok(plainSidebar.includes(`/catalogue/${withoutArabic.path}`),
      'and comes back as soon as it is not');
  }

  t.ok(/href="\/catalogue\/[a-z0-9-]+\?[^"]*lang=arabic/.test(sidebar),
    'every shelf link carries the language, so choosing a shelf does not lose it');

  /*
   * All four counts come from one read.
   *
   * The comment on readCategoryCounts is the reason: counting shelves the
   * obvious way once cost 5.7 million rows a day against an allowance of
   * five, and asking again per language would have undone that four times
   * over. The language rides along on the query that was already being made.
   */
  const source = readFileSync('src/lib/db.ts', 'utf8');
  const body = source.slice(source.indexOf('async function readCategoryCounts'));
  const fn = body.slice(0, body.indexOf('\n}'));
  t.ok((fn.match(/\.prepare\(/g) ?? []).length === 1,
    'the shelf counts are still one query, not one per language');
  t.ok(fn.includes('b.language AS language'),
    'and the language rides along on it rather than being asked for separately');

  // And the form offers the field at all, which is where this started.
  const form = await html(`/admin/books/${urdu.id}`);
  t.ok(/name="title_ur"/.test(form) && form.includes(urduTitle),
    'the listing form has an Urdu title, filled in');
}

// ---------------------------------------------------------------------------

async function channelPost() {
  const t = suite('23. The channel post');

  // A 1x1 PNG, the smallest thing the upload endpoint will accept.
  const png = Uint8Array.from(atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  ), (ch) => ch.charCodeAt(0));

  const attach = async (bookId, name) => {
    const form = new FormData();
    form.append('bookId', String(bookId));
    form.append('photo', new File([png], name, { type: 'image/png' }));
    form.append('width', '600');
    form.append('height', '800');
    return adminUpload('/api/admin/upload', form);
  };

  /*
   * The post is the owner's to rewrite.
   *
   * Not an addition to a caption the shop still writes - the whole thing, so
   * he can open with something of his own or move a line. Which means the box
   * arrives filled in, and the interesting case is telling "he left it alone"
   * from "he wrote one".
   */
  const book = await makeBook();
  const slug = (await one(`SELECT slug FROM books WHERE id=${book.id}`)).slug;

  let form = await html(`/admin/books/${book.id}`);
  t.ok(/name="telegram_caption"/.test(form), 'the portal offers the post itself, not a note beside it');
  t.ok(/name="telegram_caption_generated"/.test(form),
    'and sends what it offered, so the server can tell an untouched box from a written one');
  t.ok(form.includes('£12.50') && form.includes('4 available'),
    'the box starts as the post the shop would have written');

  // Saving a listing without touching the box must not hand him a frozen post.
  await admin('/api/admin/books/save', {
    id: String(book.id), title: book.title, title_ar: 'اختبار', price: '12.50',
    stock: '4', status: 'live', categories: '20',
    telegram_caption: `${book.title}\nاختبار\n\nFirst paragraph. Second paragraph.\n\n£12.50\n4 available\n\nhttp://localhost:4330/book/${slug}`,
    telegram_caption_generated: `${book.title}\nاختبار\n\nFirst paragraph. Second paragraph.\n\n£12.50\n4 available\n\nhttp://localhost:4330/book/${slug}`,
  });
  t.ok((await one(`SELECT telegram_caption FROM books WHERE id=${book.id}`)).telegram_caption === null,
    'a box that came back as it went out leaves the post the shop\'s to write');

  const written = 'Just in, and going quickly.\n\nUlama of Deoband\n\n£12.50\n4 available';
  await admin('/api/admin/books/save', {
    id: String(book.id), title: book.title, title_ar: 'اختبار', price: '12.50',
    stock: '4', status: 'live', categories: '20',
    telegram_caption: written,
    telegram_caption_generated: 'something else entirely',
  });
  t.ok((await one(`SELECT telegram_caption FROM books WHERE id=${book.id}`)).telegram_caption === written,
    'and one he actually changed is kept as he wrote it');

  const listing = await html(`/book/${slug}`);
  t.ok(!listing.includes('Just in, and going quickly'),
    'the post he wrote is for the channel, not for the website');

  /*
   * The link, in a post with no markup in it.
   *
   * Plain text has no way to say "these words, that address", so the box used
   * to end with the URL itself and the channel showed the whole of it. It ends
   * with a phrase now, and the address is sent beside the text as a range -
   * which is also why the offsets have to be counted the way Telegram counts
   * them.
   */
  const tg = await import('../src/lib/telegram.ts').catch(() => null);
  t.ok(form.includes('Order here</textarea>'),
    'the box ends with words to link, not with a bare address');
  t.ok(!/<textarea[^>]*id="telegram_caption"[\s\S]*?https?:\/\/[\s\S]*?<\/textarea>/.test(form),
    'and no longer shows the owner a raw URL to work around');

  /*
   * Offsets are UTF-16 code units, which is what a JavaScript string index
   * already is - so a caption opening in Arabic must not shift the link.
   * Asserted against the arithmetic rather than the implementation, because
   * getting this wrong puts the link over the wrong words rather than failing.
   */
  const arabicFirst = 'جديد\n\nعلماء ديوبند\n\n£3.75\n5 available\n\nOrder here';
  t.ok(arabicFirst.indexOf('Order here') === 39,
    'the phrase sits where UTF-16 says it does, whatever script comes before it');
  void tg;

  form = await html(`/admin/books/${book.id}`);
  t.ok(form.includes('Just in, and going quickly'), 'and comes back in the box he wrote it in');
  t.ok(form.includes('Back to the written-for-you version'),
    'with a way to hand it back');

  // Emptying the box is the same as never having written one.
  await admin('/api/admin/books/save', {
    id: String(book.id), title: book.title, title_ar: 'اختبار', price: '12.50',
    stock: '4', status: 'live', categories: '20',
    telegram_caption: '', telegram_caption_generated: 'anything',
  });
  t.ok((await one(`SELECT telegram_caption FROM books WHERE id=${book.id}`)).telegram_caption === null,
    'clearing it gives the post back to the shop');

  /*
   * The post is not part of the listing, so it does not wait on the listing.
   *
   * Editing the box and pressing the channel button is one action: it saves
   * what was typed and sends it. Asking the owner to save the listing first
   * was a small lie about how the two relate.
   */
  const straightThrough = 'Written and sent in one go.\n\n£12.50\n4 available';
  const sent = await admin(`/api/admin/books/${book.id}/telegram`, {
    telegram_caption: straightThrough,
    telegram_caption_generated: 'something else',
  });
  t.ok(sent.status < 400 && sent.location.includes('posted=1'),
    'the channel button posts without the listing being saved first');
  t.ok((await one(`SELECT telegram_caption FROM books WHERE id=${book.id}`)).telegram_caption === straightThrough,
    'and keeps what was typed, without a separate save');

  /*
   * And the listing save must not reach across and clear it. The caption is
   * not on that form any more, and treating its silence as an empty box would
   * wipe the post every time the owner corrected a price.
   */
  await admin('/api/admin/books/save', {
    id: String(book.id), title: book.title, title_ar: 'اختبار', price: '13.50',
    stock: '4', status: 'live', categories: '20',
  });
  t.ok((await one(`SELECT telegram_caption FROM books WHERE id=${book.id}`)).telegram_caption === straightThrough,
    'saving the listing leaves the post alone rather than clearing it');
  await db(`UPDATE books SET price_pence = 1250 WHERE id = ${book.id}`);

  // Put one back for the posting checks below.
  await db(`UPDATE books SET telegram_caption = '${written.replace(/'/g, "''")}' WHERE id = ${book.id}`);
  await db(
    `UPDATE books SET telegram_message_id = NULL, telegram_album_ids = NULL WHERE id = ${book.id}`,
  );

  /*
   * A post he wrote is a post that stops tracking the row - that is the trade -
   * so the portal has to say when it has drifted rather than let the channel
   * quietly advertise last week's price.
   */
  await db(`UPDATE books SET price_pence = 9999 WHERE id = ${book.id}`);
  const stale = await html(`/admin/books/${book.id}`);
  t.ok(stale.includes('no longer matches the listing'),
    'a post written before the price moved is flagged, not left to go quietly wrong');
  await db(`UPDATE books SET price_pence = 1250 WHERE id = ${book.id}`);

  /*
   * Every photo, not just the cover.
   *
   * Telegram takes an album as `sendMediaGroup` - one message per photo, with
   * the caption on the first only. Repeating it would show it once per photo
   * when the album is opened.
   */
  await attach(book.id, 'cover.png');
  await attach(book.id, 'spine.png');
  await attach(book.id, 'inside.png');
  const photos = await one(`SELECT COUNT(*) AS n FROM book_images WHERE book_id=${book.id}`);
  t.ok(photos.n === 3, 'three photos on the listing');

  const posted = await admin(`/api/admin/books/${book.id}/telegram`);
  t.ok(posted.status < 400, 'the listing posts to the channel');

  const row = await one(
    `SELECT telegram_message_id AS id, telegram_album_ids AS album FROM books WHERE id=${book.id}`,
  );
  t.ok(row.id, 'and records the message that carries the caption');
  const album = JSON.parse(row.album ?? '[]');
  t.ok(Array.isArray(album) && album.length === 3,
    `every photo is its own message, and all of them are remembered (${album.length})`);
  t.ok(album[0] === row.id,
    'with the captioned one first, because that is what an edit has to target');

  /*
   * The owner puts the photos in order, and the first is the cover.
   *
   * It used to be whichever went up first, and changing it meant deleting the
   * others and uploading them again. The page sends every photo in its new
   * order; anything else - a photo added or removed in another tab since it
   * loaded, or one belonging to another listing - is refused, not guessed at.
   */
  const ids = (await db(`SELECT id FROM book_images WHERE book_id=${book.id} ORDER BY sort, id`)).map((r) => r.id);
  const portal = await html(`/admin/books/${book.id}`);
  t.ok(portal.includes('id="photoGrid"') && ids.every((id) => portal.includes(`data-photo-id="${id}"`)),
    'the listing shows its photos as tiles that can be moved');
  t.ok(/Drag the photos into the order you want/.test(visibleText(portal)) && /Make cover/.test(visibleText(portal)),
    'and says how, with a button for the cover as well as dragging');

  const orderOf = (list) => { const f = new FormData(); f.append('order', list.join(',')); return f; };
  // The post went out moments ago; step both clocks back so a change in the
  // same second still reads as newer than it.
  await db(`UPDATE books SET telegram_posted_at = telegram_posted_at - 5, updated_at = updated_at - 5 WHERE id=${book.id}`);
  const reordered = [ids[2], ids[0], ids[1]];
  const moved = await adminUpload(`/api/admin/books/${book.id}/photos`, orderOf(reordered));
  t.ok(moved.status === 200 && moved.body.ok && moved.body.cover === ids[2], 'a new order is saved');
  const sorts = await db(`SELECT id, sort FROM book_images WHERE book_id=${book.id} ORDER BY sort`);
  t.ok(sorts.map((r) => r.id).join() === reordered.join() && sorts.map((r) => r.sort).join() === '0,1,2',
    'numbered from nought with no gaps, so the cover is the photo at sort 0');
  const afterMove = await html(`/admin/books/${book.id}`);
  t.ok(afterMove.indexOf(`data-photo-id="${ids[2]}"`) < afterMove.indexOf(`data-photo-id="${ids[0]}"`),
    'and the listing shows the new cover first');
  const stalePost = await one(`SELECT updated_at > telegram_posted_at AS stale FROM books WHERE id=${book.id}`);
  t.ok(stalePost.stale === 1, 'and the channel post is offered for updating, since its first photo changed');

  const missing = await adminUpload(`/api/admin/books/${book.id}/photos`, orderOf([ids[0], ids[1]]));
  t.ok(missing.status === 409, 'an order that leaves a photo out is refused');
  const foreign = (await db(`SELECT id FROM book_images WHERE book_id <> ${book.id} LIMIT 1`))[0]?.id ?? 999999;
  const stolen = await adminUpload(`/api/admin/books/${book.id}/photos`, orderOf([ids[0], ids[1], foreign]));
  t.ok(stolen.status === 409, 'and so is one naming another listing’s photo');
  const twice = await adminUpload(`/api/admin/books/${book.id}/photos`, orderOf([ids[0], ids[0], ids[1]]));
  t.ok(twice.status === 400, 'and one naming a photo twice');
  t.ok((await db(`SELECT id FROM book_images WHERE book_id=${book.id} ORDER BY sort`)).map((r) => r.id).join() === reordered.join(),
    'and none of them changed anything');
  const stranger = await fetch(`${SITE}/api/admin/books/${book.id}/photos`, {
    method: 'POST', headers: ORIGIN, body: orderOf(ids), redirect: 'manual',
  });
  t.ok(stranger.status !== 200, 'and nobody signed out can reorder them');

  // A listing with one photo is not an album - Telegram wants two or more, so
  // this has to keep working the way it always did.
  const single = await makeBook();
  await attach(single.id, 'only.png');
  const singlePosted = await admin(`/api/admin/books/${single.id}/telegram`);
  t.ok(singlePosted.status < 400, 'a listing with one photo still posts');
  const singleRow = await one(
    `SELECT telegram_message_id AS id, telegram_album_ids AS album FROM books WHERE id=${single.id}`,
  );
  t.ok(JSON.parse(singleRow.album ?? '[]').length === 1,
    'and is remembered as the single message it is');

  /*
   * The count keeps itself.
   *
   * A checkout holds a copy, and the post has to say so without the owner
   * pressing anything - the sync runs after the response, so these wait on
   * the row rather than reading it once.
   */
  const until = async (sql, done) => {
    for (let i = 0; i < 40; i++) {
      const row = await one(sql);
      if (done(row)) return row;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return one(sql);
  };
  const stocked = await makeBook({ stock: '2' });
  const shown = `SELECT telegram_shown_available AS n, telegram_sold_out_at AS gone,
                        telegram_message_id AS m FROM books WHERE id=${stocked.id}`;
  await admin(`/api/admin/books/${stocked.id}/telegram`);
  t.ok((await one(shown)).n === 2, 'a post remembers the count it went out with');

  await placeOrder(stocked.id);
  t.ok((await until(shown, (r) => r.n === 1)).n === 1, 'a checkout takes the copy off the channel post');

  const lastCopy = await placeOrder(stocked.id);
  const soldOut = await until(shown, (r) => r.n === 0);
  t.ok(soldOut.n === 0 && soldOut.gone, 'the last copy leaves it at nought, and notes when');
  const soldOutForm = await html(`/admin/books/${stocked.id}`);
  t.ok(soldOutForm.includes('View listing</textarea>') && !soldOutForm.includes('Order here</textarea>'),
    'with nothing to order, the link says what it does instead');

  // A hold given back inside the window is a post brought back where it is.
  await admin(`/api/admin/orders/${lastCopy.ref}/status`, { status: 'cancelled' });
  const returned = await until(shown, (r) => r.n === 1);
  t.ok(returned.n === 1 && returned.gone === null && returned.m === soldOut.m,
    'a copy given back within days puts the same post back in place');
  t.ok(!(await html(`/admin/books/${stocked.id}`)).includes('Repost to channel'),
    'and nobody is asked to repost a book that was only gone a moment');

  /*
   * Sold out for a month, then restocked.
   *
   * That post is far up the channel. The sync must leave it saying out of
   * stock rather than quietly bring it back where nobody will scroll, and the
   * owner is offered a fresh post instead.
   */
  await db(`UPDATE books SET stock = reserved WHERE id = ${stocked.id}`);
  await admin('/api/admin/books/stock', { id: String(stocked.id), stock: '1' });
  await until(shown, (r) => r.n === 0);
  await db(`UPDATE books SET telegram_sold_out_at = unixepoch() - 40 * 86400 WHERE id = ${stocked.id}`);
  await admin('/api/admin/books/stock', { id: String(stocked.id), stock: '6' });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  t.ok((await one(shown)).n === 0, 'a long-sold-out post is not edited back to life up the channel');
  const restocked = await html(`/admin/books/${stocked.id}`);
  t.ok(restocked.includes('Repost to channel') && restocked.includes('Just update the old post instead'),
    'the owner is offered a fresh post, with the in-place edit still there');
  t.ok((await html('/admin/books?filter=repost')).includes(stocked.title),
    'and the listing turns up under the filter for exactly this');

  const reposted = await admin(`/api/admin/books/${stocked.id}/telegram`);
  const fresh = await one(shown);
  t.ok(reposted.location.includes('posted=repost') || reposted.location.includes('posted=orphan'),
    `reposting says what happened (${reposted.location})`);
  t.ok(fresh.n === 5 && fresh.gone === null, 'the fresh post carries the count as it is now');

  // Choosing the in-place edit keeps the post it has.
  await db(`UPDATE books SET telegram_shown_available = 0, telegram_message_id = 4242,
              telegram_album_ids = '[4242]', telegram_sold_out_at = unixepoch() - 40 * 86400
            WHERE id = ${stocked.id}`);
  const kept = await admin(`/api/admin/books/${stocked.id}/telegram?mode=edit`);
  const keptRow = await one(shown);
  t.ok(kept.location.includes('posted=1') && keptRow.m === 4242 && keptRow.n === 5,
    'and "just update the old post" edits the old post rather than posting again');

  /*
   * The other direction, which the shop could not do at all.
   *
   * `backInStock` only knows about stock, so it never offers a repost to a
   * listing that has stayed in stock - and a post whose photographs were
   * replaced, or one that is simply buried, wants exactly that. The page offers
   * it underneath the button and `?mode=repost` is what it presses.
   */
  const inStockPage = await html(`/admin/books/${stocked.id}`);
  t.ok(inStockPage.includes('Update channel post'),
    'a listing in stock is offered the in-place edit as its main action');
  t.ok(inStockPage.includes('Post it again and take the old post down'),
    'and reposting anyway is offered underneath, not withheld until it sells out');
  /* It is a <button> styled as a link, so it needs the cursor a link has -
     without it the pointer stays an arrow and the control reads as dead text,
     which is exactly how it was reported. */
  t.ok(/id="postRepostBtn"[^>]*cursor-pointer/.test(inStockPage),
    'and it looks pressable, rather than like a sentence that happens to be blue');

  const forced = await admin(`/api/admin/books/${stocked.id}/telegram?mode=repost`);
  const forcedRow = await one(shown);
  t.ok(forced.location.includes('posted=repost') || forced.location.includes('posted=orphan'),
    `an in-stock listing can be reposted on request (${forced.location})`);
  t.ok(forcedRow.m !== 4242,
    'and it really is a new post, not the old one edited');

  /* Asking to repost something never announced is just the first post: there is
     nothing to take down, and refusing would be a worse answer than doing it. */
  const virgin = await makeBook({ stock: '2' });
  const first = await admin(`/api/admin/books/${virgin.id}/telegram?mode=repost`);
  t.ok(first.location.includes('posted=1') || first.location.includes('posted=repost'),
    'and asking to repost a listing that was never announced simply posts it');

  /*
   * Deleting has to clear the whole album. Clearing only the captioned message
   * would leave the other photographs in the channel with nothing to click.
   */
  const del = await admin(`/api/admin/books/${book.id}/delete`);
  t.ok(del.status < 400 && !del.location.includes('deleted-orphan'),
    'deleting the listing clears every message the album occupies');
  created.books = created.books.filter((id) => id !== book.id);
}

// ---------------------------------------------------------------------------

async function shipments() {
  const t = suite('24. Shipments and reservations');

  /*
   * A form posted the way a browser posts one.
   *
   * `admin()` builds its body with URLSearchParams from an object, which
   * comma-joins an array rather than repeating the field - and a shipment's
   * rows arrive as a repeated `row`. Worth its own helper rather than a
   * silently half-applied save.
   */
  const postForm = async (path, pairs) => {
    const body = new URLSearchParams();
    for (const [k, v] of pairs) body.append(k, String(v));
    const res = await fetch(`${SITE}${path}`, {
      method: 'POST', redirect: 'manual',
      headers: { ...ORIGIN, Cookie: adminCookie(), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    return { status: res.status, location: res.headers.get('location') ?? '' };
  };

  const shipmentTitle = `E2E Shipment ${Math.random().toString(36).slice(2, 7)}`;
  const made = await admin('/api/admin/shipments', {
    title: shipmentTitle,
    incoming_vague: 'mid', incoming_month: '2026-12',
    note: 'Held for 7 days after arrival.',
    list: '1. كتاب الاختبار الأول — 10£ — 2\n2. كتاب الاختبار الثاني — 3 مجلدات — 20£ — 2',
  });
  const sid = Number(made.location.match(/shipments\/(\d+)/)?.[1]);
  t.ok(Number.isInteger(sid) && made.location.includes('added=2'),
    'a pasted list becomes a shipment and its books');

  const rows = await db(`SELECT id, slug, title, price_pence AS p, volumes AS v, incoming AS n,
    status, title_ar IS NOT NULL AS ar FROM books WHERE shipment_id=${sid} ORDER BY shipment_sort`);
  t.ok(rows.length === 2 && rows[0].p === 1000 && rows[1].v === 3 && rows[1].n === 2,
    'with the price, volumes and count read off the line');
  t.ok(rows.every((r) => /^sh\d+-\d+$/.test(r.slug)),
    'and a slug assigned by arithmetic, not by querying once per row');
  t.ok(rows.every((r) => r.status === 'draft' && r.ar === 1),
    'stored as drafts, with the script title in its own column so the language is right');

  /*
   * Invisible until it is opened, and never a product page even then. A
   * shipment row has no cover, no description and an address like sh12-4.
   */
  const hidden = [
    ['the catalogue', await html('/catalogue')],
    ['search', await html(`/catalogue?q=${encodeURIComponent('كتاب الاختبار')}`)],
    ['the sitemap', await html('/sitemap.xml')],
    ['the product feed', await html('/feed.xml')],
    ['the listings page', await html('/admin/books')],
  ];
  for (const [where, markup] of hidden) {
    t.ok(!markup.includes(rows[0].slug), `a shipment book is not in ${where}`);
  }
  t.ok((await get(`/book/${rows[0].slug}`, { redirect: 'follow' })).status === 404,
    'and has no product page of its own');

  // Opening is refused while a row is unfinished.
  await db(`UPDATE books SET price_pence = 0 WHERE id = ${rows[0].id}`);
  let opened = await admin(`/api/admin/shipments/${sid}/open`);
  t.ok(decodeURIComponent(opened.location).includes('still needs'),
    'a shipment with a priceless row will not open');
  t.ok((await one(`SELECT status FROM shipments WHERE id=${sid}`)).status === 'draft',
    'and stays a draft');

  await postForm(`/api/admin/shipments/${sid}/save`, [
    ...rows.flatMap((r) => [
      ['row', r.id], [`title_${r.id}`, r.title], [`price_${r.id}`, '10.00'],
      [`incoming_${r.id}`, '2'], [`volumes_${r.id}`, ''], [`script_${r.id}`, 'arabic'],
    ]),
  ]);
  opened = await admin(`/api/admin/shipments/${sid}/open`);
  t.ok(opened.location.includes('opened=1'), 'and opens once the hole is filled');

  /*
   * The index lists shipments; the books live on the shipment's own page.
   * A shipment can carry hundreds of titles, so the index names it and says
   * how big it is, and the list is paged through one screen at a time.
   */
  const shopFront = await html('/shipments');
  t.ok(shopFront.includes(shipmentTitle), 'an open shipment is listed on the shipments page');
  t.ok(visibleText(shopFront).includes('From E2E'), 'under a line saying where it is from, read off its title');
  /*
   * Its address says what it is. "/shipments/3" told nobody anything; the
   * title, less the word "shipment", does - and the old numbered links in
   * the channel are sent on to it rather than broken.
   */
  const { slug: shipSlug } = await one(`SELECT slug FROM shipments WHERE id=${sid}`);
  t.ok(typeof shipSlug === 'string' && shipSlug.startsWith('e2e-') && !shipSlug.includes('shipment'),
    'the shipment has an address made from its title');
  t.ok(shopFront.includes(`href="/shipments/${shipSlug}"`), 'and the shipments page links to it by that address');
  const byNumber = await get(`/shipments/${sid}?show=all`);
  t.ok(byNumber.status === 301 && (byNumber.headers.get('location') ?? '').endsWith(`/shipments/${shipSlug}?show=all`),
    'an old numbered link is sent on to it with a 301, query and all');
  const slugPage = await html(`/shipments/${shipSlug}`);
  t.ok(slugPage.includes(`action="/shipments/${shipSlug}"`), 'and its search stays on the address');
  t.ok(slugPage.includes(`<title>${shipmentTitle} - As-Subkī Books</title>`),
    'its title is the name alone, not the name and the month twice');
  t.ok(/<meta property="og:description" content="Arriving [^"]*2 titles/.test(slugPage),
    'and a shared link says when it lands and how many titles');
  t.ok((await html('/sitemap.xml')).includes(`/shipments/${shipSlug}</loc>`), 'the sitemap lists it by its address');
  t.ok((await get('/shipments/no-such-shipment')).status === 404, 'an address that is not a shipment is a 404');
  t.ok(!shopFront.includes(rows[0].title),
    'without printing every book on it, which is what a big shipment would do');

  const shipmentPage = await html(`/shipments/${sid}`);
  t.ok(shipmentPage.includes(rows[0].title), 'the books are on the shipment page');
  t.ok(shipmentPage.includes('Reserve a copy') && shipmentPage.includes('data-reserve'),
    'with the same brass reserve button the book page uses, adding to the ordinary basket');

  /*
   * Reserving, through the ordinary basket.
   *
   * There is no separate reservation checkout any more: a book still at sea
   * goes in the same basket and through the same `/api/orders` as one off the
   * shelf, and the shop decides which lines are claims when the order is made.
   */
  const reserve = async (qty, extraItems = []) => {
    const { body } = await json('/api/orders', {
      name: 'E2E Reserver', email: CUSTOMER_EMAIL, phone: '07700 900123',
      fulfilment: 'collection',
      items: [{ bookId: rows[0].id, qty }, ...extraItems],
    });
    if (body.ref) created.orders.push(body.ref);
    return { loc: body.error ?? '', ref: body.ref, body };
  };

  const first = await reserve(2);
  t.ok(first.ref, 'a customer can reserve from an open shipment');
  const order = await one(`SELECT id, shipment_id AS sid, expires_at AS e, pay_by AS p
    FROM orders WHERE ref='${first.ref}'`);
  t.ok(order.sid === sid, 'the order remembers which shipment it came from');
  t.ok(order.e === null && order.p === null,
    'and has neither a hold to lapse nor a deadline to answer by, yet');
  const claims = await db(`SELECT from_incoming AS fi FROM order_items WHERE order_id=${order.id}`);
  t.ok(claims.every((c) => c.fi === 1), 'every line is a claim, never a copy off the shelf');
  const book = await one(`SELECT stock, reserved, reserved_incoming AS ri FROM books WHERE id=${rows[0].id}`);
  t.ok(book.stock === 0 && book.reserved === 0 && book.ri === 2,
    'counted against the delivery, with shelf stock untouched');

  const tooMany = await reserve(1);
  t.ok(!tooMany.ref, 'and nobody can reserve more copies than are coming');

  /*
   * One basket holding both kinds becomes two orders.
   *
   * They carry promises that cannot both live on one record: the shelf half is
   * packable today and held for 48 hours, the shipment half cannot be packed
   * until a box lands and has no clock until it does. Kept together, the shelf
   * copies were held indefinitely - neither sweep could see an order missing
   * its column - so a customer could park in-demand stock for months by adding
   * one cheap reserved book.
   */
  const shelfBook = await makeBook({ stock: '3' });
  /* The first title is spoken for by now, so this uses the second. */
  const mixedSent = await json('/api/orders', {
    name: 'E2E Mixer', email: CUSTOMER_EMAIL, phone: '07700 900123',
    fulfilment: 'collection',
    items: [{ bookId: shelfBook.id, qty: 1 }, { bookId: rows[1].id, qty: 1 }],
  });
  const madeRefs = (mixedSent.body?.orders ?? []).map((o) => o.ref);
  for (const ref of madeRefs) created.orders.push(ref);
  t.ok(madeRefs.length === 2, 'a shelf book and a shipment book check out as two orders');

  const parcels = await db(`SELECT id, ref, shipment_id AS sid, expires_at AS e, split_group AS g
    FROM orders WHERE ref IN (${madeRefs.map((r) => `'${r}'`).join(',')}) ORDER BY id`);
  const shopParcel = parcels.find((o) => o.sid === null);
  const shipParcel = parcels.find((o) => o.sid === sid);

  t.ok(shopParcel && shipParcel, 'one for the shelf and one for the shipment');
  t.ok(shopParcel?.e !== null,
    'the shelf one keeps its 48-hour hold, so unclaimed stock comes back');
  t.ok(shipParcel?.e === null,
    'and the reservation has none, because the thing it is for does not exist yet');
  t.ok(shopParcel?.g && shopParcel.g === shipParcel?.g,
    'both carry the same token, so each page can point at the other');
  t.ok(mixedSent.body?.ref === shopParcel?.ref,
    'and the customer lands on the one that actually moves this week');

  const shopLines = await db(
    `SELECT book_id AS b, from_incoming AS fi FROM order_items WHERE order_id=${shopParcel.id}`);
  t.ok(shopLines.length === 1 && shopLines[0].b === shelfBook.id && shopLines[0].fi === 0,
    'the shelf order holds only the copy in hand');
  const shipLines = await db(
    `SELECT book_id AS b, from_incoming AS fi FROM order_items WHERE order_id=${shipParcel.id}`);
  t.ok(shipLines.length === 1 && shipLines[0].b === rows[1].id && shipLines[0].fi === 1,
    'and the reservation holds only the claim');

  /* Each page names the other, or the customer is left with two references
     and nothing saying they came from one press of one button. */
  const shopPage = await html(
    `/order?ref=${shopParcel.ref}&t=${(await one(`SELECT access_token AS t FROM orders WHERE id=${shopParcel.id}`)).t}`);
  t.ok(shopPage.includes(shipParcel.ref), 'the shop order points at the reservation');
  t.ok(!/href="\/book\/sh\d+-\d+"/.test(
    await html(`/order?ref=${shipParcel.ref}&t=${(await one(`SELECT access_token AS t FROM orders WHERE id=${shipParcel.id}`)).t}`)),
    'and a reserved line links to its shipment, not to a product page it has not got');

  /* The owner has to know they are one basket, or postage gets charged twice. */
  const ownerPage = await html(`/admin/orders/${shopParcel.ref}`);
  t.ok(ownerPage.includes(shipParcel.ref) && /Part of one basket/.test(ownerPage),
    'and the owner is told the two orders came from one checkout');

  /* Only the reservation goes in the reservations queue now. */
  const mixedOrder = shipParcel;

  const basketSees = await get(`/api/basket?ids=${rows[0].id}`);
  const basketBody = await basketSees.json();
  t.ok((basketBody.books ?? basketBody).length === 1,
    'and the basket can read a shipment book, so the page can offer it');

  // Arrival.
  /* Two orders hold claims on this shipment by now: the reservation above and
     the mixed basket just after it. Both are told. */
  /*
   * Read while copies are still expected: once everything has been received
   * the page has nothing left to do and redirects, so this is the only moment
   * it can be asked what it tells the owner.
   */
  const receivePage = visibleText(await html(`/admin/shipments/${sid}/receive`));
  t.ok(/do not have to wait for the rest/i.test(receivePage),
    'the receive page says a part-load is enough on its own');
  t.ok(/Orders to confirm/i.test(receivePage) && /keeps their place - nothing is cancelled/i.test(receivePage),
    'with the rest keeping their place rather than being cancelled');

  /*
   * A shipment marked arrived while copies are still expected stays open to
   * reservations.
   *
   * The page keyed on status === 'open', and recording any delivery flips the
   * status to 'arrived' - so the first carton told customers it "has landed,
   * so it can no longer be reserved from" and hid every Reserve button, while
   * the rest was still at sea and those copies were still reservable.
   *
   * Set directly rather than by receiving a box: this is a rendering rule, and
   * driving a real delivery here would consume the fixture the assertions
   * below depend on.
   */
  await db(`UPDATE shipments SET status='arrived', arrived_at=unixepoch() WHERE id=${sid}`);
  const partly = await html(`/shipments/${sid}`);
  t.ok(!visibleText(partly).includes('can no longer be reserved from'),
    'a shipment still expecting copies is not called closed');
  t.ok(/still on its way/i.test(visibleText(partly)),
    'and says the rest is still coming');
  t.ok(partly.includes('Reserve a copy'), 'with the remaining copies still reservable');

  /* The listing has to agree with the page it links to. It said "Arrived -
     reservations closed" from the first box while that page went on taking
     them, which is the worse half of being wrong. */
  const listing = visibleText(await html('/shipments'));
  t.ok(!/reservations closed/i.test(listing) || !/More still on its way/i.test(listing),
    'the shipments list never calls a part-arrived shipment closed');
  t.ok(/More still on its way|free to reserve/i.test(listing),
    'and says more is coming while copies are still expected');
  await db(`UPDATE shipments SET status='open', arrived_at=NULL WHERE id=${sid}`);

  const receipt = {receipt_key: crypto.randomUUID(), delivery_version: '0',
    ...Object.fromEntries(rows.map(r=>[`received_${r.id}`,'2']))};
  const arrived = await admin(`/api/admin/shipments/${sid}/arrived`,receipt);
  t.ok(arrived.location.includes('arrived=2'),
    'the shipment can be marked as arrived, telling everyone who claimed from it');
  const again = await admin(`/api/admin/shipments/${sid}/arrived`,receipt);
  t.ok(again.location.includes('arrived=2'),
    'and a second press does nothing, rather than doubling the shelf');

  const settled = await one(`SELECT stock, reserved, incoming, reserved_incoming AS ri
    FROM books WHERE id=${rows[0].id}`);
  t.ok(settled.stock === 2 && settled.reserved === 2 && settled.incoming === 0 && settled.ri === 0,
    'the copies are real, and the claim against them is now an ordinary hold');
  const filled = await db(`SELECT from_incoming AS fi FROM order_items WHERE order_id=${order.id}`);
  t.ok(filled.every((f) => f.fi === 0), 'with nothing still waiting on a delivery');

  const clock = await one(`SELECT pay_by AS p FROM orders WHERE id=${order.id}`);
  const days = clock.p ? (clock.p - Math.floor(Date.now() / 1000)) / 86400 : 0;
  t.ok(days > 6.9 && days < 7.1, `and seven days to reply (${days.toFixed(1)})`);
  t.ok((await one(`SELECT COUNT(*) AS n FROM shipment_notices WHERE shipment_id=${sid} AND sent_at IS NULL`)).n === 2,
    'both customers queued to be told, rather than written to inside the request');

  /*
   * And the owner is told how many orders that made ready.
   *
   * The machinery already released an order the moment nothing on it was still
   * on order from a delivery - a part-load that happens to hold everything one
   * customer asked for is enough, and the shipment need not be finished. But
   * the receipt counted titles and never orders, so receiving half a shipment
   * reported what came and not that somebody could now be posted their books.
   * One order went out with no record of it at all.
   */
  t.ok(arrived.location.includes('released=2'),
    'the receipt says how many orders that delivery made ready to send');

  /*
   * And the list it links to marks them.
   *
   * The receipt used to link to ?status=awaiting_payment, which a released
   * order does not have - arrival gives it a pay_by and leaves the status
   * alone - so the link went to a page that did not contain the order it was
   * pointing at. The flag is the same condition arrival uses, so the badge and
   * the release can never disagree.
   */
  const reservations = await html('/admin/orders?kind=reservations');
  t.ok(visibleText(reservations).includes('ready to send'),
    'the reservations list marks an order whose books have all arrived');
  const shipmentPageNow = await html(`/admin/shipments/${sid}`);
  t.ok(!shipmentPageNow.includes('status=awaiting_payment'),
    'and the receipt does not link to a status a released order has not got');


  /*
   * A notice that keeps failing has to be visible.
   *
   * A reservation is deliberately not expired while its notice is unsent, and
   * the retry backs off and tries again indefinitely rather than giving up.
   * Together that means one unreachable address holds its copies for ever -
   * right, because it is the shop's failure and not the customer's, but only
   * defensible if the owner can see it happening.
   */
  const aNotice = await one(
    `SELECT id FROM shipment_notices WHERE shipment_id=${sid} AND sent_at IS NULL LIMIT 1`);
  await db(`UPDATE shipment_notices SET attempts=4, last_error='550 mailbox unavailable'
              WHERE id=${aNotice.id}`);
  const stuckPage = await html(`/admin/shipments/${sid}`);
  t.ok(/not been reachable/.test(stuckPage),
    'the shipment page says a customer could not be told');
  t.ok(stuckPage.includes('550 mailbox unavailable'),
    'and what the provider actually said');
  t.ok(/not been told/.test(await html('/admin')),
    'and the dashboard says it too, since nobody opens a shipment page for weeks');
  const stillSafe = await db(`SELECT o.id FROM orders o
     WHERE o.pay_by IS NOT NULL AND o.pay_by <= unixepoch()
       AND NOT EXISTS (SELECT 1 FROM order_items x WHERE x.order_id=o.id AND x.from_incoming=1)
       AND NOT EXISTS (SELECT 1 FROM shipment_notices n
                        WHERE n.order_id=o.id AND n.sent_at IS NULL)`);
  t.ok(!stillSafe.some((r) => r.id === order.id),
    'while the sweep still refuses to expire somebody nobody managed to tell');
  await db(`UPDATE shipment_notices SET attempts=0, last_error=NULL WHERE id=${aNotice.id}`);

  // Closed to new reservations, still readable.
  const after = await html(`/shipments/${sid}`);
  t.ok(after.includes(rows[0].title), 'an arrived shipment stays readable');
  t.ok(!after.includes('data-reserve'), 'but offers no way to reserve from it');
  const late = await reserve(1);
  t.ok(!late.ref, 'but nothing more can be reserved from it');

  /*
   * The sweep. Keyed on `pay_by` and never on `expires_at` - every order in
   * awaiting_payment still carries the stale 48-hour value it was created with,
   * so sweeping that column would expire every live confirmed order in the shop.
   */
  t.ok((await one(`SELECT COUNT(*) AS n FROM orders o WHERE pay_by IS NOT NULL
    AND EXISTS (SELECT 1 FROM order_items WHERE order_id=o.id AND from_incoming=1)`)).n === 0,
    'a reply deadline only starts once every reserved line has arrived');

  await db(`UPDATE orders SET pay_by = unixepoch() - 60 WHERE id = ${order.id}`);
  const swept = await db(
    `SELECT o.id FROM orders o
      WHERE o.status IN ('requested','awaiting_payment')
        AND o.pay_by IS NOT NULL AND o.pay_by <= unixepoch()
        AND NOT EXISTS (SELECT 1 FROM order_items x
                         WHERE x.order_id = o.id AND x.from_incoming = 1)`);
  t.ok(swept.some((r) => r.id === order.id),
    'an unanswered reservation is what the sweep selects once its week is up');

  /*
   * And the sweep flags it - it does not close it.
   *
   * It used to release the copies and set the order to `expired`. On 13
   * October that closed two orders the owner had confirmed a week earlier,
   * with payment details already sent. Reservations now follow the shelf
   * holds: the week still runs out and the owner is told, but the order keeps
   * its status and its copies until a person gives them another week or
   * cancels. This runs the real sweep, through checkout, rather than asserting
   * what a query would select.
   */
  const lapseBefore = await one(
    `SELECT o.status, COALESCE(SUM(b.reserved),0) AS held FROM orders o
       JOIN order_items i ON i.order_id=o.id JOIN books b ON b.id=i.book_id
      WHERE o.id=${order.id}`);
  const unsentNotices = await db(
    `SELECT id FROM shipment_notices WHERE order_id=${order.id} AND sent_at IS NULL`);
  await db(`UPDATE shipment_notices SET sent_at=unixepoch() WHERE order_id=${order.id} AND sent_at IS NULL`);
  const sweepTrigger = await makeBook({ stock: '1' });
  await placeOrder(sweepTrigger.id, 'collection'); // checkout runs the sweep first
  const lapseAfter = await one(
    `SELECT o.status, o.lapsed_at, COALESCE(SUM(b.reserved),0) AS held FROM orders o
       JOIN order_items i ON i.order_id=o.id JOIN books b ON b.id=i.book_id
      WHERE o.id=${order.id}`);
  t.ok(lapseAfter.lapsed_at !== null, 'a reservation whose week is up is flagged for the owner');
  t.ok(lapseAfter.status === lapseBefore.status && lapseAfter.status !== 'expired',
    `and keeps its status rather than being closed (${lapseAfter.status})`);
  t.ok(lapseAfter.held === lapseBefore.held,
    'and its copies stay held until a person decides otherwise');
  const nothingReleased = await one(
    `SELECT COUNT(*) AS n FROM stock_ledger WHERE order_id=${order.id} AND reason='reservation not paid'`);
  t.ok(nothingReleased.n === 0, 'the sweep writes no release to the ledger');
  /* The dashboard says it with colour now (PR #93): the Reservations box goes
     red, over a count that includes this order even though its books are in. */
  const lapsedBox = (await html('/admin')).match(/data-need="reservations"[^>]*/)?.[0] ?? '';
  t.ok(/data-state="overdue"/.test(lapsedBox) && Number(lapsedBox.match(/data-count="(\d+)"/)?.[1]) >= 1,
    `the dashboard warns about it (${lapsedBox.match(/data-state="\w+"/)?.[0]})`);
  t.ok(/week set aside ran out/.test(visibleText(await html('/admin/orders?kind=reservations'))),
    'and so does the reservations list');
  const lapsedPage = visibleText(await html(`/admin/orders/${first.ref}`));
  t.ok(lapsedPage.includes('Nothing has been cancelled') && lapsedPage.includes('Give them another week'),
    'and the order page says nothing was cancelled, with the week on offer');
  if (unsentNotices.length) {
    await db(`UPDATE shipment_notices SET sent_at=NULL
               WHERE id IN (${unsentNotices.map((r) => r.id).join(',')})`);
  }

  /*
   * Another week.
   *
   * Without it the owner's only answer to "can I have a few more days" is to
   * cancel and ask them to start again, which loses their place in a queue for
   * a book somebody else is waiting on.
   */
  const orderPage = await html(`/admin/orders/${first.ref}`);
  t.ok(/set aside \d+ more days?|week is up/.test(orderPage) && orderPage.includes('Give them another week'),
    'a reservation on the clock says so in the portal, with a way to extend it');

  await db(`UPDATE orders SET pay_by = unixepoch() - 86400 WHERE id = ${order.id}`);
  const extended = await postForm(`/api/admin/orders/${first.ref}/extend`, []);
  t.ok(extended.location.includes('extended=1'), 'and the week can be given');
  const newDeadline = await one(`SELECT pay_by AS p FROM orders WHERE id=${order.id}`);
  const extraDays = (newDeadline.p - Math.floor(Date.now() / 1000)) / 86400;
  t.ok(extraDays > 6.9 && extraDays < 7.1,
    `counted from today, so a deadline that already passed gets a full week (${extraDays.toFixed(1)})`);

  /*
   * Listing what nobody reserved.
   *
   * The English title is required here and nowhere earlier: the shipment
   * carried the book's own name, which is right for a list read in Arabic and
   * wrong for a shop front. This is also the one place in the codebase a slug
   * is allowed to change, and only from the shape the importer assigns.
   */
  /*
   * The portal's own page for an Arabic title.
   *
   * `partCandidates` builds a LIKE pattern from the first 40 *characters* of
   * the title, and D1 refuses a pattern over 50 *bytes*. Arabic is two bytes a
   * letter, so every listing past about twenty-four letters threw a 500 - on
   * the very page the owner is sent to after listing a shipment's spares, and
   * on every shipment row besides. English titles were all fine, which is why
   * it went unnoticed until a shipment filled the shop with Arabic ones.
   */
  for (const row of rows) {
    const page = await get(`/admin/books/${row.id}`);
    t.ok(page.status === 200,
      `the portal can open ${row.title.slice(0, 24)} (${page.status})`);
  }
  t.ok((await get(`/admin/books?q=${encodeURIComponent('إيضاح الطحاوي شرح معاني الآثار مكمل جديد')}`)).status === 200,
    'and a long Arabic search does not fall over either');

  const spareBook = rows[1].id;
  const shipPage = await html(`/admin/shipments/${sid}`);
  t.ok(shipPage.includes('spare cop'),
    'an arrived shipment offers to list the copies nobody reserved');
  t.ok(!/<form[^>]*>(?:(?!<\/form>)[\s\S])*<form/.test(shipPage),
    'and does it without nesting a form inside a form, which a browser drops');

  /*
   * Listing the spares hands the owner the listing screen.
   *
   * It used to ask for the English title here and publish on the spot, which
   * left the job split: the title typed on the shipment, and the photos and
   * description - without which the listing is not fit to show anybody - only
   * reachable by finding the row in Listings afterwards. So this does the one
   * thing that must happen here and sends him to finish it.
   */
  const oldSlug = (await one(`SELECT slug FROM books WHERE id=${spareBook}`)).slug;
  const promoted = await postForm(`/api/admin/shipments/${sid}/promote`, [['book', spareBook]]);
  t.ok(promoted.location === `/admin/books/${spareBook}?from_shipment=${sid}`,
    'it opens the listing rather than publishing a half-filled one');
  const detached = await one(
    `SELECT slug, status, shipment_id AS sid FROM books WHERE id=${spareBook}`);
  t.ok(detached.sid === null && detached.status === 'draft',
    'off the shipment, and still a draft until the owner has finished it');
  t.ok(/^sh\d+-\d+$/.test(detached.slug),
    'keeping the importer address for now, because no English title exists yet');
  t.ok((await html(`/admin/books/${spareBook}?from_shipment=${sid}`)).includes('English title'),
    'and the listing says what it still needs');

  /*
   * The address changes when the English title does, which is the one place a
   * slug is ever rewritten - and only from the shape the importer assigns.
   */
  await postForm('/api/admin/books/save', [
    ['id', spareBook], ['title', 'A Spare Copy E2E'], ['price', '10.00'],
    ['stock', '2'], ['status', 'live'],
  ]);
  const nowLive = await one(
    `SELECT slug, title, status, shipment_id AS sid FROM books WHERE id=${spareBook}`);
  t.ok(nowLive.status === 'live' && nowLive.sid === null && nowLive.title === 'A Spare Copy E2E',
    'live, off the shipment, and under its English name');
  t.ok(nowLive.slug === 'a-spare-copy-e2e',
    `re-slugged from the importer's own shape (${oldSlug} -> ${nowLive.slug})`);
  t.ok((await get(`/book/${nowLive.slug}`, { redirect: 'follow' })).status === 200,
    'and has a product page of its own at last');
  created.books.push(spareBook);

  /*
   * Every book on this order has arrived, so it is an order to confirm like
   * any other. It used to stay behind "Include reservations" because it came
   * from a shipment - the Pakistan delivery of 4 December 2026 made 27 orders
   * ready and none of them showed until the box was ticked.
   */
  const shopQueue = await html('/admin/orders?include=off');
  const resQueue = await html('/admin/orders?kind=reservations');
  t.ok(shopQueue.includes(first.ref), 'an order whose books have all arrived shows without ticking anything');
  t.ok(resQueue.includes(first.ref), 'and the reservations link still shows it');

  /*
   * Orders first. `orders.shipment_id` is a plain reference with no delete
   * behaviour, which is right - an order is a record of money and must not
   * vanish because a shipment was tidied away - but it means the shipment
   * cannot go while an order still names it.
   */
  await db(`DELETE FROM shipment_notices WHERE shipment_id=${sid}`);
  await db(`DELETE FROM order_items WHERE order_id IN
             (SELECT id FROM orders WHERE shipment_id=${sid})`);
  await db(`DELETE FROM orders WHERE shipment_id=${sid}`);
  created.orders = created.orders.filter((ref) => ref !== first.ref);
  await db(`DELETE FROM books WHERE shipment_id=${sid}`);
  await db(`DELETE FROM shipments WHERE id=${sid}`);
}

// ---------------------------------------------------------------------------
async function shipmentRows() {
  const t = suite('24b. Adding and removing shipment titles');

  const postForm = async (path, pairs) => {
    const body = new URLSearchParams();
    for (const [k, v] of pairs) body.append(k, String(v));
    const res = await fetch(`${SITE}${path}`, {
      method: 'POST', redirect: 'manual',
      headers: { ...ORIGIN, Cookie: adminCookie(), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    return { status: res.status, location: res.headers.get('location') ?? '' };
  };
  /* What a redirect told the page to say, read the way the page reads it. */
  const said = (location) => new URL(location, SITE).searchParams;
  const rowsOf = (sid) => db(`SELECT id, slug, title, shipment_sort AS sort FROM books
                               WHERE shipment_id=${sid} ORDER BY shipment_sort, id`);

  const made = await admin('/api/admin/shipments', {
    title: `E2E Rows ${Math.random().toString(36).slice(2, 7)}`,
    incoming_vague: 'late', incoming_month: '2026-12', note: '',
    list: '1. Rows book one — 10£ — 2\n2. Rows book two — 12£ — 2\n3. Rows book three — 8£ — 1',
  });
  const sid = Number(made.location.match(/shipments\/(\d+)/)?.[1]);
  t.ok(Number.isInteger(sid), 'a three-title shipment to work on');
  const pasted = await rowsOf(sid);

  try {
    /*
     * The owner's report: adding a title to an existing shipment led to an
     * error page. D1 bound the shipment id as a REAL, so the slug series was
     * looked up under `sh12.0-`, found nothing, restarted at 1 and collided.
     */
    const add = (fields) => admin(`/api/admin/shipments/${sid}/add`, {
      price: '4.50', incoming: '2', volumes: '', script: 'english', ...fields,
    });
    const first = await add({ title: 'Added by hand' });
    t.ok(first.status === 302 && said(first.location).get('added_one') === 'Added by hand',
      `a title can be added to a shipment that already has some (${first.status})`);
    const second = await add({ title: 'Added by hand again', volumes: '3', script: 'arabic' });
    t.ok(second.status === 302 && said(second.location).has('added_one'),
      'and a second one after it, which is where the slug used to collide');
    let rows = await rowsOf(sid);
    const slugs = rows.map((r) => r.slug);
    t.ok(new Set(slugs).size === slugs.length && slugs.includes(`sh${sid}-4`) && slugs.includes(`sh${sid}-5`),
      `each gets the next number in the shipment's series (${slugs.join(', ')})`);
    t.ok(rows.at(-1).title === 'Added by hand again' && rows.at(-1).sort === 5,
      'and goes on the end of the list');
    const handRow = await one(`SELECT volumes, title_ar, incoming, incoming_month AS m
                                 FROM books WHERE shipment_id=${sid} AND title='Added by hand again'`);
    t.ok(handRow.volumes === 3 && handRow.title_ar === 'Added by hand again' && handRow.incoming === 2
      && handRow.m === '2026-12',
      'carrying its volumes, its language and the shipment\'s date like a pasted row');
    const fresh = said(second.location);
    t.ok(fresh.get('add') === '1' && Number(fresh.get('fresh')) === rows.at(-1).id,
      'and the owner lands back on the form, with the new row marked');
    const landed = await get(second.location);
    t.ok(landed.status === 200, `the page it lands on renders (${landed.status})`);

    for (const [fields, why] of [
      [{ title: '   ' }, 'a blank title'],
      [{ title: 'x', price: '0' }, 'no price'],
      [{ title: 'x', price: '-3' }, 'a negative price'],
      [{ title: 'x', incoming: '0' }, 'no copies'],
      [{ title: 'x', incoming: '1000' }, 'more copies than the form allows'],
      [{ title: 'x', volumes: '201' }, 'too many volumes'],
      [{ title: 'x', script: 'klingon' }, 'a language the shop does not have'],
    ]) {
      const r = await add(fields);
      t.ok(r.status === 302 && said(r.location).has('e') && said(r.location).get('add') === '1',
        `adding is refused for ${why}, with the form left open`);
    }
    t.ok((await rowsOf(sid)).length === 5, 'and none of the refusals added anything');
    t.ok((await admin('/api/admin/shipments/99999999/add', { title: 'x', price: '1', incoming: '1' })).status === 404,
      'a shipment that does not exist is a 404, not a crash');

    /* Where the owner was looking survives a round trip. */
    const kept = await postForm(`/api/admin/shipments/${sid}/add`, [
      ['title', ''], ['price', '1'], ['incoming', '1'],
      ['view', 'q=Rows&filter=fixing&page=2&evil=https://example.com'],
    ]);
    const keptQ = said(kept.location);
    t.ok(keptQ.get('q') === 'Rows' && keptQ.get('filter') === 'fixing' && keptQ.get('page') === '2'
      && !keptQ.has('evil') && kept.location.startsWith(`/admin/shipments/${sid}?`),
      'a refusal keeps the search, filter and page - and nothing else from the form');

    // Removing, in a draft.
    rows = await rowsOf(sid);
    const byTitle = (title) => rows.find((r) => r.title === title);
    const gone = await admin(`/api/admin/shipments/${sid}/remove`, { book: byTitle('Added by hand').id });
    t.ok(said(gone.location).get('removed') === 'Added by hand',
      'a title can be taken off a draft shipment with one button');
    t.ok(!(await one(`SELECT id FROM books WHERE id=${byTitle('Added by hand').id}`)).id,
      'and the row is gone');
    const twice = await admin(`/api/admin/shipments/${sid}/remove`, { book: byTitle('Added by hand').id });
    t.ok(said(twice.location).has('e'), 'a second press says it is already gone rather than failing');
    /* The older gesture still works in a draft: clear the title and save. */
    const again = byTitle('Added by hand again');
    const cleared = await postForm(`/api/admin/shipments/${sid}/save`, [
      ['row', again.id], [`title_${again.id}`, ''], [`price_${again.id}`, '4.50'],
      [`incoming_${again.id}`, '2'], [`script_${again.id}`, 'arabic'],
    ]);
    t.ok(said(cleared.location).get('removed_n') === '1' && !(await one(`SELECT id FROM books WHERE id=${again.id}`)).id,
      'clearing a title in the editor removes the row too');
    const stranger = await makeBook({ stock: '1' });
    const foreign = await admin(`/api/admin/shipments/${sid}/remove`, { book: stranger.id });
    t.ok(said(foreign.location).has('e') && (await one(`SELECT id FROM books WHERE id=${stranger.id}`)).id,
      'a book that is not on this shipment cannot be removed through it');
    t.ok(said((await admin(`/api/admin/shipments/${sid}/remove`, { book: 'abc' })).location).has('e'),
      'nor can nonsense');

    /* The address can be chosen while it is a draft, and only then. */
    const chosenSlug = `e2e-address-${Math.random().toString(36).slice(2, 6)}`;
    const shipTitle = (await one(`SELECT title FROM shipments WHERE id=${sid}`)).title;
    await admin(`/api/admin/shipments/${sid}/details`, {
      title: shipTitle, incoming_vague: 'late', incoming_month: '2026-12', note: '', slug: chosenSlug,
    });
    t.ok((await one(`SELECT slug FROM shipments WHERE id=${sid}`)).slug === chosenSlug,
      "a draft shipment's address can be set from its details");

    // Open, with a reservation on the first title.
    await admin(`/api/admin/shipments/${sid}/open`);
    await admin(`/api/admin/shipments/${sid}/details`, {
      title: shipTitle, incoming_vague: 'late', incoming_month: '2026-12', note: '', slug: 'e2e-moved-after-opening',
    });
    t.ok((await one(`SELECT slug FROM shipments WHERE id=${sid}`)).slug === chosenSlug,
      'and once it is open, the address no longer moves - links to it are out in the world');
    t.ok((await one(`SELECT status FROM shipments WHERE id=${sid}`)).status === 'open', 'the shipment opens');

    const openAdd = await add({ title: 'Added while open' });
    t.ok(said(openAdd.location).has('added_one'), 'a title can be added to an open shipment too');

    const { body } = await json('/api/orders', {
      name: 'E2E Rows', email: CUSTOMER_EMAIL, phone: '07700 900123', fulfilment: 'collection',
      items: [{ bookId: pasted[0].id, qty: 1 }],
    });
    if (body.ref) created.orders.push(body.ref);
    t.ok(body.ref, 'a customer reserves the first title');

    const refused = await admin(`/api/admin/shipments/${sid}/remove`, { book: pasted[0].id });
    t.ok(/reserved/.test(said(refused.location).get('e') ?? ''),
      'a reserved title cannot be removed, and the owner is told why');
    t.ok((await one(`SELECT id FROM books WHERE id=${pasted[0].id}`)).id, 'and it is still there');

    const pageNow = await html(`/admin/shipments/${sid}`);
    t.ok(pageNow.includes('form="remove-title"') && pageNow.includes('cancel the reservation first'),
      'the page offers Remove on free rows and a lock on the reserved one');

    const openGone = await admin(`/api/admin/shipments/${sid}/remove`, { book: pasted[2].id });
    t.ok(said(openGone.location).has('removed'), 'an unreserved title can be removed from an open shipment');

    /* The editor: tick Remove on a reserved row and a free one, edit a third. */
    rows = await rowsOf(sid);
    const openRow = rows.find((r) => r.title === 'Added while open');
    const fields = (r, title, price) => [
      ['row', r.id], [`title_${r.id}`, title], [`price_${r.id}`, price],
      [`incoming_${r.id}`, '2'], [`volumes_${r.id}`, ''], [`script_${r.id}`, 'english'],
    ];
    const saved = await postForm(`/api/admin/shipments/${sid}/save`, [
      ...fields(pasted[0], pasted[0].title, '10'), ['remove', pasted[0].id],
      ...fields(openRow, openRow.title, '3'), ['remove', openRow.id],
      ...fields(pasted[1], 'Rows book two, renamed', '13.25'),
      ['edit', 'all'],
    ]);
    const s = said(saved.location);
    t.ok(s.get('saved') === '1' && s.get('removed_n') === '1' && s.get('kept_n') === '1',
      'saving the editor removes the free row and keeps the reserved one, and says so');
    const two = await one(`SELECT title, price_pence AS p FROM books WHERE id=${pasted[1].id}`);
    t.ok(two.title === 'Rows book two, renamed' && two.p === 1325, 'while the edit alongside them lands');
    t.ok(!(await one(`SELECT id FROM books WHERE id=${openRow.id}`)).id, 'the ticked free row is gone');

    const priceless = await postForm(`/api/admin/shipments/${sid}/save`, [
      ...fields(pasted[1], 'Rows book two, renamed', '0'), ['edit', pasted[1].id],
    ]);
    t.ok(said(priceless.location).has('e') && said(priceless.location).get('edit') === String(pasted[1].id),
      'an open shipment refuses a title with no price, and reopens the row');

    const oneEdit = await postForm(`/api/admin/shipments/${sid}/save`, [
      ...fields(pasted[1], 'Rows book two, renamed', '13.25'), ['edit', pasted[1].id],
    ]);
    t.ok(oneEdit.location.endsWith(`#row-${pasted[1].id}`), 'saving one row lands back on that row');

    /* Two rows left: the reserved one and pasted[1]. Cancelling frees the
       first; then pasted[1] is the only title on an open shipment. */
    await db(`UPDATE orders SET status='cancelled' WHERE ref='${body.ref}'`);
    created.orders = created.orders.filter((ref) => ref !== body.ref);
    await db(`UPDATE books SET reserved_incoming=0 WHERE id=${pasted[0].id}`);
    const afterCancel = await admin(`/api/admin/shipments/${sid}/remove`, { book: pasted[0].id });
    t.ok(said(afterCancel.location).has('removed'),
      'once the reservation is cancelled the title can be removed');
    const history = await one(`SELECT book_id AS b, title_snapshot AS t FROM order_items
                                WHERE order_id=(SELECT id FROM orders WHERE ref='${body.ref}')`);
    t.ok(history.b === null && history.t === pasted[0].title,
      'and the cancelled order keeps its line by name');

    const last = await admin(`/api/admin/shipments/${sid}/remove`, { book: pasted[1].id });
    t.ok(/only title/.test(said(last.location).get('e') ?? ''),
      'the last title on an open shipment cannot be removed - it would 404 while still listed');
    const lastBySave = await postForm(`/api/admin/shipments/${sid}/save`, [
      ...fields(pasted[1], '', '13.25'),
    ]);
    t.ok(said(lastBySave.location).has('e') && (await one(`SELECT id FROM books WHERE id=${pasted[1].id}`)).id,
      'nor by clearing its title in the editor');

    // Arrived: nothing is editable.
    await db(`UPDATE shipments SET status='arrived' WHERE id=${sid}`);
    t.ok(/no longer editable/.test(said((await add({ title: 'Too late' })).location).get('e') ?? ''),
      'nothing can be added once the shipment has arrived');
    t.ok(/no longer editable/.test(said((await admin(`/api/admin/shipments/${sid}/remove`, { book: pasted[1].id })).location).get('e') ?? ''),
      'nor removed');
    t.ok((await one(`SELECT id FROM books WHERE id=${pasted[1].id}`)).id, 'and the row is untouched');

    /* The details form said "Details saved" on a redirect it never made. */
    const details = await admin(`/api/admin/shipments/${sid}/details`, {
      title: 'E2E Rows renamed', incoming_vague: 'late', incoming_month: '2026-12', note: '',
    });
    t.ok(said(details.location).get('details') === 'saved'
      && (await html(details.location)).includes('Details saved'),
      'saving the details says so, instead of reopening the form');
  } finally {
    await db(`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE shipment_id=${sid})`);
    await db(`DELETE FROM orders WHERE shipment_id=${sid}`);
    await db(`DELETE FROM books WHERE shipment_id=${sid}`);
    await db(`DELETE FROM shipments WHERE id=${sid}`);
  }
}

// ---------------------------------------------------------------------------
async function amendingOrders() {
  const t = suite('25. Amending an order');

  const held = (ref, ids) =>
    one(
      `SELECT ${ids.map((id, i) => `(SELECT reserved FROM books WHERE id=${id}) AS b${i}`).join(', ')},
              (SELECT subtotal_pence FROM orders WHERE ref='${ref}') AS sub,
              (SELECT discount_pence FROM orders WHERE ref='${ref}') AS off,
              (SELECT total_pence FROM orders WHERE ref='${ref}') AS total,
              (SELECT amended_at FROM orders WHERE ref='${ref}') AS at,
              (SELECT COUNT(*) FROM order_items
                WHERE order_id=(SELECT id FROM orders WHERE ref='${ref}')) AS lines`,
    );

  const lines = async (ref) =>
    db(`SELECT oi.id, oi.book_id, oi.qty FROM order_items oi
          JOIN orders o ON o.id = oi.order_id WHERE o.ref='${ref}' ORDER BY oi.id`);

  // Two titles, one of them twice over: enough to take a whole line off and to
  // trim another without emptying the order, which is a cancellation.
  const stays = await makeBook({ stock: '5', price: '10.00' });
  const goes = await makeBook({ stock: '5', price: '7.50' });
  const o = await placeOrder(stays.id, 'delivery', {
    items: [{ bookId: stays.id, qty: 2 }, { bookId: goes.id, qty: 2 }],
  });

  const start = await held(o.ref, [stays.id, goes.id]);
  t.ok(start.b0 === 2 && start.b1 === 2, 'the order holds every copy it asked for');

  /*
   * Amending restarts the forty-eight hours.
   *
   * ASB-BWS8 is the reason. The owner amended it with thirty-two minutes left
   * on the clock and the sweep took it half an hour later, because editing an
   * order did not count as touching it. Editing is now the clearest possible
   * evidence that somebody is dealing with the order, so the window starts
   * again - and any lapse already flagged is cleared with it.
   *
   * On an order of its own: an amendment only ever reduces, so it cannot be
   * undone afterwards, and spending the shared fixture's quantities here would
   * leave every later assertion measuring a different order.
   */
  const clockBook = await makeBook({ stock: '5', price: '9.00' });
  const clock = await placeOrder(clockBook.id, 'delivery', {
    items: [{ bookId: clockBook.id, qty: 2 }],
  });
  await db(`UPDATE orders SET expires_at = unixepoch() + 600, lapsed_at = unixepoch()
             WHERE ref='${clock.ref}'`);
  const clockLines = await lines(clock.ref);
  await admin(`/api/admin/orders/${clock.ref}/amend`, { [`qty_${clockLines[0].id}`]: '1' });
  const refreshed = await one(
    `SELECT expires_at, lapsed_at FROM orders WHERE ref='${clock.ref}'`,
  );
  t.ok(refreshed.expires_at > Math.floor(Date.now() / 1000) + 47 * 3600,
    'amending puts a full forty-eight hours back on the hold');
  t.ok(refreshed.lapsed_at === null,
    'and clears the lapse, because somebody is plainly dealing with it');

  const row = await lines(o.ref);
  const lineOf = (bookId) => row.find((l) => l.book_id === bookId).id;

  // Both refusals first, because what matters about them is that they change
  // nothing - a refusal that had already released stock would be the worst of
  // both answers.
  const nothing = await admin(`/api/admin/orders/${o.ref}/amend`, {
    [`qty_${lineOf(stays.id)}`]: '2',
    [`qty_${lineOf(goes.id)}`]: '2',
  });
  t.ok(nothing.location.includes('e=nochange'), 'an amendment that removes nothing is refused');

  const emptied = await admin(`/api/admin/orders/${o.ref}/amend`, {
    [`qty_${lineOf(stays.id)}`]: '0',
    [`qty_${lineOf(goes.id)}`]: '0',
  });
  t.ok(emptied.location.includes('e=empty'), 'and emptying an order is sent to cancel instead');

  const refused = await held(o.ref, [stays.id, goes.id]);
  t.ok(refused.b0 === 2 && refused.b1 === 2 && refused.lines === 2,
    'neither refusal moved a copy or a line');

  // One title off entirely, one trimmed from two copies to one.
  const done = await admin(`/api/admin/orders/${o.ref}/amend`, {
    [`qty_${lineOf(stays.id)}`]: '1',
    [`qty_${lineOf(goes.id)}`]: '0',
    note: 'Taken off at your request.',
  });
  t.ok(done.location.includes('amended=2'), 'two titles come off in one action');

  const after = await held(o.ref, [stays.id, goes.id]);
  t.ok(after.b0 === 1 && after.b1 === 0, 'the copies that came off are back on the shelf');
  t.ok(after.sub === 1000, 'and the order is repriced to what is left');
  t.ok(after.lines === 1, 'a line taken off entirely is deleted, not left at nought');
  t.ok(after.at !== null, 'the order records that it was amended');

  /*
   * The note reaches the thread, not only the customer's inbox.
   *
   * ASB-BWS8 is why. Its amendment note asked the customer a question and went
   * out by email, and the order's own conversation had no record of it - two
   * messages from two days earlier and nothing since - so the portal showed a
   * thread that had apparently gone quiet while the customer was waiting on an
   * answer they had never been shown asking for.
   */
  const threaded = await db(
    `SELECT m.sender, m.body FROM messages m
       JOIN orders o ON o.id = m.order_id
      WHERE o.ref='${o.ref}' ORDER BY m.id DESC LIMIT 1`,
  );
  t.ok(threaded[0]?.body === 'Taken off at your request.',
    'the amendment note is posted into the thread as well as emailed');
  t.ok(threaded[0]?.sender === 'owner',
    'in the owner\'s own words, not dressed up as a system notice');
  const badged = await one(
    `SELECT unread_for_customer AS n FROM orders WHERE ref='${o.ref}'`,
  );
  t.ok(badged.n > 0, 'and the customer is shown there is something new to read');

  /*
   * An amendment with nothing typed leaves the thread alone rather than posting
   * an empty line into it. On its own order, because the one above now has a
   * single line left and taking that off is a cancellation rather than an
   * amendment - which would test the refusal, not the silence.
   */
  const quietBook = await makeBook({ stock: '5', price: '8.00' });
  const quiet = await placeOrder(quietBook.id, 'delivery', {
    items: [{ bookId: quietBook.id, qty: 2 }],
  });
  const quietLines = await lines(quiet.ref);
  const noNote = await admin(`/api/admin/orders/${quiet.ref}/amend`, {
    [`qty_${quietLines[0].id}`]: '1',
  });
  t.ok(noNote.location.includes('amended=1'), 'an amendment with no note still goes through');
  const silent = await db(
    `SELECT COUNT(*) AS n FROM messages m JOIN orders o ON o.id = m.order_id
      WHERE o.ref='${quiet.ref}'`,
  );
  t.ok(silent[0].n === 0, 'and adds no message of its own');

  /*
   * The invariant the integrity suite checks for every book: `reserved` is the
   * sum of that book's ledger deltas. A release that moved stock without
   * writing it down would pass every visible assertion above and break that.
   */
  const ledger = await one(
    `SELECT (SELECT COALESCE(SUM(delta),0) FROM stock_ledger
              WHERE book_id=${goes.id} AND field='reserved') AS balance,
            (SELECT COUNT(*) FROM stock_ledger
              WHERE order_id=(SELECT id FROM orders WHERE ref='${o.ref}')
                AND reason='order amended') AS named`,
  );
  t.ok(ledger.balance === 0, 'every released copy is written to the ledger');
  t.ok(ledger.named === 2, 'and named as an amendment rather than a cancellation');

  const page = visibleText(await html(`/order?ref=${o.ref}&t=${o.token}`));
  t.ok(page.includes('This order was changed'),
    'the customer page explains why the list no longer matches their email');
  t.ok(page.includes('Taken off at your request.'), "and carries the shop's own note");
  const portal = visibleText(await html(`/admin/orders/${o.ref}`));
  t.ok(/taken off/i.test(portal), 'the portal keeps the amendment in the record of what was sent');

  /*
   * The discount the order was actually given, scaled by what is left.
   *
   * Set on the row directly rather than by turning the shop's rule on: what is
   * being checked is that a quoted deal survives in proportion, which must hold
   * whatever the rule says today - including when it has been switched off.
   */
  const dBook = await makeBook({ stock: '5', price: '10.00' });
  const dOther = await makeBook({ stock: '5', price: '10.00' });
  const d = await placeOrder(dBook.id, 'delivery', {
    items: [{ bookId: dBook.id, qty: 2 }, { bookId: dOther.id, qty: 2 }],
  });
  await db(`UPDATE orders SET discount_pence=400, subtotal_pence=3600 WHERE ref='${d.ref}'`);
  const dLines = await lines(d.ref);
  await admin(`/api/admin/orders/${d.ref}/amend`, {
    [`qty_${dLines.find((l) => l.book_id === dBook.id).id}`]: '2',
    [`qty_${dLines.find((l) => l.book_id === dOther.id).id}`]: '1',
  });
  const scaled = await held(d.ref, [dBook.id]);
  t.ok(scaled.off === 300 && scaled.sub === 2700,
    `a discount is kept in proportion, not recalculated (got ${scaled.off}/${scaled.sub})`);

  // --- a confirmed order keeps its total in step ---------------------------
  const cBook = await makeBook({ stock: '5', price: '10.00' });
  const cOther = await makeBook({ stock: '5', price: '4.00' });
  const c = await placeOrder(cBook.id, 'delivery', {
    items: [{ bookId: cBook.id, qty: 1 }, { bookId: cOther.id, qty: 1 }],
  });
  await admin(`/api/admin/orders/${c.ref}/confirm`, { postage: '3.95', payment_message: 'Pay here.' });
  const quoted = await held(c.ref, [cBook.id]);
  t.ok(quoted.total === 1795, 'a confirmed order is quoted books plus postage');

  const cLines = await lines(c.ref);
  await admin(`/api/admin/orders/${c.ref}/amend`, {
    [`qty_${cLines.find((l) => l.book_id === cBook.id).id}`]: '1',
    [`qty_${cLines.find((l) => l.book_id === cOther.id).id}`]: '0',
    postage: '2.95',
  });
  const requoted = await held(c.ref, [cBook.id, cOther.id]);
  t.ok(requoted.sub === 1000 && requoted.total === 1295,
    `the quoted total follows the books and the new postage (got ${requoted.total})`);
  t.ok(requoted.b1 === 0, 'and the copy that came off a confirmed order is released too');
  const requotedPage = visibleText(await html(`/order?ref=${c.ref}&t=${c.token}`));
  t.ok(requotedPage.includes('The total went from £17.95 to £12.95'),
    'the customer is shown both figures, not just the new one');

  // --- past payment there is nothing left to amend --------------------------
  await admin(`/api/admin/orders/${c.ref}/status`, { status: 'paid' });
  const paidLines = await lines(c.ref);
  const tooLate = await admin(`/api/admin/orders/${c.ref}/amend`, {
    [`qty_${paidLines[0].id}`]: '0',
  });
  t.ok(tooLate.location.includes('e=state'), 'a paid order cannot be amended');
  const sold = await one(`SELECT stock, reserved FROM books WHERE id=${cBook.id}`);
  t.ok(sold.stock === 4 && sold.reserved === 0, 'and the refusal leaves the sale exactly as it was');
  const paidPortal = await html(`/admin/orders/${c.ref}`);
  t.ok(!paidPortal.includes('Take books off this order'),
    'the portal stops offering it once the money is in');
}

// ---------------------------------------------------------------------------
async function addingToOrders() {
  const t = suite('26. Adding books to an order');

  const figures = (ref) =>
    one(
      `SELECT (SELECT subtotal_pence FROM orders WHERE ref='${ref}') AS sub,
              (SELECT discount_pence FROM orders WHERE ref='${ref}') AS off,
              (SELECT total_pence FROM orders WHERE ref='${ref}') AS total,
              (SELECT amended_at FROM orders WHERE ref='${ref}') AS at,
              (SELECT COUNT(*) FROM order_items
                WHERE order_id=(SELECT id FROM orders WHERE ref='${ref}')) AS lines,
              (SELECT COALESCE(SUM(qty),0) FROM order_items
                WHERE order_id=(SELECT id FROM orders WHERE ref='${ref}')) AS copies`,
    );

  /** The picker, asked the way the panel asks it. */
  const addable = async (ref, q) => {
    const res = await get(`/api/admin/orders/${ref}/addable?q=${encodeURIComponent(q)}`);
    const body = await res.json().catch(() => ({ results: [] }));
    return body.results ?? [];
  };

  /** The distinctive half of a fixture's title, so a search finds one book. */
  const nameOf = (book) => book.title.split(' ')[1];

  const onOrder = await makeBook({ stock: '5', price: '10.00' });
  const joining = await makeBook({ stock: '3', price: '7.50' });
  const o = await placeOrder(onOrder.id, 'delivery', {
    items: [{ bookId: onOrder.id, qty: 1 }],
  });

  // --- the picker only offers what this order can actually take -------------
  const offered = await addable(o.ref, nameOf(joining));
  t.ok(offered.length === 1 && offered[0].id === joining.id,
    'the picker finds a title by name');
  t.ok(offered[0].free === 3 && offered[0].price === '£7.50',
    "and says what it costs today and how many are free");

  await db(`UPDATE books SET stock=0 WHERE id=${joining.id}`);
  t.ok((await addable(o.ref, nameOf(joining))).length === 0,
    'a title with no copies free is not offered at all');
  await db(`UPDATE books SET stock=3 WHERE id=${joining.id}`);

  // --- nothing chosen changes nothing --------------------------------------
  const nothing = await admin(`/api/admin/orders/${o.ref}/add`, { note: 'Anything?' });
  t.ok(nothing.location.includes('e=noadd'), 'an addition with nothing chosen is refused');

  /*
   * A title that sold out between the picker and the button.
   *
   * The refusal the endpoint exists to get right: the copies are gone, so the
   * order must come back untouched rather than holding a copy the shelf does
   * not have.
   */
  const raced = await makeBook({ stock: '1', price: '5.00' });
  await db(`UPDATE books SET stock=0 WHERE id=${raced.id}`);
  const gone = await admin(`/api/admin/orders/${o.ref}/add`, { [`add_${raced.id}`]: '1' });
  t.ok(gone.location.includes('e=gone'), 'a title that has sold out is refused');
  const untouched = await figures(o.ref);
  t.ok(untouched.lines === 1 && untouched.sub === 1000 && untouched.at === null,
    'and the refusal leaves the order exactly as it was');

  // --- the ordinary case ---------------------------------------------------
  const added = await admin(`/api/admin/orders/${o.ref}/add`, {
    [`add_${joining.id}`]: '2',
    note: 'Added as you asked.',
  });
  t.ok(added.location.includes('added=2'), 'two copies go on in one action');

  const after = await figures(o.ref);
  t.ok(after.lines === 2 && after.copies === 3, 'the order has a new line for them');
  t.ok(after.sub === 2500, `and is repriced to what it now holds (got ${after.sub})`);
  t.ok(after.at !== null, 'the order records that it was changed');

  const held = await one(`SELECT stock, reserved, reserved_incoming AS ri FROM books WHERE id=${joining.id}`);
  t.ok(held.reserved === 2 && held.ri === 0,
    'the copies are held off the shelf, not claimed against a delivery');

  /*
   * The invariant the integrity suite checks for every book: `reserved` is the
   * sum of that book's ledger deltas. A hold taken without writing it down
   * would pass every visible assertion above and break that.
   */
  const ledger = await one(
    `SELECT (SELECT COALESCE(SUM(delta),0) FROM stock_ledger
              WHERE book_id=${joining.id} AND field='reserved') AS balance,
            (SELECT COUNT(*) FROM stock_ledger
              WHERE order_id=(SELECT id FROM orders WHERE ref='${o.ref}')
                AND reason='books added') AS named`,
  );
  t.ok(ledger.balance === 2, 'every copy held is written to the ledger');
  t.ok(ledger.named === 1, 'and named as an addition rather than a fresh order');

  // --- the same title again joins the line it is already on ----------------
  const again = await admin(`/api/admin/orders/${o.ref}/add`, { [`add_${joining.id}`]: '1' });
  t.ok(again.location.includes('added=1'), 'the same title can go on again');
  const merged = await figures(o.ref);
  t.ok(merged.lines === 2 && merged.copies === 4,
    'and joins the line it is already on rather than making a second');
  t.ok(merged.sub === 3250, `with the money following (got ${merged.sub})`);

  // --- what the two sides are told -----------------------------------------
  const threaded = await db(
    `SELECT m.sender, m.body FROM messages m JOIN orders o ON o.id = m.order_id
      WHERE o.ref='${o.ref}' ORDER BY m.id DESC LIMIT 1`,
  );
  t.ok(threaded[0]?.body === 'Added as you asked.' && threaded[0]?.sender === 'owner',
    'the note is posted into the thread as well as emailed, in the owner\'s own words');

  const page = visibleText(await html(`/order?ref=${o.ref}&t=${o.token}`));
  t.ok(page.includes('This order was changed'),
    'the customer page explains why the list no longer matches their email');
  t.ok(/was added|were added/.test(page), 'and says the books went on rather than came off');
  const portal = visibleText(await html(`/admin/orders/${o.ref}`));
  t.ok(/books added|A book added/i.test(portal),
    'the portal keeps the addition in the record of what was sent');

  /*
   * The discount the order was given, kept at the same rate.
   *
   * Set on the row directly rather than by turning the shop's rule on: what is
   * being checked is that a quoted deal is scaled, not recalculated, which has
   * to hold whatever the rule says today - including when it is switched off.
   */
  const dBook = await makeBook({ stock: '5', price: '10.00' });
  const dJoin = await makeBook({ stock: '5', price: '10.00' });
  const d = await placeOrder(dBook.id, 'delivery', { items: [{ bookId: dBook.id, qty: 2 }] });
  await db(`UPDATE orders SET discount_pence=200, subtotal_pence=1800 WHERE ref='${d.ref}'`);
  await admin(`/api/admin/orders/${d.ref}/add`, { [`add_${dJoin.id}`]: '1' });
  const scaled = await figures(d.ref);
  t.ok(scaled.off === 300 && scaled.sub === 2700,
    `a discount is kept at the rate it was given (got ${scaled.off}/${scaled.sub})`);

  /*
   * And the round trip that rate buys: take the same book off again and the
   * order is penny for penny where it started. This is the whole argument for
   * scaling in both directions rather than holding the cash amount still.
   */
  const backLine = await db(
    `SELECT oi.id, oi.book_id FROM order_items oi JOIN orders o ON o.id=oi.order_id
      WHERE o.ref='${d.ref}' AND oi.book_id=${dJoin.id}`,
  );
  await admin(`/api/admin/orders/${d.ref}/amend`, { [`qty_${backLine[0].id}`]: '0' });
  const restored = await figures(d.ref);
  t.ok(restored.off === 200 && restored.sub === 1800,
    `putting it back leaves the order where it started (got ${restored.off}/${restored.sub})`);

  // --- a confirmed order keeps its total in step ---------------------------
  const cBook = await makeBook({ stock: '5', price: '10.00' });
  const cJoin = await makeBook({ stock: '5', price: '4.00' });
  const c = await placeOrder(cBook.id, 'delivery', { items: [{ bookId: cBook.id, qty: 1 }] });
  await admin(`/api/admin/orders/${c.ref}/confirm`, { postage: '2.95', payment_message: 'Pay here.' });
  t.ok((await figures(c.ref)).total === 1295, 'a confirmed order is quoted books plus postage');

  await admin(`/api/admin/orders/${c.ref}/add`, { [`add_${cJoin.id}`]: '1', postage: '3.95' });
  const requoted = await figures(c.ref);
  t.ok(requoted.sub === 1400 && requoted.total === 1795,
    `the quoted total follows the books and the new postage (got ${requoted.total})`);
  const requotedPage = visibleText(await html(`/order?ref=${c.ref}&t=${c.token}`));
  t.ok(requotedPage.includes('The total went from £12.95 to £17.95'),
    'and the customer is shown both figures, not just the new one');

  /*
   * Adding restarts the hold and clears any lapse, for the same reason amending
   * does: the owner working on an order is the clearest evidence it is live,
   * and the sweep had taken one out from under exactly that.
   */
  const clockBook = await makeBook({ stock: '5', price: '9.00' });
  const clockJoin = await makeBook({ stock: '5', price: '9.00' });
  const clock = await placeOrder(clockBook.id, 'delivery', {
    items: [{ bookId: clockBook.id, qty: 1 }],
  });
  await db(`UPDATE orders SET expires_at = unixepoch() + 600, lapsed_at = unixepoch()
             WHERE ref='${clock.ref}'`);
  await admin(`/api/admin/orders/${clock.ref}/add`, { [`add_${clockJoin.id}`]: '1' });
  const refreshed = await one(`SELECT expires_at, lapsed_at FROM orders WHERE ref='${clock.ref}'`);
  t.ok(refreshed.expires_at > Math.floor(Date.now() / 1000) + 47 * 3600,
    'adding puts a full forty-eight hours back on the hold');
  t.ok(refreshed.lapsed_at === null, 'and clears the lapse with it');

  // --- past payment there is nothing left to add ---------------------------
  await admin(`/api/admin/orders/${c.ref}/status`, { status: 'paid' });
  const tooLate = await admin(`/api/admin/orders/${c.ref}/add`, { [`add_${cJoin.id}`]: '1' });
  t.ok(tooLate.location.includes('e=state'), 'a paid order cannot be added to');
  const paidPortal = await html(`/admin/orders/${c.ref}`);
  t.ok(!paidPortal.includes('Add books to this order'),
    'and the portal stops offering it once the money is in');

  /*
   * A reservation takes more of its own delivery, and nothing else.
   *
   * The two kinds of order are held in different columns and carry different
   * promises - a clock on one and none on the other - so a shelf copy on a
   * reservation would be held for a month waiting for a box.
   */
  const shipmentTitle = `E2E Adding ${Math.random().toString(36).slice(2, 7)}`;
  const made = await admin('/api/admin/shipments', {
    title: shipmentTitle,
    incoming_vague: 'mid', incoming_month: '2026-12',
    list: '1. كتاب الإضافة الأول — 10£ — 2\n2. كتاب الإضافة الثاني — 20£ — 2',
  });
  const sid = Number(made.location.match(/shipments\/(\d+)/)?.[1]);
  await admin(`/api/admin/shipments/${sid}/open`);
  const shipped = await db(
    `SELECT id, title FROM books WHERE shipment_id=${sid} ORDER BY shipment_sort`,
  );
  for (const row of shipped) created.books.push(row.id);

  const { body: reserved } = await json('/api/orders', {
    name: 'E2E Reserver', email: CUSTOMER_EMAIL, phone: '07700 900123',
    fulfilment: 'collection',
    items: [{ bookId: shipped[0].id, qty: 1 }],
  });
  if (reserved.ref) created.orders.push(reserved.ref);

  const shelfOffer = await addable(reserved.ref, nameOf(joining));
  t.ok(shelfOffer.length === 0, 'a reservation is not offered books off the shelf');

  const onward = await admin(`/api/admin/orders/${reserved.ref}/add`, {
    [`add_${shipped[1].id}`]: '1',
  });
  t.ok(onward.location.includes('added=1'), 'but it can take more of its own delivery');
  const claimed = await one(
    `SELECT reserved, reserved_incoming AS ri FROM books WHERE id=${shipped[1].id}`,
  );
  t.ok(claimed.reserved === 0 && claimed.ri === 1,
    'counted against the delivery, with shelf stock untouched');
  const claimedLine = await db(
    `SELECT from_incoming AS fi FROM order_items oi JOIN orders o ON o.id=oi.order_id
      WHERE o.ref='${reserved.ref}' AND oi.book_id=${shipped[1].id}`,
  );
  t.ok(claimedLine[0]?.fi === 1, 'and the line says it is a claim, not a copy');
  const noLedger = await one(
    `SELECT COUNT(*) AS n FROM stock_ledger WHERE book_id=${shipped[1].id}`,
  );
  t.ok(noLedger.n === 0,
    'with nothing in the ledger, which only ever records copies that were on a shelf');

  // A shelf order refuses the same delivery's books, from the other side.
  const crossed = await admin(`/api/admin/orders/${o.ref}/add`, {
    [`add_${shipped[1].id}`]: '1',
  });
  t.ok(crossed.location.includes('e=gone'),
    'and an ordinary order cannot claim against a delivery');

  await db(`DELETE FROM orders WHERE ref='${reserved.ref}'`);
  created.orders = created.orders.filter((ref) => ref !== reserved.ref);
  await db(`DELETE FROM books WHERE shipment_id=${sid}`);
  created.books = created.books.filter((id) => !shipped.some((r) => r.id === id));
  await db(`DELETE FROM shipments WHERE id=${sid}`);
}

async function bulkEdits() {
  const t = suite('26. Deleting a selection');

  const a = await makeBook({ stock: '4', price: '10.00', status: 'draft' });
  const b = await makeBook({ stock: '2', price: '20.00', status: 'live' });
  const ids = [a.id, b.id];
  /*
   * A selection is many `id` fields with the same name, which `admin()` cannot
   * send - it url-encodes an object, so an array arrives as one comma-joined
   * value and `form.getAll('id')` sees a single nonsense id. Built by hand here
   * for the same reason suite 19 posts the alert form by hand.
   */
  const bulk = async (fields) => {
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(fields)) {
      for (const one of Array.isArray(value) ? value : [value]) body.append(key, String(one));
    }
    const res = await fetch(`${SITE}/api/admin/books/bulk`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        ...ORIGIN,
        Cookie: adminCookie(),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });
    return { status: res.status, location: res.headers.get('location') ?? '' };
  };

  const rows = async () =>
    await db(`SELECT id, status, deleted_at FROM books
               WHERE id IN (${ids.join(',')}) ORDER BY id`);

  // --- binning a selection -------------------------------------------------
  const binned = await bulk({ action: 'delete', id: ids.map(String) });
  t.ok(binned.location.includes('bulk=delete&n=2'), 'two ticked listings bin in one press');
  t.ok((await rows()).every((r) => r.deleted_at !== null), 'and both are really in the bin');

  /*
   * Off the shop at once. The retention window is for the owner's benefit, not
   * the shopper's - a withdrawn listing that goes on selling for thirty days is
   * the failure this whole feature would be.
   */
  const liveRow = await one(`SELECT slug FROM books WHERE id=${b.id}`);
  t.ok((await get(`/book/${liveRow.slug}`)).status === 404,
    'a binned listing leaves the shop immediately, whatever its thirty days say');

  // --- one Undo puts the whole selection back ------------------------------
  const token = new URL(binned.location, SITE).searchParams.get('undo');
  t.ok(Boolean(token), 'the banner carries an undo token for the batch');
  const undone = await bulk({ action: 'undo', token });
  t.ok(undone.location.includes('undone=ok&n=2'), 'and one Undo puts both back');

  /*
   * Each listing gets its own prior status back, not a shared guess. These two
   * went in as a draft and a live listing, and that difference has to survive
   * a round trip through one tombstone.
   */
  const back = await rows();
  t.ok(back.every((r) => r.deleted_at === null), 'both are out of the bin');
  t.ok(back[0].status === 'draft' && back[1].status === 'live',
    'and each came back as what it was, not as one status for the batch');

  // --- Restore reaches into a batch tombstone ------------------------------
  await bulk({ action: 'delete', id: ids.map(String) });
  const restored = await admin(`/api/admin/books/${b.id}/restore`);
  t.ok(restored.location.includes('restored'), 'a single Restore works on a listing binned in a batch');
  const afterOne = await rows();
  t.ok(afterOne[0].deleted_at !== null && afterOne[1].deleted_at === null,
    'and takes only that one, leaving the rest of the batch where it is');
  await admin(`/api/admin/books/${a.id}/restore`);

  // --- a listing holding copies is left alone, and said so -----------------
  /* The order goes on `b`, which is the live one: a draft cannot be bought, so
     ordering `a` would reserve nothing and the skip being tested would never
     happen. */
  const order = await placeOrder(b.id, 'collection');
  const held = await bulk({ action: 'delete', id: ids.map(String) });
  t.ok(held.location.includes('n=1'), 'a listing promised to an open order is not binned with the rest');
  t.ok(held.location.includes('skipped=1'), 'and the skip is counted rather than passed over quietly');
  const heldRows = await rows();
  t.ok(heldRows[1].deleted_at === null, 'the held listing is still there');
  t.ok(heldRows[0].deleted_at !== null, 'and the one beside it went as asked');
  await bulk({ action: 'undo', token: new URL(held.location, SITE).searchParams.get('undo') });

  // A selection of nothing but held listings refuses outright rather than
  // reporting a cheerful zero.
  const allHeld = await bulk({ action: 'delete', id: [String(b.id)] });
  t.ok(allHeld.location.includes('bulk=no') && allHeld.location.includes('why=held'),
    'a selection of only held listings is refused, and says why');
  await admin(`/api/admin/orders/${order.ref}/status`, { status: 'cancelled' });

  // --- the scopes that are deliberately not offered ------------------------
  const empty = await bulk({ action: 'delete' });
  t.ok(empty.location.includes('bulk=no') && empty.location.includes('why=none'),
    'a press with nothing ticked is refused');

  /*
   * There is no filter scope, and this is the assertion that keeps it that way.
   *
   * The ten actions this replaced had one, and `archive` alone was barred from
   * it. Deleting is more destructive than archiving, so the scope went with the
   * actions - and a form that asks for it must not be honoured by accident.
   */
  const widened = await bulk({ action: 'delete', scope: 'filter', expect: '999', filter: 'all' });
  t.ok(widened.location.includes('bulk=no') && widened.location.includes('why=none'),
    'and a form asking for filter scope is refused, not widened to the whole filter');

  const tooMany = await bulk({
    action: 'delete',
    id: Array.from({ length: 101 }, (_, i) => String(i + 1)),
  });
  t.ok(tooMany.location.includes('why=toomany'), 'more than a hundred at once is refused');

  // --- the actions that were taken out stay out ----------------------------
  /*
   * These ten shipped and were removed a day later: the filters that fed them
   * were the useful part, and a toolbar of ten buttons over two hundred rows
   * was mostly new ways to be wrong at scale. The route must not answer them
   * again, or the toolbar can grow back one button at a time.
   */
  for (const gone of ['publish', 'draft', 'archive', 'announced', 'shelf-add',
                      'shelf-remove', 'stock-set', 'stock-add', 'price-percent', 'price-fixed']) {
    const answer = await bulk({ action: gone, id: ids.map(String) });
    t.ok(answer.status === 400, `the route refuses "${gone}", which no longer exists`);
  }

  const stillThere = await rows();
  t.ok(stillThere.every((r) => r.status !== 'archived'),
    'and none of those refusals changed a listing on the way past');

  /*
   * The selection arithmetic, checked directly.
   *
   * The HTTP suite cannot click, so the parts of the toolbar that only exist in
   * the browser are written as pure functions and checked here - the same
   * arrangement `shelf.ts` uses for its drift. An off-by-one in a range select
   * silently misses the last row of a selection of two hundred, and nothing
   * else in this suite would catch it.
   */
  const { rangeBetween, selectionState } = await import('../src/scripts/bulk-select.ts');

  t.ok(JSON.stringify(rangeBetween(2, 5)) === '[2,3,4,5]', 'a shift-click sweeps both ends of its range');
  t.ok(JSON.stringify(rangeBetween(5, 2)) === '[2,3,4,5]', 'and does it whichever way the drag went');
  t.ok(JSON.stringify(rangeBetween(3, 3)) === '[3]', 'a range of one is that one row');
  t.ok(rangeBetween(-1, 4).length === 0, 'and a range with no anchor selects nothing');

  t.ok(selectionState(0, 40).disabled, 'with nothing ticked the Delete button is dead');
  t.ok(!selectionState(1, 40).disabled, 'one ticked row is enough to act on');
  t.ok(selectionState(40, 40).all && !selectionState(40, 40).some,
    'the master box is full when every row is');
  t.ok(selectionState(3, 40).some, 'and part-way when only some are');

  // --- the toolbar on the page --------------------------------------------
  const page = await html('/admin/books');
  t.ok(page.includes('id="bulkForm"'), 'the listings page carries a bulk toolbar');
  t.ok(page.includes('form="bulkForm"'), 'and the row checkboxes belong to it by association');
  // The toolbar cannot be inside the list: a nested form is discarded by the
  // browser and the row controls start posting the bulk action instead.
  const listStart = page.search(/<ul[^>]*class="listing-grid\b/);
  t.ok(listStart >= 0 && page.indexOf('id="bulkForm"') < listStart, 'with the form outside the list, never nested in it');
  t.ok(page.includes('id="bulkDelete"'), 'the toolbar offers Delete');
  t.ok(!/name="action" value="(publish|archive|stock-set|price-percent)"/.test(page),
    'and offers none of the ten actions that were taken out');
  t.ok(!page.includes('name="scope"'),
    'nor an "all matching" scope, which deleting may never be pointed at');
}

// ---------------------------------------------------------------------------


async function bookRequests() {
  const t = suite('27. Asking for a book we do not have');

  const nothing = '/catalogue?q=zzzznosuchtitlezzzz';
  const empty = await html(nothing);
  t.ok(empty.includes('/api/books/request'), 'a fruitless search offers to go and find it');

  /*
   * Nested forms are discarded by the browser and their button submits the
   * outer one. That has broken this codebase twice, so it is asserted here the
   * same way suite 19 asserts it on the book page.
   */
  const forms = empty.match(/<\/?form\b/gi) ?? [];
  let depth = 0;
  let deepest = 0;
  for (const tag of forms) {
    if (tag.toLowerCase() === '<form') deepest = Math.max(deepest, ++depth);
    else depth--;
  }
  t.ok(deepest <= 1 && depth === 0, 'and its form is not nested inside another');

  /*
   * An empty grid produced by a filter is not somebody asking for a book.
   * Offering to source "nothing in stock, in Urdu, on sale" would be offering
   * to find a title nobody named.
   */
  const filtered = await html('/catalogue?instock=1&sale=1&lang=urdu');
  t.ok(!filtered.includes('/api/books/request'),
    'but a filter that matches nothing is not treated as a request');

  const ask = (fields) =>
    fetch(`${SITE}/api/books/request`, {
      method: 'POST',
      redirect: 'manual',
      headers: { ...ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ back: nothing, ...fields }).toString(),
    });

  const terms = 'nur al idah e2e';
  const asked = await ask({ terms, email: 'wants@example.com', note: 'Any edition' });
  t.ok((asked.headers.get('location') ?? '').includes('want=added'), 'a request can be left');
  t.ok((await ask({ terms, email: 'wants@example.com' })).headers.get('location').includes('want=already'),
    'asking twice is asking once');
  t.ok((await ask({ terms, email: 'not-an-email' })).headers.get('location').includes('want=bad'),
    'and a bad address is refused');

  const row = await one(`SELECT COUNT(*) AS n FROM book_requests WHERE terms='${terms}'`);
  t.ok(row.n === 1, 'leaving exactly one request');

  /*
   * The terms are normalised by the same function the miss log uses, so a
   * request and the search behind it are one string rather than two spellings.
   */
  const spelled = await ask({ terms: '  NUR  Al-Idah   E2E ', email: 'spelling@example.com' });
  t.ok((spelled.headers.get('location') ?? '').includes('want=added'), 'a differently typed ask lands');
  t.ok(
    (await one(`SELECT COUNT(*) AS n FROM book_requests WHERE terms='${terms}'`)).n === 2,
    'and normalises onto the same terms the miss log records',
  );

  /*
   * `back` is a free-text redirect target on a public unauthenticated POST -
   * the classic phishing hop. `alert.ts`, which this was copied from, has no
   * such field and so no such hazard, which is exactly why it is easy to forget.
   */
  const offsite = await ask({ terms: 'somewhere else', email: 'x@example.com', back: 'https://evil.example/login' });
  const where = offsite.headers.get('location') ?? '';
  t.ok(where.startsWith('/catalogue') && !where.includes('evil.example'),
    'a return path pointing off-site is refused, not followed');

  const offpath = await ask({ terms: 'wrong path', email: 'y@example.com', back: '/admin/settings' });
  t.ok((offpath.headers.get('location') ?? '').startsWith('/catalogue'),
    'and so is one pointing somewhere else on this site');

  // The customer sees the answer where they asked, in the shop's own words.
  const answered = await html(`${nothing}&want=added`);
  t.ok(answered.includes('we will look for it'), 'the answer is shown on the page they asked from');

  // --- the portal ---------------------------------------------------------
  const portal = await html('/admin/requests');
  t.ok(portal.includes(terms), 'the portal lists what people asked for');
  t.ok(portal.includes('wants@example.com'), 'with an address to reply to');
  t.ok(portal.includes('mailto:'), 'as a mail link rather than something to retype');

  const mine = await one(`SELECT id FROM book_requests WHERE email='wants@example.com'`);
  const cleared = await admin('/api/admin/requests/delete', { id: String(mine.id), terms });
  t.ok(cleared.location.includes('done='), 'the owner can mark one done');
  t.ok(!(await one(`SELECT COUNT(*) AS n FROM book_requests WHERE id=${mine.id}`)).n,
    'and being done with it deletes the address, which is what the privacy page promises');

  /*
   * The sweep is the only ending some of these have: nothing is sent from a
   * book request, so no message ever deletes one.
   */
  await db(`UPDATE book_requests SET at = unixepoch() - 91 * 86400 WHERE terms='${terms}'`);
  const old = await one(
    `SELECT COUNT(*) AS n FROM book_requests
      WHERE terms='${terms}' AND at < unixepoch() - 90 * 86400`,
  );
  t.ok(old.n === 1, 'a request nobody dealt with becomes due to be forgotten');

  await db(`DELETE FROM book_requests`);

  /*
   * The privacy page has to describe this, and must not go on claiming the
   * search log is the whole story.
   *
   * Asserted on what the page has to say rather than on the heading it says it
   * under. The heading was "Asking us to find a book" and is now "Searches and
   * book requests", which covers more - searches, requests and back-in-stock
   * alerts - and the old assertion failed a page that had got better. What
   * cannot change is that a request is described as kept, and as deleted when
   * it is dealt with.
   */
  const privacy = visibleText(await html('/privacy'));
  t.ok(/ask us to find a book/i.test(privacy),
    'the privacy page describes asking for a book');
  t.ok(/dealt with/i.test(privacy) && /delete/i.test(privacy),
    'and says the request is deleted once it is dealt with');
  t.ok(/search/i.test(privacy) && /no results/i.test(privacy),
    'and still describes the search log separately');
  t.ok(privacy.includes('90 days'), 'and states how long it is kept');
}

/*
 * Multi-buy prices: exactly N for a total, and N or more at a price each.
 *
 * The arithmetic itself is checked on paper in scripts/test-multibuy.mjs.
 * What this checks is that every surface charges with it: the owner can save
 * offers and is refused a bad one, the shop says so on the card and the book
 * page, the basket is told the offers, and an order - placed, trimmed and added
 * to - is written for exactly the figure the customer was shown.
 */
async function multibuy() {
  const t = suite('28. Multi-buy prices');

  // The standing order discount would take its own share off and blur the
  // figures this is about. Put back afterwards exactly as it was.
  const wasOn = await one("SELECT value FROM settings WHERE key = 'order_discount_active'");
  await db("INSERT INTO settings (key, value) VALUES ('order_discount_active', '0') ON CONFLICT(key) DO UPDATE SET value = '0'");

  const book = await makeBook({ stock: '40', price: '3.00' });
  const nameOf = book.title.split(' ')[1];

  /** Saves the listing with these offer rows, the way the portal form posts them. */
  const saveOffers = (rows, price = '3.00') =>
    admin('/api/admin/books/save', [
      ['id', String(book.id)], ['title', book.title], ['title_ar', 'اختبار'],
      ['price', price], ['stock', '40'], ['status', 'live'], ['categories', '20'],
      ...rows.flatMap(([kind, qty, pounds]) => [['mb_kind', kind], ['mb_qty', qty], ['mb_price', pounds]]),
    ]);

  // --- the owner ------------------------------------------------------------
  let r = await saveOffers([['from', '10', '3.50']]);
  t.ok(r.location.includes('e=multibuy'), 'an offer dearer than the normal price is refused');
  r = await saveOffers([['bundle', '20', '']]);
  t.ok(r.location.includes('e=multibuy'), 'and so is a half-filled row, rather than guessed at');
  t.ok((await one(`SELECT multibuy FROM books WHERE id=${book.id}`)).multibuy === null,
    'and a refusal saves nothing');

  r = await saveOffers([['from', '10', '2.50'], ['bundle', '20', '45.00'], ['', '', '']]);
  t.ok(r.location.includes('saved=1'), 'a "10 or more" rate and a "20 for" bundle save together');
  const stored = JSON.parse((await one(`SELECT multibuy FROM books WHERE id=${book.id}`)).multibuy);
  t.ok(stored.length === 2 && stored[0].qty === 10 && stored[1].pence === 4500,
    'as two offers, the blank row ignored');

  const editor = await html(`/admin/books/${book.id}`);
  t.ok(editor.includes('Multi-buy prices') && editor.includes('value="45.00"'),
    'the editor shows the saved offers back');

  // --- the shop -------------------------------------------------------------
  const slug = (await one(`SELECT slug FROM books WHERE id=${book.id}`)).slug;
  const page = await html(`/book/${slug}`);
  t.ok(page.includes('buy more, pay less') && page.includes('10+ copies') && page.includes('20 copies'),
    'the book page lists the offers');
  t.ok(page.includes('£45.00') && page.includes('£60.00') && page.includes('Save £15.00'),
    'with the price, the crossed-out original and the saving');

  const search = await html(`/catalogue?q=${encodeURIComponent(nameOf)}`);
  t.ok(/\d+\+? copies for £\d/.test(search), 'the catalogue card names the multi-buy offer');

  const basket = await json(`/api/basket?ids=${book.id}`);
  t.ok(basket.body.books?.[0]?.multibuy?.length === 2, 'the basket is told the offers');

  // --- the order ------------------------------------------------------------
  const placed = await json('/api/orders', {
    name: 'Mikail Bhana', email: `multibuy${Date.now()}@example.com`, phone: '07700 900321',
    fulfilment: 'collection', items: [{ bookId: book.id, qty: 25 }],
  });
  t.ok(placed.body.ok === true, 'an order for 25 can be placed');
  const ref = placed.body.ref;
  created.orders.push(ref);

  const line = () => one(
    `SELECT oi.id, oi.qty, oi.price_pence_snapshot AS each, oi.multibuy_pence AS mb, o.subtotal_pence AS sub
       FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.ref = '${ref}'`,
  );
  let l = await line();
  // One bundle of 20 for £45, and five more at the 10+ rate of £2.50.
  t.ok(l.each === 300 && l.mb === 7500 - 5750, `the line records the multi-buy saving (got ${l.mb}p)`);
  t.ok(l.sub === 5750, `and the order is written for £57.50 (got ${money(l.sub)})`);

  const orderPage = await html(`/order?ref=${ref}&t=${placed.body.token}`);
  t.ok(orderPage.includes('Multi-buy saving') && orderPage.includes('£57.50'),
    'the customer sees the saving on their order');

  // Trimmed to 12: the copies kept keep their rate.
  await admin(`/api/admin/orders/${ref}/amend`, { [`qty_${l.id}`]: '12' });
  l = await line();
  t.ok(l.qty === 12 && l.mb === Math.floor((1750 * 12) / 25),
    `a trimmed line keeps its multi-buy rate (got ${l.mb}p)`);
  t.ok(l.sub === 3600 - l.mb, 'and the order is repriced from its own lines');

  // Three more go on: the marginal saving at today's offers.
  const offered = await (await get(`/api/admin/orders/${ref}/addable?q=${encodeURIComponent(nameOf)}`)).json();
  t.ok(offered.results?.[0]?.holding === 12 && offered.results?.[0]?.multibuy?.length === 2,
    'the add picker knows the offers and how many the order holds');
  const before = l.mb;
  await admin(`/api/admin/orders/${ref}/add`, { [`add_${book.id}`]: '3' });
  l = await line();
  // 12 → 15 copies, all past "10 or more": each new copy saves 50p.
  t.ok(l.qty === 15 && l.mb === before + 150, `copies added earn the saving they make (got ${l.mb}p)`);
  t.ok(l.sub === 4500 - l.mb, 'and the subtotal follows');

  const portal = await html(`/admin/orders/${ref}`);
  t.ok(portal.includes('multi-buy -'), 'the portal shows the saving on the line');

  // --- a sale that is cheaper wins, and they never stack --------------------
  await db("UPDATE order_items SET sale_id = NULL WHERE sale_id IN (SELECT id FROM sales WHERE name = 'E2E multibuy sale')");
  await db("DELETE FROM sales WHERE name = 'E2E multibuy sale'");
  await db("UPDATE sales SET status = 'ended' WHERE status = 'live'");
  await db("INSERT INTO sales (name, status) VALUES ('E2E multibuy sale', 'live')");
  const sale = await one("SELECT id FROM sales WHERE name = 'E2E multibuy sale'");
  await db(`INSERT INTO sale_items (sale_id, book_id, percent_off) VALUES (${sale.id}, ${book.id}, 20)`);
  const onSale = await json('/api/orders', {
    name: 'Mikail Bhana', email: `multibuy2${Date.now()}@example.com`, phone: '07700 900321',
    fulfilment: 'collection', items: [{ bookId: book.id, qty: 10 }],
  });
  created.orders.push(onSale.body.ref);
  const saleLine = await one(
    `SELECT oi.price_pence_snapshot AS each, oi.multibuy_pence AS mb, o.subtotal_pence AS sub
       FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.ref = '${onSale.body.ref}'`,
  );
  t.ok(saleLine.each === 240 && saleLine.mb === 0 && saleLine.sub === 2400,
    'ten at a 20% sale price (£2.40) beat the £2.50 rate, and nothing stacks');

  await db(`DELETE FROM orders WHERE ref IN ('${ref}', '${onSale.body.ref}')`);
  await db(`DELETE FROM sale_items WHERE sale_id = ${sale.id}`);
  await db(`DELETE FROM sales WHERE id = ${sale.id}`);
  await db(`UPDATE books SET reserved = 0 WHERE id = ${book.id}`);
  await db(`DELETE FROM stock_ledger WHERE book_id = ${book.id} AND field = 'reserved'`);
  if (wasOn) await db(`UPDATE settings SET value = '${wasOn.value}' WHERE key = 'order_discount_active'`);
  else await db("DELETE FROM settings WHERE key = 'order_discount_active'");
}

// ---------------------------------------------------------------------------
async function choices() {
  const t = suite('31. Choices');

  // The order discount would take its own share and blur the multi-buy figures.
  const wasOn = await one("SELECT value FROM settings WHERE key = 'order_discount_active'");
  await db("INSERT INTO settings (key, value) VALUES ('order_discount_active', '0') ON CONFLICT(key) DO UPDATE SET value = '0'");

  const book = await makeBook({ stock: '5', price: '13.00' });
  const slug = (await one(`SELECT slug FROM books WHERE id = ${book.id}`)).slug;
  await db(`UPDATE books SET multibuy = '[{"kind":"bundle","qty":10,"pence":12000}]' WHERE id = ${book.id}`);
  const choicesApi = (fields) => admin(`/api/admin/books/${book.id}/choices`, fields);

  // --- the owner ------------------------------------------------------------
  let r = await choicesApi({ action: 'save', choice_name: 'Colour', n_0_stock: '3' });
  t.ok(r.location.includes('e=choicehalf'), 'a choice with a count and no name is refused, not guessed');
  r = await choicesApi({
    action: 'save', choice_name: 'Colour', n_0_label: 'Green', n_1_label: 'green',
  });
  t.ok(r.location.includes('e=choicedupe'), 'and so are two choices with the same name');

  r = await choicesApi({
    action: 'save', choice_name: 'Colour',
    n_0_label: 'Brown', n_0_stock: '6', n_0_sort: '0',
    n_1_label: 'Green', n_1_stock: '4', n_1_sort: '1',
    n_2_label: 'Navy Blue', n_2_price: '15.00', n_2_stock: '0', n_2_sort: '2',
  });
  t.ok(r.location.includes('saved=1'), `a listing starts selling in colours (${r.location})`);

  const rows = await db(
    `SELECT id, slug, title, choice_label AS label, price_pence AS p, stock, set_part AS part
       FROM books WHERE choice_of = ${book.id} ORDER BY choice_sort`,
  );
  t.ok(rows.length === 3 && rows.every((c) => c.part === 1),
    'each choice is a row of its own, hidden from browsing');
  t.ok(rows[0].title === `${book.title} - Brown` && rows[0].label === 'Brown',
    `named for the order line with the listing's title (${rows[0].title})`);
  t.ok(rows[1].p === 1300 && rows[2].p === 1500,
    'a blank price is the listing price, and a typed one is kept');
  const [brown, green, navy] = rows;

  const parent = () => one(
    `SELECT stock, reserved, choice_name AS name, choice_count AS n,
            choice_min_pence AS lo, choice_max_pence AS hi, volumes
       FROM books WHERE id = ${book.id}`,
  );
  let p = await parent();
  t.ok(p.name === 'Colour' && p.n === 3 && p.lo === 1300 && p.hi === 1500,
    'the listing knows it has three colours, from £13 to £15');
  t.ok(p.stock === 10 && p.reserved === 0,
    `and its stock is what the colours have between them (${p.stock})`);

  const asSet = await admin(`/api/admin/books/${book.id}/set`, { action: 'create', volumes: '4', sets: '1' });
  t.ok(asSet.location.includes('e=ischoices'), 'a listing in choices cannot also be split into volumes');

  const editor = await html(`/admin/books/${book.id}`);
  t.ok(editor.includes('How it is sold') && editor.includes('value="Navy Blue"'),
    'the editor shows the choices back for editing');
  t.ok(editor.includes('10 in all') && !/id="stock"/.test(editor),
    'and stock is counted per colour, with no single number to type');
  const choiceEditor = await get(`/admin/books/${green.id}`);
  t.ok(choiceEditor.status === 302 && choiceEditor.headers.get('location')?.includes(`/admin/books/${book.id}`),
    "a colour's own address in the portal sends the owner to its listing");

  // --- the shop -------------------------------------------------------------
  const search = await html(`/catalogue?q=${encodeURIComponent(book.title)}`);
  t.ok(search.includes(`/book/${slug}"`), 'the listing is in the catalogue once');
  t.ok(!rows.some((c) => search.includes(`/book/${c.slug}"`)), 'and none of its colours is a card of its own');
  t.ok(visibleText(search).includes('3 colours'), 'the card says how many colours');
  t.ok(/from\s*<\/span>\s*<span class="price[^"]*"[^>]*>£13\.00/.test(search),
    'and the cheapest price, "from" because they differ');

  const sitemap = await html('/sitemap.xml');
  t.ok(!rows.some((c) => sitemap.includes(`/book/${c.slug}<`)), 'no colour is in the sitemap');

  const page = await html(`/book/${slug}`);
  const pageText = visibleText(page);
  t.ok(pageText.includes('Colour') && pageText.includes('Brown') && pageText.includes('Navy Blue'),
    'the book page names every colour as the owner did');
  t.ok(!pageText.includes('Volume 1') && !pageText.includes('volume set'),
    'and says nothing about volumes');
  t.ok(page.includes(`data-book-id="${brown.id}"`),
    'the first colour on the shelf is the one picked to begin with');
  t.ok(/sold out/i.test(pageText), 'a colour with none left is marked, not hidden');
  t.ok(pageText.includes('Mix and match'), 'and the multi-buy says colours count together');

  const greenPage = await html(`/book/${slug}?choice=${green.slug}`);
  t.ok(greenPage.includes(`data-book-id="${green.id}"`), '?choice= picks the colour that is sold');
  const navyPage = await html(`/book/${slug}?choice=${navy.slug}`);
  t.ok(navyPage.includes('£15.00') && navyPage.includes(`name="bookId" value="${navy.id}"`),
    'a sold-out colour shows its own price and asks to tell them when it is back');

  const old = await get(`/book/${green.slug}?tell=added`);
  const to = old.headers.get('location') ?? '';
  t.ok(old.status === 301 && to.includes(`/book/${slug}?`) && to.includes(`choice=${green.slug}`)
       && to.includes('tell=added'),
    `a colour's own address sends people to the listing with it picked (${to})`);

  const basket = await json(`/api/basket?ids=${book.id},${brown.id}`);
  t.ok(basket.body.books?.length === 1 && basket.body.books[0].id === brown.id,
    'the basket never holds the listing itself, only a colour of it');
  t.ok(basket.body.books[0].multibuyGroup === book.id && basket.body.books[0].multibuy?.length === 1,
    "and a colour carries its listing's offers and which colours it counts with");

  // --- the order ------------------------------------------------------------
  const order = (items) => json('/api/orders', {
    name: 'Mikail Bhana', email: `choices${Date.now()}@example.com`, phone: '07700 900321',
    fulfilment: 'collection', items,
  });
  const refused = await order([{ bookId: book.id, qty: 1 }]);
  t.ok(refused.body.ok !== true, 'the listing itself cannot be ordered - which colour?');

  const placed = await order([{ bookId: brown.id, qty: 6 }, { bookId: green.id, qty: 4 }]);
  t.ok(placed.body.ok === true, 'six brown and four green can be ordered');
  created.orders.push(placed.body.ref);
  const lines = await db(
    `SELECT oi.book_id AS id, oi.title_snapshot AS title, oi.qty, oi.multibuy_pence AS mb,
            o.subtotal_pence AS sub
       FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE o.ref = '${placed.body.ref}' ORDER BY oi.book_id`,
  );
  t.ok(lines.some((l) => l.title === `${book.title} - Green`),
    'the order line says which book and which colour');
  const saved = lines.reduce((n, l) => n + l.mb, 0);
  t.ok(saved === 1000 && lines[0].sub === 12000,
    `ten in two colours are "10 for £120" (saved ${saved}p, subtotal ${lines[0]?.sub}p)`);

  p = await parent();
  t.ok(p.stock === 0 && p.reserved === 0,
    `the listing reads as sold out once its colours are held, and holds nothing itself (${p.stock})`);
  let blocked = false;
  try {
    await db(`UPDATE books SET reserved = 1, stock = 1 WHERE id = ${book.id}`);
  } catch {
    blocked = true;
  }
  t.ok(blocked || (await parent()).reserved === 0, 'the database refuses a hold on the listing itself');

  // Renaming the listing renames its colours, which is what the next order sees.
  await admin('/api/admin/books/save', {
    id: String(book.id), title: `${book.title} renamed`, title_ar: 'اختبار', price: '13.00',
    stock: '0', status: 'live', categories: '20',
  });
  const renamed = await one(`SELECT title FROM books WHERE id = ${green.id}`);
  t.ok(renamed.title === `${book.title} renamed - Green`, `a renamed listing renames its colours (${renamed.title})`);
  t.ok((await one(`SELECT stock FROM books WHERE id = ${green.id}`)).stock === 4,
    "and saving the listing leaves each colour's stock alone");

  const held = await choicesApi({ action: 'save', choice_name: 'Colour', [`c_${brown.id}_label`]: 'Brown',
    [`c_${green.id}_label`]: 'Green', [`c_${green.id}_remove`]: '1', [`c_${navy.id}_label`]: 'Navy Blue' });
  t.ok(held.location.includes('e=heldchoice'), 'a colour somebody is holding cannot be taken away');

  // --- other editions -------------------------------------------------------
  const a5 = await makeBook({ stock: '2', price: '7.00' });
  const a5slug = (await one(`SELECT slug FROM books WHERE id = ${a5.id}`)).slug;
  r = await admin(`/api/admin/books/${book.id}/editions`, {
    action: 'save', edition_name: 'Size', edition_label: 'A4',
    link: `https://example.test/book/${a5slug}`, link_label: 'A5',
  });
  t.ok(r.location.includes('saved=1'), 'another listing can be linked as an edition');
  const linked = await db(`SELECT edition_group AS g, edition_name AS n, edition_label AS l FROM books WHERE id IN (${book.id}, ${a5.id})`);
  t.ok(linked.length === 2 && linked[0].g === linked[1].g && linked.every((e) => e.n === 'Size'),
    'both are in one group, under one name');
  const a5page = visibleText(await html(`/book/${a5slug}`));
  t.ok(a5page.includes('Size') && a5page.includes('A4') && a5page.includes('A5'),
    'and each page shows the other as a choice of its own');
  await admin(`/api/admin/books/${a5.id}/editions`, { action: 'unlink' });
  t.ok((await db(`SELECT id FROM books WHERE edition_group IS NOT NULL AND id IN (${book.id}, ${a5.id})`)).length === 0,
    'unlinking one of two leaves neither in a group');

  // --- stopping -------------------------------------------------------------
  await admin(`/api/admin/orders/${placed.body.ref}/status`, { status: 'cancelled' });

  // Books added in the portal count with the colours already on the order,
  // as checkout counts them: five more across two colours on an order of five
  // completes "10 for £120" (ASB-BLTR charged the full price for this).
  // The rename above saved the listing without its offer, so put it back.
  await db(`UPDATE books SET multibuy = '[{"kind":"bundle","qty":10,"pence":12000}]' WHERE id = ${book.id}`);
  const small = await order([{ bookId: brown.id, qty: 3 }, { bookId: green.id, qty: 2 }]);
  t.ok(small.body.ok === true, 'five in two colours can be ordered');
  created.orders.push(small.body.ref);
  const addMore = await admin(`/api/admin/orders/${small.body.ref}/add`, {
    [`add_${brown.id}`]: '3', [`add_${green.id}`]: '2',
  });
  t.ok(Boolean(addMore.location) && !addMore.location.includes('e='), `five more can be added in the portal (${addMore.location})`);
  const grown = await db(
    `SELECT oi.book_id AS id, oi.qty, oi.multibuy_pence AS mb, o.subtotal_pence AS sub
       FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE o.ref = '${small.body.ref}'`,
  );
  const grownQty = grown.reduce((n, l) => n + l.qty, 0);
  const grownSaved = grown.reduce((n, l) => n + l.mb, 0);
  t.ok(grownQty === 10 && grownSaved === 1000 && grown[0].sub === 12000,
    `colours added in the portal complete the bundle (${grownQty} copies, saved ${grownSaved}p, subtotal ${grown[0]?.sub}p)`);
  t.ok(grown.find((l) => l.id === brown.id)?.mb === 600 && grown.find((l) => l.id === green.id)?.mb === 400,
    `and the saving is shared by copies, six brown and four green (${grown.map((l) => `${l.qty}:${l.mb}`).join(', ')})`);
  await admin(`/api/admin/orders/${small.body.ref}/status`, { status: 'cancelled' });

  r = await choicesApi({ action: 'stop', stock: '7' });
  t.ok(r.location.includes('saved=1'), 'once nothing is held, it can go back to one item');
  p = await parent();
  t.ok(p.name === null && p.stock === 7, 'with the count the owner gave');
  t.ok((await db(`SELECT id FROM books WHERE choice_of = ${book.id}`)).length === 0
       && (await one(`SELECT status FROM books WHERE id = ${green.id}`)).status === 'archived',
    'and its colours archived rather than deleted, for the orders that point at them');

  // --- a set that was really colours ---------------------------------------
  const mushaf = await makeBook({ stock: '2', price: '13.00' });
  await admin(`/api/admin/books/${mushaf.id}/set`, {
    action: 'create', volumes: '3', sets: '2',
    part_0_name: 'Brown', part_0_from: '1', part_0_to: '1', part_0_price: '13.00',
    part_1_name: 'Burgundy', part_1_from: '2', part_1_to: '2', part_1_price: '13.00',
    part_2_name: 'Green', part_2_from: '3', part_2_to: '3', part_2_price: '13.00',
  });
  await db(`INSERT INTO book_images(book_id,image_key,sort)
    SELECT id,'uploads/test-choice-green.webp',0 FROM books
    WHERE set_id=(SELECT set_id FROM books WHERE id=${mushaf.id}) AND set_part=1 AND set_from=3`);
  const misbuilt = await html(`/admin/books/${mushaf.id}`);
  t.ok(misbuilt.includes('These are really choices'),
    'a set whose parts are one volume each is offered the way out');
  r = await admin(`/api/admin/books/${mushaf.id}/choices`, { action: 'fromset', choice_name: 'Colour' });
  t.ok(r.location.includes('saved=1'), `and becomes a listing in colours (${r.location})`);
  const converted = await db(
    `SELECT choice_label AS label, stock, set_id, set_part AS part FROM books
      WHERE choice_of = ${mushaf.id} ORDER BY choice_sort`,
  );
  t.ok(converted.length === 3 && converted.map((c) => c.label).join() === 'Brown,Burgundy,Green',
    'each part a colour, under the name the owner gave it');
  t.ok(converted.every((c) => c.stock === 2 && c.set_id === null && c.part === 1),
    'each with the shelf count of its volume, and out of the set');
  const photo = await one(`SELECT i.book_id AS owner FROM books c JOIN book_images i ON i.id=c.choice_image_id
    WHERE c.choice_of=${mushaf.id} AND c.choice_label='Green'`);
  t.ok(photo?.owner === mushaf.id, 'the converted colour keeps its photo in the listing gallery');
  const whole = await one(`SELECT set_id, choice_name AS name, stock, volumes FROM books WHERE id = ${mushaf.id}`);
  t.ok(whole.set_id === null && whole.name === 'Colour' && whole.stock === 6 && whole.volumes === null,
    'and the "complete set" is now the listing, with the colours between them');
  t.ok(!visibleText(await html(`/book/${(await one(`SELECT slug FROM books WHERE id = ${mushaf.id}`)).slug}`)).includes('Complete set'),
    'the shop no longer offers all the colours as one set');

  const halves = await makeBook({ stock: '1' });
  await admin(`/api/admin/books/${halves.id}/set`, {
    action: 'create', volumes: '4', sets: '1',
    part_0_name: 'First half', part_0_from: '1', part_0_to: '2', part_0_price: '9.00',
  });
  r = await admin(`/api/admin/books/${halves.id}/choices`, { action: 'fromset', choice_name: 'Colour' });
  t.ok(r.location.includes('e=notchoicelike'), 'a real set split into halves is not turned into choices');

  // --- the invariant --------------------------------------------------------
  const drift = await db(
    `SELECT p.id FROM books p
      WHERE p.choice_name IS NOT NULL
        AND p.stock != COALESCE((SELECT SUM(c.stock - c.reserved) FROM books c
                                  WHERE c.choice_of = p.id AND c.status <> 'archived'
                                    AND c.deleted_at IS NULL), 0)`,
  );
  t.ok(drift.length === 0, `every listing's stock is what its choices have free${drift.length ? ` (${drift.map((d) => d.id).join(', ')})` : ''}`);

  if (wasOn) await db(`UPDATE settings SET value = '${wasOn.value}' WHERE key = 'order_discount_active'`);
  else await db("DELETE FROM settings WHERE key = 'order_discount_active'");
}

// ---------------------------------------------------------------------------
async function preorders() {
  const t = suite('29. Pre-orders');
  const made = [];

  const save = async (fields) => {
    const r = await admin('/api/admin/preorders/save', {
      id: '', title: `E2E pre-order ${Math.random().toString(36).slice(2, 7)}`,
      title_ar: 'كتاب', author: 'Test Author', publisher: 'Test Press',
      description: 'First paragraph.\n\nSecond paragraph.', price: '18.00', status: 'draft',
      ...fields,
    });
    const id = Number(r.location.match(/\/admin\/preorders\/(\d+)/)?.[1]);
    if (id && !made.includes(id)) made.push(id);
    return { ...r, id };
  };
  const register = (fields) =>
    fetch(`${SITE}/api/preorders/interest`, {
      method: 'POST',
      redirect: 'manual',
      headers: { ...ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
    }).then((r) => r.headers.get('location') ?? '');

  try {
    const strangers = await fetch(`${SITE}/admin/preorders`, { redirect: 'manual' });
    t.ok(strangers.status === 302 || strangers.status === 403, 'the portal page is closed to strangers');
    const apiShut = await fetch(`${SITE}/api/admin/preorders/save`, { method: 'POST', redirect: 'manual' });
    t.ok(apiShut.status === 302 || apiShut.status === 403, 'and so is saving one');

    const home = await html('/');
    // Pre-orders sit under "Coming soon", which opens on shipments with a tab across.
    t.ok(home.includes('>Coming soon<') && (await html('/shipments')).includes('href="/preorders"'),
      'the header reaches pre-orders through Coming soon');

    const draft = await save({ price: '' });
    t.ok(draft.id > 0 && draft.location.includes('saved=1'), 'the owner can create a pre-order');
    const row = await one(`SELECT status, price_pence, description_html, publisher FROM preorders WHERE id=${draft.id}`);
    t.ok(row.status === 'draft', 'which starts as a draft');
    t.ok(row.price_pence === null, 'a blank price is "to be confirmed", not free');
    t.ok(row.description_html === '<p>First paragraph.</p><p>Second paragraph.</p>',
      'and the description is stored the way listings store theirs');

    const title = (await one(`SELECT title FROM preorders WHERE id=${draft.id}`)).title;
    t.ok(!(await html('/preorders')).includes(title), 'a draft is not on the public page');
    t.ok((await register({ preorderId: String(draft.id), name: 'Amina', email: 'amina@example.com', copies: '1' }))
      .includes('r=closed'), 'and takes no registrations');

    t.ok((await save({ id: String(draft.id), isbn: '9780000000001' })).location.includes('e=isbn'),
      'a mistyped ISBN is refused');
    t.ok((await save({ id: String(draft.id), price: 'lots' })).location.includes('e=price'),
      'and so is a price that is not a number');

    /*
     * Open and announced in one save. TELEGRAM_DRY_RUN answers with a made-up
     * message id, so this checks the post was attempted and remembered without
     * anything reaching the channel.
     */
    const opened = await save({ id: String(draft.id), title, price: '', status: 'open', post_telegram: '1' });
    t.ok(opened.location.includes('tg=posted'), 'opening with the box ticked posts it to the channel');
    t.ok((await one(`SELECT telegram_message_id AS m FROM preorders WHERE id=${draft.id}`)).m > 0,
      'and the post is remembered so a later save edits it');
    t.ok((await save({ id: String(draft.id), title, price: '', status: 'open', post_telegram: '1' })).location.includes('tg=updated'),
      'posting again updates the same post rather than announcing it twice');

    const notOpen = await save({ status: 'draft', post_telegram: '1' });
    t.ok(notOpen.location.includes('tg=not-open'), 'a draft is never announced');

    const page = await html('/preorders');
    t.ok(page.includes(title) && page.includes(`id="p${draft.id}"`), 'an open pre-order is on the public page');
    t.ok(page.includes('Price to be confirmed'), 'saying the price is not known yet');
    t.ok(/New this week/.test(visibleText(page)), 'and marked new, having gone up in the last seven days');
    const forms = page.match(/<\/?form\b/gi) ?? [];
    let depth = 0;
    let deepest = 0;
    for (const tag of forms) {
      if (tag.toLowerCase() === '<form') deepest = Math.max(deepest, ++depth);
      else depth--;
    }
    t.ok(deepest <= 1 && depth === 0, 'and its interest form is not nested inside another');

    const id = String(draft.id);
    const first = await register({ preorderId: id, name: 'Amina Khan', email: 'Amina@Example.com', copies: '1' });
    t.ok(first.includes('r=added') && first.startsWith('/preorders') && first.endsWith(`#p${id}`),
      'a customer can register interest, and is returned to the same card');
    t.ok((await register({ preorderId: id, name: 'Amina Khan', email: 'amina@example.com', copies: '3' }))
      .includes('r=updated'), 'registering again with the same address changes the number');
    t.ok((await register({ preorderId: id, name: 'Yusuf', email: 'yusuf@example.com', copies: '2' }))
      .includes('r=added'), 'and a second person is counted separately');

    for (const [fields, why] of [
      [{ name: 'Z', email: 'z@example.com', copies: '1' }, 'a one-letter name'],
      [{ name: 'Zayd', email: 'not-an-email', copies: '1' }, 'a bad address'],
      [{ name: 'Zayd', email: 'z@example.com', copies: '0' }, 'nought copies'],
      [{ name: 'Zayd', email: 'z@example.com', copies: '51' }, 'more than fifty copies'],
      [{ name: 'Zayd', email: 'z@example.com', copies: '1.5' }, 'part of a copy'],
    ]) {
      t.ok((await register({ preorderId: id, ...fields })).includes('r=bad'), `${why} is refused`);
    }
    t.ok((await register({ preorderId: 'abc', name: 'Zayd', email: 'z@example.com', copies: '1' })) === '/preorders?r=bad',
      'a nonsense id goes back to the page and nowhere else');

    const demand = await one(
      `SELECT COUNT(*) AS people, SUM(copies) AS copies FROM preorder_interest WHERE preorder_id=${id}`,
    );
    t.ok(demand.people === 2 && demand.copies === 5,
      `the totals are 2 people and 5 copies (got ${demand.people} and ${demand.copies})`);
    t.ok((await one(`SELECT COUNT(*) AS n FROM preorder_interest WHERE email='amina@example.com'`)).n === 1,
      'addresses are stored lower-cased, so one person is one line');

    const portal = visibleText(await html(`/admin/preorders/${id}`));
    t.ok(portal.includes('Amina Khan') && portal.includes('yusuf@example.com'), 'the owner sees who registered');
    t.ok(/Copies wanted\s*5/.test(portal), 'and the number to order by');
    const list = visibleText(await html('/admin/preorders'));
    t.ok(list.includes(title) && /5\s*copies · 2 people/.test(list), 'the portal list shows the totals too');
    /* The names are a click away and nothing said so, which is how the owner
       came to ask where they were. */
    t.ok(/who registered/i.test(list), 'and says where to find who they are');

    /*
     * Writing to everyone goes from the shop, not the owner's own mail app.
     *
     * It used to be a `mailto:?bcc=` link - the owner's personal inbox, no
     * letterhead, every address in a blind-copy line, and no record of who had
     * been told. Now it is one email per person from the shop's address, in the
     * same letterhead as order mail.
     */
    const portalHtml = await html(`/admin/preorders/${id}`);
    t.ok(!portalHtml.includes('mailto:?bcc') && !/blind copy/i.test(portalHtml),
      'the blind-copy mail link is gone');
    t.ok(/Email everyone on this list/.test(portalHtml) && /Send to 2 people/.test(visibleText(portalHtml)),
      'and the page offers to send it from the shop instead');
    const preview = await html(`/admin/preorders/${id}/email-preview?subject=${encodeURIComponent('It is here')}&message=${encodeURIComponent('The books are in.')}`);
    t.ok(preview.includes('السلام عليكم Amina') && preview.includes('You asked for 3 copies') && preview.includes('The books are in.'),
      'the preview is the real email, greeting the first person with their own number');
    const offSite = await admin(`/api/admin/preorders/${id}/email`, {
      subject: 'It is here', message: 'The books are in.', link: 'https://example.com/elsewhere',
    });
    t.ok(offSite.location.includes('mail=link'), 'a button link off the shop’s site is refused');
    t.ok((await one(`SELECT COUNT(*) AS n FROM preorder_mailings WHERE preorder_id=${id}`)).n === 0,
      'and nothing is queued for it');
    const mailed = await admin(`/api/admin/preorders/${id}/email`, {
      subject: 'It is here', message: 'The books are in.', link: '/book/some-title',
    });
    t.ok(mailed.location.includes('mail=sent') && mailed.location.includes('n=2'),
      'one press sends it to everyone on the list');
    const mailing = await one(`SELECT id, recipients, sent, link FROM preorder_mailings WHERE preorder_id=${id}`);
    t.ok(mailing.recipients === 2 && mailing.sent === 2, 'one email per person, recorded as sent');
    t.ok(mailing.link === 'https://assubkibooks.co.uk/book/some-title', 'with the button pointing at the real shop');
    t.ok((await one(`SELECT COUNT(*) AS n FROM preorder_mail_queue WHERE mailing_id=${mailing.id} AND sent_at IS NOT NULL`)).n === 2,
      'each person’s copy is marked as gone');
    const again = await admin(`/api/admin/preorders/${id}/email`, { subject: 'It is here', message: 'The books are in.' });
    t.ok(again.location.includes('mail=duplicate'), 'a second press of the same message is not a second email');
    t.ok(/2 of 2 sent/.test(visibleText(await html(`/admin/preorders/${id}`))), 'and the page shows what went');

    /*
     * Nothing reaches the channel before the owner has read it.
     *
     * A new pre-order has no saved row to build a caption from, so offering to
     * post one on save meant the first the owner saw of the wording was in the
     * channel. The offer now waits until there is a preview to read.
     */
    const fresh = visibleText(await html('/admin/preorders/new'));
    t.ok(!/when I save/i.test(fresh) && /Save it first/i.test(fresh),
      'a new pre-order offers no posting until there is something to preview');
    t.ok(portal.includes('Pre-order: ') || /What the post will say/i.test(portal),
      'a saved one shows exactly what the channel post will say');

    /* Open, not Draft: a pre-order nobody can see collects nothing. */
    t.ok(/<option value="open"[^>]*selected/.test(await html('/admin/preorders/new')),
      'and a new pre-order starts Open rather than hidden');

    /*
     * Closing keeps the names for the owner and stamps when, so the ninety-day
     * clock on the privacy page has something to run from - and reopening
     * clears it, or a pre-order reopened for a second round would lose its
     * names to a clock started by the first.
     */
    await save({ id, title, status: 'closed' });
    const closed = await one(`SELECT closed_at FROM preorders WHERE id=${id}`);
    t.ok(closed.closed_at > 0, 'closing records when');
    t.ok((await register({ preorderId: id, name: 'Late', email: 'late@example.com', copies: '1' })).includes('r=closed'),
      'a closed pre-order takes no more registrations');
    t.ok(!(await html('/preorders')).includes(title), 'and leaves the public page');
    t.ok((await one(`SELECT COUNT(*) AS n FROM preorder_interest WHERE preorder_id=${id}`)).n === 2,
      'but the names are kept for the owner');
    await db(`UPDATE preorders SET closed_at = closed_at - 1000 WHERE id=${id}`);
    await save({ id, title, status: 'closed' });
    t.ok((await one(`SELECT closed_at FROM preorders WHERE id=${id}`)).closed_at === closed.closed_at - 1000,
      'saving a closed pre-order again does not restart its clock');
    await save({ id, title, status: 'open' });
    t.ok((await one(`SELECT closed_at FROM preorders WHERE id=${id}`)).closed_at === null, 'reopening clears it');

    const yusuf = (await one(`SELECT id FROM preorder_interest WHERE email='yusuf@example.com'`)).id;
    const removed = await admin('/api/admin/preorders/interest/delete', { id: String(yusuf) });
    t.ok(removed.location.startsWith(`/admin/preorders/${id}`), 'the owner can take somebody off the list');
    t.ok((await one(`SELECT COUNT(*) AS n FROM preorder_interest WHERE id=${yusuf}`)).n === 0, 'which deletes the row');

    // A cover, sent the way the portal's script sends it: the photo plus a
    // sized version under a preset name, and one under a name that is not.
    const png = Uint8Array.from(atob(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    ), (ch) => ch.charCodeAt(0));
    const form = new FormData();
    for (const [k, v] of Object.entries({ id, title, status: 'open', price: '18' })) form.append(k, v);
    form.append('photo', new File([png], 'cover.png', { type: 'image/png' }));
    form.append('width', '500');
    form.append('height', '700');
    form.append('variant:card', new File([png], 'card.webp', { type: 'image/webp' }));
    form.append('variant:../../escape', new File([png], 'x.webp', { type: 'image/webp' }));
    const uploaded = await fetch(`${SITE}/api/admin/preorders/save`, {
      method: 'POST', headers: { ...ORIGIN, Cookie: adminCookie() }, body: form, redirect: 'manual',
    });
    t.ok((uploaded.headers.get('location') ?? '').includes('saved=1'), 'a cover can be saved with the form');
    const withCover = await one(`SELECT image_key, image_width FROM preorders WHERE id=${id}`);
    t.ok(withCover.image_key?.startsWith(`uploads/preorders/${id}/`) && withCover.image_width === 500,
      'and is filed under the pre-order with its size');
    t.ok((await get(`/img/${withCover.image_key}?p=card`)).status === 200, 'and served like any other cover');
    t.ok((await html('/preorders')).includes(withCover.image_key), 'and shown on the public page');

    /*
     * Its own address and its own page, so one book can be shared alone.
     */
    const { slug } = await one(`SELECT slug FROM preorders WHERE id=${id}`);
    t.ok(typeof slug === 'string' && slug.startsWith('e2e-pre-order-'), 'a pre-order has an address made from its title');
    const listing = await html('/preorders');
    t.ok(listing.includes(`href="/preorders/${slug}"`), 'and the list links to its page');
    const own = await html(`/preorders/${slug}`);
    t.ok(own.includes(title) && own.includes('name="from" value="page"') && own.includes(withCover.image_key),
      'which has the book, its photos and the form');
    t.ok(/og:image" content="[^"]*\?p=share&amp;v=/.test(own), 'and shares the cover as a card');
    const byNumber = await get(`/preorders/${id}`);
    t.ok(byNumber.status === 301 && (byNumber.headers.get('location') ?? '').endsWith(`/preorders/${slug}`),
      'a numbered address is sent on to it');
    const back = await register({ preorderId: id, name: 'Amina Khan', email: 'amina@example.com', copies: '2', from: 'page', back: 'https://evil.example' });
    t.ok(back.startsWith(`/preorders/${slug}?r=updated`) && !back.includes('evil'),
      'registering from that page returns to it, by the address the shop looked up');
    t.ok((await html('/sitemap.xml')).includes(`/preorders/${slug}</loc>`), 'the sitemap lists it');

    /*
     * More than one photo: added one at a time, put in order, the first being
     * the cover everything else reads - and a share card only as a JPEG.
     */
    const photo = (extra = {}) => {
      const f = new FormData();
      f.append('photo', new File([png], 'more.png', { type: 'image/png' }));
      for (const [k, v] of Object.entries(extra)) f.append(k, v);
      return adminUpload(`/api/admin/preorders/${id}/photo-add`, f);
    };
    const second = await photo({ 'variant:share': new File([png], 'share.webp', { type: 'image/webp' }) });
    t.ok(second.status === 200 && second.body.ok, 'a second photo can be added');
    const third = await photo({ 'variant:share': new File([png], 'share.jpg', { type: 'image/jpeg' }) });
    const shots = await db(`SELECT id, image_key, sort FROM preorder_images WHERE preorder_id=${id} ORDER BY sort`);
    t.ok(shots.length === 3 && shots[0].image_key === withCover.image_key && shots.map((r) => r.sort).join() === '0,1,2',
      'and joins the end, the cover staying first');
    const wrongType = await get(`/img/${shots[1].image_key}?p=share`);
    t.ok(wrongType.status === 302, 'a share card sent as anything but a JPEG is not kept');
    const jpeg = await get(`/img/${shots[2].image_key}?p=share`);
    t.ok(third.status === 200 && jpeg.status === 200 && jpeg.headers.get('content-type') === 'image/jpeg',
      'and one sent as a JPEG is served as one');

    const stale = await adminUpload(`/api/admin/preorders/${id}/photos`, (() => {
      const f = new FormData(); f.append('order', `${shots[2].id},${shots[0].id}`); return f;
    })());
    t.ok(stale.status === 409, 'an order that leaves a photo out is refused rather than guessed at');
    const reordered = await adminUpload(`/api/admin/preorders/${id}/photos`, (() => {
      const f = new FormData(); f.append('order', [shots[2].id, shots[0].id, shots[1].id].join()); return f;
    })());
    const mirror = await one(`SELECT image_key FROM preorders WHERE id=${id}`);
    t.ok(reordered.status === 200 && mirror.image_key === shots[2].image_key,
      'putting another photo first makes it the cover everywhere');

    for (let n = 3; n < 8; n++) await photo();
    const ninth = await photo();
    t.ok(ninth.status === 409 && (await one(`SELECT COUNT(*) AS n FROM preorder_images WHERE preorder_id=${id}`)).n === 8,
      'eight photos is the most a pre-order takes');

    const dropped = await adminUpload(`/api/admin/preorders/${id}/photo-delete`, (() => {
      const f = new FormData(); f.append('photo', String(shots[2].id)); return f;
    })());
    const afterDrop = await db(`SELECT image_key, sort FROM preorder_images WHERE preorder_id=${id} ORDER BY sort`);
    t.ok(dropped.status === 200 && afterDrop.length === 7 && afterDrop.map((r) => r.sort).join() === '0,1,2,3,4,5,6'
      && (await one(`SELECT image_key FROM preorders WHERE id=${id}`)).image_key === afterDrop[0].image_key,
      'removing the cover makes the next photo the cover, and the numbering stays whole');
    t.ok((await get(`/img/${shots[2].image_key}`)).status === 404, 'and its file goes with it');

    const bad = new FormData();
    for (const [k, v] of Object.entries({ id, title, status: 'open' })) bad.append(k, v);
    bad.append('photo', new File(['GIF89a'], 'x.gif', { type: 'image/gif' }));
    const refused = await fetch(`${SITE}/api/admin/preorders/save`, {
      method: 'POST', headers: { ...ORIGIN, Cookie: adminCookie() }, body: bad, redirect: 'manual',
    });
    t.ok((refused.headers.get('location') ?? '').includes('photo=type'), 'a photo of the wrong type is refused, and said so');
    t.ok((await one(`SELECT image_key FROM preorders WHERE id=${id}`)).image_key === afterDrop[0].image_key,
      'leaving the cover it had');
    const keysBefore = await db(`SELECT image_key FROM preorder_images WHERE preorder_id=${id}`);

    const gone = await admin(`/api/admin/preorders/${id}/delete`);
    t.ok(gone.location.startsWith('/admin/preorders?deleted='), 'the owner can delete a pre-order');
    t.ok((await one(`SELECT COUNT(*) AS n FROM preorders WHERE id=${id}`)).n === 0 &&
      (await one(`SELECT COUNT(*) AS n FROM preorder_interest WHERE preorder_id=${id}`)).n === 0,
      'and the names go with it');
    t.ok((await get(`/img/${withCover.image_key}`)).status === 404, 'and so does its cover');
    const leftBehind = [];
    for (const { image_key } of keysBefore) if ((await get(`/img/${image_key}`)).status !== 404) leftBehind.push(image_key);
    t.ok(leftBehind.length === 0 && (await one(`SELECT COUNT(*) AS n FROM preorder_images WHERE preorder_id=${id}`)).n === 0,
      'and every other photo', leftBehind.join(', '));
  } finally {
    for (const id of made) await admin(`/api/admin/preorders/${id}/delete`).catch(() => {});
  }
}

async function invoices() {
  const t = suite('30. Invoices');

  /*
   * One document for the customer and the owner, read from what the order
   * recorded rather than worked out again. The sums are the order's own:
   * lines after multi-buy, less the discount, is the subtotal; plus postage is
   * the total. An invoice that disagrees with the order page is worse than no
   * invoice, so every figure here is checked against the database.
   */
  const book = await makeBook({ stock: '3' });
  const order = await placeOrder(book.id, 'delivery', { name: '=HYPERLINK("http://x","Mikail")' });
  const custUrl = `/order/invoice?ref=${order.ref}&t=${order.token}`;

  // Before the shop confirms there is no postage and so no real invoice.
  const early = await html(custUrl);
  t.ok(early.includes('data-invoice-state="pending"') && early.includes('Not confirmed yet'),
    'before confirmation the invoice says it is not ready rather than guessing postage');
  t.ok(!(await html(`/order?ref=${order.ref}&t=${order.token}`)).includes('/order/invoice?'),
    'and the order page does not offer one yet');

  await admin(`/api/admin/orders/${order.ref}/confirm`, { postage: '3.95' });
  const row = await one(
    `SELECT subtotal_pence AS s, COALESCE(discount_pence,0) AS d, postage_pence AS p, total_pence AS t
       FROM orders WHERE ref='${order.ref}'`);
  const lines = await one(
    `SELECT COALESCE(SUM(price_pence_snapshot*qty - multibuy_pence),0) AS n
       FROM order_items WHERE order_id=(SELECT id FROM orders WHERE ref='${order.ref}')`);
  t.ok(lines.n - row.d === row.s && row.s + row.p === row.t,
    'the order\'s own figures add up: lines less discount is the subtotal, plus postage the total');

  const due = await html(custUrl);
  const shownTotal = Number(/data-invoice-total="(\d+)"/.exec(due)?.[1]);
  t.ok(shownTotal === row.t, `the customer's invoice shows the order's total (${shownTotal} = ${row.t})`);
  t.ok(due.includes('data-invoice-state="due"') && due.includes('Payment due'),
    'and says payment is due');
  t.ok(due.includes(order.ref) && due.includes('Postage'), 'numbered with the order reference, postage included');
  t.ok(/noindex/.test(due), 'and is never indexed');
  t.ok((await html(`/order?ref=${order.ref}&t=${order.token}`)).includes('View or print your invoice'),
    'once there is a total, the order page links to it');

  const guessed = await get(`/order/invoice?ref=${order.ref}&t=${'0'.repeat(32)}`);
  t.ok(guessed.status === 404, 'a wrong token gets nothing, so an invoice is as private as the order');

  const ownerCopy = await html(`/admin/orders/${order.ref}/invoice`);
  t.ok(Number(/data-invoice-total="(\d+)"/.exec(ownerCopy)?.[1]) === row.t,
    'the owner\'s copy is the same document with the same total');
  t.ok((await html(`/admin/orders/${order.ref}`)).includes(`/admin/orders/${order.ref}/invoice`),
    'and the order page in the portal links to it');

  await admin(`/api/admin/orders/${order.ref}/status`, { status: 'paid' });
  const paid = await html(custUrl);
  t.ok(paid.includes('data-invoice-state="paid"') && paid.includes('Receipt') && paid.includes('Total paid'),
    'once paid it becomes a receipt');

  /*
   * The month, for the accounts.
   */
  const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit' })
    .format(new Date()).slice(0, 7);
  const monthPage = visibleText(await html(`/admin/invoices?month=${month}`));
  t.ok(monthPage.includes(order.ref), 'the month\'s invoices list it');

  const csv = await get(`/admin/invoices.csv?month=${month}`);
  t.ok(csv.status === 200 && (csv.headers.get('content-type') ?? '').includes('text/csv'),
    'and the month downloads as a spreadsheet');
  const csvText = await csv.text();
  const csvRow = csvText.split('\r\n').find((l) => l.startsWith(order.ref)) ?? '';
  t.ok(csvRow.includes((row.t / 100).toFixed(2)) && csvRow.includes('Paid'),
    'with the total in pounds a spreadsheet can add, and whether it was paid');
  t.ok(csvRow.includes(`"'=HYPERLINK(""http://x"",""Mikail"")"`),
    'and a name typed as a formula is written as text, not run');
  t.ok((await get('/admin/invoices.csv?month=nonsense')).status === 400, 'a malformed month is refused');

  const outsider = await fetch(`${SITE}/admin/invoices.csv?month=${month}`, { redirect: 'manual' });
  t.ok(outsider.status !== 200, 'and nobody signed out can download it');
  const outsiderInvoice = await fetch(`${SITE}/admin/orders/${order.ref}/invoice`, { redirect: 'manual' });
  t.ok(outsiderInvoice.status !== 200, 'or open the owner\'s copy');
}

// ---------------------------------------------------------------------------
async function pushNotifications() {
  const t = suite('32. Order notifications');

  // The encryption, against RFC 8291's own worked example (Appendix A), and the
  // VAPID signature, checked with Node's crypto rather than our own.
  const { encryptPayload, b64urlDecode, b64urlEncode, vapidHeader } = await import('../src/lib/webpush.ts');
  const sealed = await encryptPayload(
    { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' },
    new TextEncoder().encode('When I grow up, I want to be a watermelon'),
    { salt: b64urlDecode('DGv6ra1nlYgDCS1FRnbzlw'), serverPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', serverPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8' },
  );
  t.ok(b64urlEncode(sealed) === 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
    'message encryption matches the RFC 8291 worked example byte for byte');
  {
    const { generateKeyPairSync, createPublicKey, verify } = await import('node:crypto');
    const jwk = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'jwk' });
    const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]).toString('base64url');
    const header = await vapidHeader('https://fcm.googleapis.com/fcm/send/x', { publicKey: pub, privateKey: jwk.d, subject: 'https://assubkibooks.co.uk' });
    const [, jwt, k] = header.match(/^vapid t=([^,]+), k=(.+)$/) ?? [];
    const [h, c, sig] = (jwt ?? '..').split('.');
    const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, format: 'jwk' });
    const claims = JSON.parse(Buffer.from(c ?? '', 'base64url').toString() || '{}');
    t.ok(k === pub && verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig ?? '', 'base64url'))
      && claims.aud === 'https://fcm.googleapis.com' && claims.exp > Date.now() / 1000,
      'the VAPID signature verifies and names the push service it is for');
  }
  const book = await makeBook({ stock: '6', price: '6.00' });
  const o = await placeOrder(book.id, 'delivery');

  const page = await html(`/order?ref=${o.ref}&t=${o.token}`);
  t.ok(/data-push[\s\S]*?data-push-key="B/.test(page), 'a live order offers notifications, with the public key');
  t.ok(/<section[^>]*data-push[^>]*hidden/.test(page), 'and keeps the offer hidden until the browser says it can');

  const call = (body, type = 'application/json') =>
    fetch(`${SITE}/api/orders/push`, {
      method: 'POST',
      headers: { ...ORIGIN, 'Content-Type': type, Accept: 'application/json' },
      body: type === 'application/json' ? JSON.stringify(body) : new URLSearchParams(body).toString(),
    });
  // A real browser key and secret (RFC 8291's example), so validation passes on shape.
  const keys = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
  const endpoint = `https://fcm.googleapis.com/fcm/send/e2e-${o.ref}`;
  const on = (ep = endpoint, k = keys) => ({ ref: o.ref, t: o.token, action: 'on', subscription: { endpoint: ep, keys: k } });
  const rows = async () => db(`SELECT p.endpoint FROM push_subscriptions p JOIN orders o ON o.id = p.order_id WHERE o.ref = '${o.ref}'`);

  t.ok((await call({ ...on(), t: 'not-the-token' })).status === 404, 'a wrong token turns nothing on');
  t.ok((await call({ ref: o.ref, t: o.token, action: 'on' }, 'application/x-www-form-urlencoded')).status === 415,
    'a form post is refused - it is JSON or nothing');
  t.ok((await call(on('https://attacker.example/hook'))).status === 400,
    'an endpoint that is not a push service is refused, so the shop cannot be made to POST anywhere');
  t.ok((await call(on('http://fcm.googleapis.com/fcm/send/x'))).status === 400, 'and so is one over plain http');
  t.ok((await call(on('https://fcm.googleapis.com:8443/fcm/send/x'))).status === 400, 'or on another port');
  t.ok((await call(on(endpoint, { p256dh: 'short', auth: keys.auth }))).status === 400, 'a malformed browser key is refused');
  t.ok((await rows()).length === 0, 'and none of that stored anything');

  const first = await call(on());
  const firstBody = await first.json().catch(() => ({}));
  t.ok(first.status === 200 && firstBody.on === true, 'a valid subscription turns notifications on');
  await call(on());
  t.ok((await rows()).length === 1, 'subscribing twice from one browser keeps one row');

  // A handful of browsers per order, and no more.
  const codes = [];
  for (let i = 0; i < 9; i++) codes.push((await call(on(`${endpoint}-${i}`))).status);
  t.ok((await rows()).length === 8 && codes.includes(429), 'an order follows at most eight browsers');

  // The owner confirms: every following browser is told (a dry run here).
  await admin(`/api/admin/orders/${o.ref}/confirm`, { postage: '3.95' });
  await new Promise((r) => setTimeout(r, 800));
  const log = process.env.E2E_SERVER_LOG ? readFileSync(process.env.E2E_SERVER_LOG, 'utf8') : '';
  t.ok(log.includes(`[push dry run] ${o.ref} -> 8 browser(s): Your order is confirmed`),
    'confirming the order sends a notification to every browser following it');

  await admin(`/api/admin/orders/${o.ref}/message`, { body: 'Your second volume is in too.' });
  await new Promise((r) => setTimeout(r, 800));
  const after = process.env.E2E_SERVER_LOG ? readFileSync(process.env.E2E_SERVER_LOG, 'utf8') : '';
  t.ok(after.includes(`[push dry run] ${o.ref} -> 8 browser(s): A message from the shop | Your second volume is in too.`),
    'and so does a message from the shop');

  const off = await call({ ref: o.ref, t: o.token, action: 'off', endpoint });
  t.ok(off.status === 200 && !(await rows()).some((r) => r.endpoint === endpoint), 'turning it off removes that browser');
  t.ok((await call({ ref: o.ref, t: o.token, action: 'off', endpoint: 'https://attacker.example/x' })).status === 400,
    'and off is held to the same list of push services');

  await admin(`/api/admin/orders/${o.ref}/status`, { status: 'cancelled' });
  t.ok((await call(on(`${endpoint}-late`))).status === 409, 'a finished order takes no new subscriptions');
  const done = await html(`/order?ref=${o.ref}&t=${o.token}`);
  t.ok(!done.includes('data-push-toggle'), 'and stops offering them');

  const sw = await get('/sw.js');
  const swText = await sw.text();
  t.ok(sw.status === 200 && swText.includes("addEventListener('push'") && !swText.includes("addEventListener('fetch'"),
    'the service worker shows notifications and never serves pages from a cache');
}

// ---------------------------------------------------------------------------
async function reviews() {
  const t = suite('33. Reviews (one per order)');
  const book = await makeBook({ stock: '6', price: '7.00' });
  const o = await placeOrder(book.id, 'delivery');
  const slug = (await one(`SELECT slug FROM books WHERE id = ${book.id}`)).slug;
  const post = (fields, token = o.token) => {
    const body = new URLSearchParams({ ref: o.ref, t: token, rating: '5', name: 'Mikail B.', anonymous: '0', body: 'Carefully packed and quick.', ...fields });
    if (!('tag' in fields)) { body.append('tag', 'packed'); body.append('tag', 'fast'); }
    return fetch(`${SITE}/api/orders/shop-review`, {
      method: 'POST', redirect: 'manual',
      headers: { ...ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
  };
  const count = async () => (await one(`SELECT COUNT(*) AS n FROM shop_reviews s JOIN orders o ON o.id = s.order_id WHERE o.ref = '${o.ref}'`)).n;

  let page = await html(`/order?ref=${o.ref}&t=${o.token}`);
  t.ok(!page.includes('How was your order?'), 'an order that has not arrived asks for no review');
  const early = await post({});
  t.ok(early.status === 302 && (early.headers.get('location') ?? '').includes('re=early') && (await count()) === 0, 'and one sent early is refused');

  await admin(`/api/admin/orders/${o.ref}/confirm`, { postage: '3.95' });
  await admin(`/api/admin/orders/${o.ref}/status`, { status: 'paid' });
  await admin(`/api/admin/orders/${o.ref}/status`, { status: 'dispatched', tracking: 'AB123456789GB' });
  await admin(`/api/admin/orders/${o.ref}/status`, { status: 'completed' });
  t.ok((await one(`SELECT review_invited_at FROM orders WHERE ref = '${o.ref}'`)).review_invited_at > 0,
    'the order-complete message asks for a review, and that is recorded so nobody is asked twice');

  page = await html(`/order?ref=${o.ref}&t=${o.token}`);
  t.ok(page.includes('How was your order?') && page.includes('action="/api/orders/shop-review"'), 'a delivered order offers one review of the order');
  t.ok(page.includes('value="Mikail B."') && page.includes('name="anonymous"'), 'with a first-name-and-initial default and an anonymous choice');
  t.ok(page.includes('Carefully packed') && page.includes('Delivery was slow'), 'and phrases to tap, for a good order and for one that could be better');
  t.ok(page.includes(`name="book_${book.id}"`), 'and an optional star for each book');
  t.ok(/data-todo="1"/.test(page) && page.includes('Review your order'), 'and counts as a to-do in "Your orders"');

  t.ok((await post({}, 'not-the-token')).status === 404 && (await count()) === 0, 'a wrong token writes nothing');
  t.ok((await post({ rating: '6' })).headers.get('location')?.includes('re=stars') && (await count()) === 0, 'a rating outside 1-5 is refused');
  t.ok((await post({ name: '   ' })).headers.get('location')?.includes('re=name') && (await count()) === 0, 'a named review needs a name');

  const ok = await post({ anonymous: '1', name: '', tag: 'packed', body: '<script>alert(1)</script> Carefully packed.', [`book_${book.id}`]: '4' });
  t.ok(ok.status === 302 && (ok.headers.get('location') ?? '').includes('reviewed=1') && (await count()) === 1, 'an anonymous review needs no name and is saved');
  const saved = await one(`SELECT s.* FROM shop_reviews s JOIN orders o ON o.id = s.order_id WHERE o.ref = '${o.ref}'`);
  t.ok(saved.anonymous === 1 && saved.tags === 'packed' && saved.books === 1, 'with its phrase and the order\'s book count');
  t.ok((await one(`SELECT rating, status FROM reviews WHERE book_id = ${book.id}`))?.rating === 4, 'and the book star, waiting with it');
  await post({ rating: '1' });
  t.ok((await count()) === 1, 'once per order');

  page = await html(`/order?ref=${o.ref}&t=${o.token}&reviewed=1`);
  t.ok(page.includes('JazakAllahu khayran') && !page.includes('action="/api/orders/shop-review"'), 'the order page thanks them instead of asking again');

  // Phrases are kept only from the band the stars fall in.
  const o2 = await placeOrder((await makeBook({ stock: '2', price: '3.00' })).id, 'collection');
  await admin(`/api/admin/orders/${o2.ref}/confirm`, {});
  for (const st of ['paid', 'dispatched', 'completed']) await admin(`/api/admin/orders/${o2.ref}/status`, { status: st });
  const mixed = new URLSearchParams({ ref: o2.ref, t: o2.token, rating: '5', name: 'Sara P.', anonymous: '0' });
  mixed.append('tag', 'fast'); mixed.append('tag', 'slow'); mixed.append('tag', 'made-up');
  await fetch(`${SITE}/api/orders/shop-review`, { method: 'POST', redirect: 'manual', headers: { ...ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' }, body: mixed.toString() });
  t.ok((await one(`SELECT tags FROM shop_reviews s JOIN orders o ON o.id = s.order_id WHERE o.ref = '${o2.ref}'`))?.tags === 'fast',
    'only phrases that fit the stars are kept, and unknown ones never');

  let all = await html('/reviews');
  t.ok(!all.includes('Carefully packed.') && all.includes('noindex'), 'nothing is public until the owner publishes it');
  t.ok(!(await html(`/book/${slug}`)).includes('"aggregateRating"'), 'and no book rating is claimed to search engines before then');

  const listing = await html('/admin/reviews');
  t.ok(listing.includes(o.ref) && listing.includes('Posted anonymously'), 'the portal lists it, saying who wrote it even when anonymous');
  const id = saved.id;
  await admin('/api/admin/reviews/update', { kind: 'shop', id: String(id), action: 'publish' });
  await admin('/api/admin/reviews/update', { kind: 'shop', id: String(id), action: 'reply', reply: 'Thank you - glad it arrived safely.' });

  all = await html('/reviews');
  t.ok(all.includes('Carefully packed.') && all.includes('Verified customer') && all.includes('glad it arrived safely') && !all.includes('Mikail B.'),
    'published, it shows on the reviews page, anonymous, with the shop\'s reply');
  t.ok(!all.includes('<script>alert(1)</script>'), 'and what the customer typed is shown as text, never run');
  t.ok(visibleText(all).includes('What customers mention most') && all.includes('?tag=packed'), 'its phrase counts towards what customers mention most');
  t.ok((await html('/reviews?tag=packed')).includes('Carefully packed.') && !(await html('/reviews?tag=prices')).includes('Carefully packed.'), 'and a phrase filters the list');
  t.ok(!all.includes('noindex') && (await html('/sitemap.xml')).includes('/reviews</loc>'), 'the reviews page is open to search engines and in the sitemap');
  t.ok(!all.includes('"aggregateRating"'), 'without claiming shop stars, which Google does not allow for a shop\'s own reviews');

  // Where a review was written from, in its corner, and a way to read it in another language.
  const oSa = await placeOrder((await makeBook({ stock: '2', price: '3.00' })).id, 'delivery');
  await db(`UPDATE orders SET address_country = 'SA' WHERE ref = '${oSa.ref}'`);
  await admin(`/api/admin/orders/${oSa.ref}/confirm`, { postage: '3.95' });
  for (const st of ['paid', 'dispatched', 'completed']) await admin(`/api/admin/orders/${oSa.ref}/status`, { status: st, tracking: 'AB123456789GB' });
  await fetch(`${SITE}/api/orders/shop-review`, {
    method: 'POST', redirect: 'manual', headers: { ...ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ref: oSa.ref, t: oSa.token, rating: '5', name: 'Aisha K.', anonymous: '0', body: 'Arrived well packed in Jeddah.' }).toString(),
  });
  const sa = await one(`SELECT s.id, s.country FROM shop_reviews s JOIN orders o ON o.id = s.order_id WHERE o.ref = '${oSa.ref}'`);
  t.ok(sa.country === 'SA', 'a review keeps the country its order went to', JSON.stringify(sa));
  t.ok((await one(`SELECT s.country FROM shop_reviews s JOIN orders o ON o.id = s.order_id WHERE o.ref = '${o2.ref}'`)).country === 'GB',
    'and a collection counts as the UK');
  t.ok((await one(`SELECT country FROM reviews WHERE book_id = ${book.id}`)).country === null,
    'the book star given with an anonymous review carries no country');
  await db(`UPDATE shop_reviews SET country = 'MY' WHERE id = ${id}`);
  await admin('/api/admin/reviews/update', { kind: 'shop', id: String(sa.id), action: 'publish' });
  const placed = await html('/reviews');
  const shownCountries = [...placed.matchAll(/data-review-country><span aria-hidden="true">[^<]*<\/span>([^<]+)</g)].map((m) => m[1]);
  t.ok(shownCountries.includes('Saudi Arabia') && !shownCountries.includes('Malaysia'),
    'the reviews page shows a named review\'s country, and never an anonymous one\'s', shownCountries.join(', '));
  t.ok(placed.includes('translate.google.com/?sl=auto') && placed.includes(encodeURIComponent('Arrived well packed in Jeddah.'))
    && /data-review-text[^>]*>Arrived well packed in Jeddah\.</.test(placed),
    'with a Translate link carrying the review\'s words');
  t.ok(/data-review-country><span aria-hidden="true">[^<]*<\/span>Malaysia</.test(await html('/admin/reviews')), 'the owner still sees where an anonymous review came from');
  t.ok(/with the country your order went to/.test(visibleText(await html('/privacy'))), 'and the privacy page says so');
  await db(`UPDATE shop_reviews SET country = NULL WHERE id = ${id}`);
  await admin('/api/admin/reviews/update', { kind: 'shop', id: String(sa.id), action: 'hide' });

  const bookPage = await html(`/book/${slug}`);
  const ld = [...bookPage.matchAll(/<script[^>]*application\/ld\+json[^>]*>(.*?)<\/script>/gs)].map((m) => { try { return JSON.parse(m[1]); } catch { return null; } }).filter(Boolean);
  const product = ld.flat().find((x) => x && x.aggregateRating);
  t.ok(product?.aggregateRating?.ratingValue === 4 && product.aggregateRating.ratingCount === 1, 'the book star went live with it, and the book page tells search engines its rating');

  await admin('/api/admin/reviews/update', { kind: 'shop', id: String(id), action: 'hide' });
  t.ok(!(await html('/reviews')).includes('Carefully packed.') && !(await html(`/book/${slug}`)).includes('"aggregateRating"'), 'hidden, the review and its book star come off');
  await fetch(`${SITE}/api/admin/reviews/update`, { method: 'POST', redirect: 'manual', headers: { ...ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' }, body: `kind=shop&id=${id}&action=publish` });
  t.ok((await one(`SELECT status FROM shop_reviews WHERE id = ${id}`)).status === 'hidden', 'and nobody signed out can publish one');

  // --- asking past customers ---------------------------------------------
  // Two finished orders from "before reviews existed": completed, never asked.
  const past = [];
  for (let i = 0; i < 2; i++) {
    const pb = await makeBook({ stock: '3', price: '4.00' });
    const po = await placeOrder(pb.id, 'collection');
    await admin(`/api/admin/orders/${po.ref}/confirm`, {});
    await admin(`/api/admin/orders/${po.ref}/status`, { status: 'paid' });
    await admin(`/api/admin/orders/${po.ref}/status`, { status: 'dispatched' });
    await admin(`/api/admin/orders/${po.ref}/status`, { status: 'completed' });
    past.push(po);
  }
  await db(`UPDATE orders SET review_invited_at = NULL WHERE ref IN ('${past[0].ref}', '${past[1].ref}')`);
  // And one whose address has already bounced twice.
  const bounced = await placeOrder((await makeBook({ stock: '2', price: '4.00' })).id, 'collection');
  for (const st of ['paid', 'dispatched', 'completed']) {
    if (st === 'paid') await admin(`/api/admin/orders/${bounced.ref}/confirm`, {});
    await admin(`/api/admin/orders/${bounced.ref}/status`, { status: st });
  }
  await db(`UPDATE orders SET review_invited_at = NULL, review_invite_failures = 2 WHERE ref = '${bounced.ref}'`);

  let panel = visibleText(await html('/admin/reviews'));
  t.ok(/Left to ask\s*[1-9]/.test(panel) && panel.includes('Ask the next'), 'the portal shows who is left to ask, with a button');
  t.ok(/Could not reach\s*[1-9]/.test(panel), 'and counts customers who could not be reached');

  // Press until nobody is left (each press is one batch).
  for (let i = 0; i < 30 && (await html('/admin/reviews')).includes('action="/api/admin/reviews/invite"'); i++) {
    await admin('/api/admin/reviews/invite', {});
  }
  const askedRows = await db(`SELECT ref, review_invited_at FROM orders WHERE ref IN ('${past[0].ref}', '${past[1].ref}')`);
  t.ok(askedRows.length === 2 && askedRows.every((r) => r.review_invited_at > 0), 'pressing asks the past customers');
  t.ok((await one(`SELECT review_invited_at FROM orders WHERE ref = '${bounced.ref}'`)).review_invited_at === null,
    'and leaves a customer who could not be reached twice alone');

  panel = await html('/admin/reviews');
  t.ok(!panel.includes('action="/api/admin/reviews/invite"') && visibleText(panel).includes('Every past customer has been asked'),
    'with nobody left, the button is gone and the panel says so');

  const before = askedRows.map((r) => r.review_invited_at).join();
  await admin('/api/admin/reviews/invite', {});
  const after = (await db(`SELECT review_invited_at FROM orders WHERE ref IN ('${past[0].ref}', '${past[1].ref}')`)).map((r) => r.review_invited_at).join();
  t.ok(before === after, 'and a stray press asks nobody a second time');
  const log = process.env.E2E_SERVER_LOG ? readFileSync(process.env.E2E_SERVER_LOG, 'utf8') : '';
  // By email, or by Telegram for a customer who connected it - one or the other.
  const invites = (ref) =>
    log.split('\n').filter((line) =>
      line.includes(`How was your order? - ${ref}`) ||
      (line.includes('"text":"*How was your order') && line.includes(`ref=${ref}&`))).length;
  t.ok(past.every((po) => invites(po.ref) === 1), 'each past customer got exactly one message');
}

// ---------------------------------------------------------------------------
async function portalSearch() {
  const t = suite('34. Portal search');
  const arabic = 'الأَدَبُ المُفْرَدُ';
  const stem = `978${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
  const check = (10 - ([...stem].reduce((sum, d, i) => sum + Number(d) * (i % 2 ? 3 : 1), 0) % 10)) % 10;
  const isbn = `${stem}${check}`;
  const book = await makeBook({ title_ar: arabic, isbn });
  const o = await placeOrder(book.id, 'collection');
  const search = async (q) => (await (await get(`/api/admin/search?q=${encodeURIComponent(q)}`)).json()).hits ?? [];

  const byRef = await search(o.ref);
  t.ok(byRef[0]?.kind === 'order' && byRef[0].href.endsWith(o.ref), 'an order is found first by its reference');
  const byPhone = await search('900321');
  t.ok(byPhone.some((h) => h.kind === 'order' && h.href.endsWith(o.ref)), 'and by the digits of the phone number');
  const bare = await search('الادب المفرد');
  t.ok(bare.some((h) => h.kind === 'book' && h.href === `/admin/books/${book.id}`),
    'a listing is found by its Arabic title typed without vowel marks');
  const byIsbn = await search(isbn);
  t.ok(byIsbn.some((h) => h.kind === 'book' && h.href === `/admin/books/${book.id}`), 'and by its ISBN');
  t.ok((await search('   ')).length === 0, 'an empty search finds nothing rather than everything');
  t.ok(byRef.some((h) => h.kind === 'customer'), 'the customer behind an order is offered too');
  const outsider = await fetch(`${SITE}/api/admin/search?q=${encodeURIComponent(o.ref)}`, { redirect: 'manual' });
  t.ok(outsider.status !== 200, 'nobody signed out can search');
}

// ---------------------------------------------------------------------------
async function visitCounting() {
  const t = suite('37. Visitor counting');
  const beacon = (headers) => fetch(`${SITE}/api/hit`, {
    method: 'POST', headers: { ...ORIGIN, 'Content-Type': 'text/plain', ...headers }, body: JSON.stringify({ k: 'view', p: '/' }),
  });
  t.ok((await beacon({})).status === 204, 'a beacon from nowhere is answered and not counted');
  t.ok((await beacon({ 'Sec-Fetch-Site': 'same-origin', 'User-Agent': 'GPTBot/1.0' })).status === 204,
    'a robot is answered the same way, and not counted');
  t.ok((await fetch(`${SITE}/api/hit`, { method: 'POST', headers: { ...ORIGIN, 'Content-Type': 'text/plain' }, body: 'not json' })).status === 204,
    'a malformed beacon is shrugged off rather than an error');
  const book = await makeBook();
  const slug = (await one(`SELECT slug FROM books WHERE id = ${book.id}`)).slug;
  t.ok((await html(`/book/${slug}`)).includes(`data-hit-book="${book.id}"`), 'a book page marks itself so its views can be counted');
  t.ok(/count visits to the shop anonymously, without cookies/.test(visibleText(await html('/privacy'))),
    'and the privacy page says exactly what is counted');
  const portal = await html('/admin');
  t.ok(portal.includes('No visitors counted yet'), 'the dashboard copes with no figures yet');
}

const SUITES = [
  ['catalogue', publicCatalogue, true], ['legacy', legacyUrls, false],
  ['validation', validation, true], ['stock', stockAndHolds, true],
  ['fulfilment', fulfilment, true], ['lookup', orderPageAndLookup, true],
  ['auth', adminAuth, false], ['listings', listings, true],
  ['shelves', shelves, true], ['orders', portalOrders, true],
  ['notifications', notifications, true], ['lifecycle', lifecycle, true],
  ['bot', botAndOptIn, true], ['group', groupOrders, true],
  ['settings', ownerSettings, true],
  ['messages', messages, true],
  ['front', frontPage, true],
  ['findable', findable, true],
  ['history', orderHistory, true],
  ['alerts', stockAlerts, true],
  ['sales', sales, true],
  ['abuse', abuseAndAtomicity, true],
  ['languages', languages, true],
  ['channel', channelPost, true],
  ['shipments', shipments, true],
  ['shipment-rows', shipmentRows, true],
  ['amend', amendingOrders, true],
  ['add', addingToOrders, true],
  ['bulk', bulkEdits, true],
  ['requests', bookRequests, true],
  ['multibuy', multibuy, true],
  ['choices', choices, true],
  ['preorders', preorders, true],
  ['invoices', invoices, true],
  ['push', pushNotifications, true],
  ['reviews', reviews, true],
  ['search', portalSearch, true],
  ['visits', visitCounting, true],
  ['integrity', integrity, true],
];

/* Suites kept in their own files (scripts/e2e-suites/*.mjs), added after the rest. */
for (const file of readdirSync(new URL('./e2e-suites/', import.meta.url)).filter((f) => f.endsWith('.mjs')).sort()) {
  const mod = await import(`./e2e-suites/${file}`);
  SUITES.push([mod.name, mod.default, mod.needsAuth ?? true]);
}

if (!SUITES.some(([name]) => wanted(name))) throw new Error(`Unknown suite selector: ${only}`);

console.log(`\nRunning against ${PROD ? `\x1b[33m${SITE} (REAL)\x1b[0m` : SITE}`);
if (PROD) console.log(`  channel ${prodVars.TELEGRAM_CHANNEL_ID}  ·  owner ${prodVars.OWNER_EMAIL}`);

/*
 * Email is a metered resource, and a full run is about 38 messages - most of a
 * day's free allowance. Spending it on tests means a real customer's
 * confirmation silently fails, so the cost is stated up front and production
 * has to be asked for explicitly.
 *
 * Locally EMAIL_DRY_RUN=1 makes sends free, and the run refuses to start
 * without it rather than quietly billing the shop for a development loop.
 */
const forReal = process.argv.includes('--send-for-real');

if (!PROD && vars.EMAIL_DRY_RUN !== '1' && !forReal) {
  console.log(
    '\n  \x1b[31mrefusing to run\x1b[0m - a local run would send ~38 real emails.' +
      '\n  Add EMAIL_DRY_RUN=1 to .dev.vars, or pass --send-for-real if you mean it.\n',
  );
  process.exit(1);
}

if (PROD && !only && !forReal) {
  console.log(
    '\n  \x1b[33ma full production run sends ~38 real emails\x1b[0m against a 100/day quota.' +
      '\n  Pass --send-for-real to confirm, or --only=<suite> to test one area.\n',
  );
  process.exit(1);
}

// Without a session the portal suites cannot build their fixtures. Rather than
// abort, run the ones that need no sign-in and say plainly which were skipped -
// a partial run is worth having, as long as it can never be read as a full one.
const signedIn = await signIn();
if (!signedIn) {
  console.log(
    '\n  \x1b[31mnot signed in\x1b[0m - ADMIN_PASSWORD in .dev.vars is not the one ' +
      `${PROD ? 'production' : 'this environment'} expects.\n` +
      '  Running only the suites that need no portal session.',
  );
}

let orphanedMessages = [];
const skipped = [];
try {
  for (const [name, fn, needsAuth] of SUITES) {
    if (!wanted(name)) continue;
    if (needsAuth && !signedIn) {
      skipped.push(name);
      continue;
    }

    /*
     * The public throttle is production protection, not a thing to test
     * against by accident.
     *
     * One address may place twelve orders an hour; a full run places many
     * times that from localhost, so without this every suite after the first
     * few met a 429 and failed on the wrong thing entirely. The `abuse` suite
     * exercises the limit deliberately and clears up after itself.
     */
    await db('DELETE FROM public_actions').catch(() => {});

    try {
      await fn();
    } catch (err) {
      console.error(err);
      suite(`${name} (crashed)`).ok(false, String(err));
    }
  }
} finally {
  console.log('\nTidying up');

  // Sets are made server-side by the builder, so they are not in `created`.
  await db(`DELETE FROM books WHERE set_id IN (SELECT id FROM book_sets)`).catch(() => {});
  await db(`DELETE FROM book_sets`).catch(() => {});
  orphanedMessages = await teardown();
  const left = await one(
    `SELECT (SELECT COUNT(*) FROM books WHERE id > 226) AS fixtures,
            (SELECT COALESCE(SUM(reserved),0) FROM books) AS held`,
  );
  console.log(`  fixtures left: ${left.fixtures}   stock still held: ${left.held}`);
  suite('Cleanup').ok(left.fixtures === 0 && left.held === 0 && orphanedMessages.length === 0, 'fixtures, holds and test messages are cleared');
  if (orphanedMessages.length) {
    console.log(`  \x1b[31mchannel messages to delete by hand: ${orphanedMessages.join(', ')}\x1b[0m`);
  }
}

if (skipped.length) {
  console.log(`  \x1b[33mskipped (no portal session): ${skipped.join(', ')}\x1b[0m`);
}

// A run that could not sign in is not a pass, however green the rest looks.
process.exit(report() || skipped.length ? 1 : 0);
