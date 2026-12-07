/*
 * Arabic search, checked against the spellings people actually type.
 *
 * Every query here is one that failed on the live shop in November 2026, or a
 * close relative of one: the hamza someone types and the catalogue left out,
 * the article left off, vowel marks pasted from a supplier's list, tatweel.
 * The titles are typed out here, not copied from the database.
 *
 * Three layers, because the search has three:
 *
 * 1. The fold itself (src/lib/arabic.ts) and the close-spelling fallback
 *    (src/lib/fuzzy.ts), in TypeScript.
 * 2. Migration 0059 applied to an in-memory SQLite, then each query built by
 *    `ftsQuery` exactly as the shop builds it and run against the real
 *    index definition - tokenizer, generated columns, triggers and all.
 * 3. The SQL fold against the TypeScript fold, character for character, so
 *    the migration and the table it was generated from cannot drift apart.
 *
 *   node --experimental-strip-types --no-warnings scripts/test-arabic-search.mjs
 *
 * Needs the `sqlite3` CLI, as the other local tests do.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
  cleanArabicField,
  dropArabicArticlesSql,
  foldArabic,
  foldArabicSql,
  ARABIC_FOLDS,
} from '../src/lib/arabic.ts';
import { closest, foldWords } from '../src/lib/fuzzy.ts';
import { ftsQuery } from '../src/lib/search-query.ts';

let passed = 0;
function test(name, run) {
  run();
  passed++;
  console.log(`  ok  ${name}`);
}

// --- 1. the fold ------------------------------------------------------------

test('the alef family folds to a bare alef', () => {
  assert.equal(foldArabic('أصول'), 'اصول');
  assert.equal(foldArabic('إرشاد'), 'ارشاد');
  assert.equal(foldArabic('آداب'), 'اداب');
  assert.equal(foldArabic('ٱلله'), 'الله');
});

test('ta marbuta, alef maqsura and the Urdu letters fold', () => {
  assert.equal(foldArabic('العقيدة الطحاوية'), 'العقيده الطحاويه');
  assert.equal(foldArabic('الفتاوى'), 'الفتاوي');
  assert.equal(foldArabic('آپ کے مسائل'), 'اپ كي مسايل');
  assert.equal(foldArabic('مسؤول'), 'مسوول');
});

test('vowel marks and tatweel are removed', () => {
  assert.equal(foldArabic('كِتَابُ التَّوْحِيدِ'), 'كتاب التوحيد');
  assert.equal(foldArabic('كـشـف الـظـنـون'), 'كشف الظنون');
});

test('a hamza typed as a separate combining mark folds the same', () => {
  // "أ" decomposed: alef followed by U+0654. NFKD produces this.
  assert.equal(foldArabic('أصول'), 'اصول');
});

test('Latin text and Arabic-Indic digits pass through untouched', () => {
  assert.equal(foldArabic('Usul al-Shāshī'), 'Usul al-Shāshī');
  assert.equal(foldArabic('٣ رسالات'), '٣ رسالات');
});

test('saved Arabic loses tatweel and a stray leading mark, keeps its pointing', () => {
  assert.equal(cleanArabicField('  كـشـف الـظـنـون '), 'كشف الظنون');
  assert.equal(cleanArabicField('ٍقطف الازهار'), 'قطف الازهار');
  assert.equal(cleanArabicField('كِتَابُ   التَّوْحِيدِ'), 'كِتَابُ التَّوْحِيدِ');
  assert.equal(cleanArabicField('٣ رسائل'), '٣ رسائل');
});

test('close spellings: a hamza no longer splits the word in two', () => {
  // The regression: NFKD turned "أصول" into "ا" + "صول" before the fold ran.
  assert.deepEqual(foldWords('أصول الشاشي'), foldWords('اصول الشاشي'));
  assert.deepEqual(foldWords('الأدب المفرد'), foldWords('الادب المفرد'));
  const index = [
    { id: 1, words: foldWords('Usul al Shashi اصول الشاشي') },
    { id: 2, words: foldWords('Al Adab al Mufrad الادب المفرد') },
  ];
  assert.deepEqual(closest('أصول الشاشي', index), [1]);
  assert.deepEqual(closest('الأدب المفرد', index), [2]);
});

test('close spellings: a leading "book", and Urdu\'s open ta marbuta', () => {
  const index = [
    { id: 1, words: foldWords('Tazkiratul Rashid تذكرة الرشيد') },
    { id: 2, words: foldWords('Hidayatul Quran هداية القرآن') },
    { id: 3, words: foldWords('Kitabul Nawazil كتاب النوازل') },
  ];
  assert.deepEqual(closest('كتاب تذكرة الرشيد', index), [1]);
  assert.deepEqual(closest('ھدایت القرآن', index), [2]);
  assert.deepEqual(closest('کتاب النوازل', index), [3]);
});

test('close spellings: live misses from Sep-Dec 2026 that were on the shelf', () => {
  // Titles as the catalogue holds them, including its own slip (التنقيه).
  const index = [
    { id: 1, words: foldWords('Lamaat al Tanqih Sharh Mishkaat al Masabih لمعات التنقيه شرح مشكاة المصابيح') },
    { id: 2, words: foldWords('Ruh al Maaniy fi Tafsir al Quran روح المعانی فی تفسیر القرآن العظیم') },
    { id: 3, words: foldWords('Tabyin al Haqaaiq Sharh Kanz al Daqaaiq تبيين الحقائق شرح كنز الدقائق') },
    { id: 4, words: foldWords('Al Samh al Mahmud Sharh Sunan Abu Dawud السمح المحمود شرح سنن أبي داود') },
    { id: 5, words: foldWords('Mazahir Haqq Sharh Mishkaat al Masabih مظاهر حق شرح مشكاة المصابيح') },
    { id: 6, words: foldWords('Nur al Iydah wa Najaat al Arwaah نور الإيضاح ونجاة الارواح') },
    { id: 7, words: foldWords('Sharh al Wiqayah شرح الوقاية') },
    { id: 8, words: foldWords('Tafsir Uthmani English تفسير عثماني') },
  ];
  // One slip in a five-letter Arabic word: a typo, a swap, a wrong letter -
  // as long as another word matches properly. Both words slipping against the
  // catalogue's own slip is too far; once the title reads التنقيح it is found.
  assert.deepEqual(closest('لمهات التنقيح', index), []);
  assert.deepEqual(closest('لمعات التنقيح', index), [1]);
  const corrected = [{ id: 1, words: foldWords('Lamaat al Tanqih لمعات التنقيح شرح مشكاة المصابيح') }];
  assert.deepEqual(closest('لمهات التنقيح', corrected), [1]);
  // A single Arabic word one swap away is another book: al-Kafiyah is not al-Kifayah.
  assert.deepEqual(closest('الكافية', [{ id: 9, words: foldWords('Fath al Qadir فتح القدير الكفاية') }]), []);
  assert.deepEqual(closest('روح الماعني', index), [2]);
  assert.deepEqual(closest('التبيان الحقائق', index), [3]);
  // A volume number glued on, "with" and "volume" around the title.
  assert.deepEqual(closest('جلد 8السمح المحمود علی سنن ابی داؤد', index), [4]);
  assert.equal(closest('مشكاة المصابيح مع مظاهر الحق باللغة الإنجليزية', index)[0], 5);
  // Transliterations: a short glued article, the spellings of "sharh", izafat.
  assert.deepEqual(closest('nurul idah', index), [6]);
  assert.deepEqual(closest('sharah wiqayah', index), [7]);
  assert.deepEqual(closest('shara wiqayah', index), [7]);
  assert.deepEqual(closest('tafseer e usmani', index), [8]);
});

test('close spellings: a four-letter Arabic word is still matched exactly', () => {
  // One letter off in four is usually a different word, not a typo.
  const index = [{ id: 1, words: foldWords('Usul al Shashi اصول الشاشي') }];
  assert.deepEqual(closest('اصيل', index), []);
  assert.deepEqual(closest('وصول', index), []);
});

test('close spellings: a different word is not a typo', () => {
  // تيسير and تفسير are one letter apart and two different books.
  const tafsir = [{ id: 1, words: foldWords('Ruh al Maani روح المعاني في تفسير القرآن') }];
  assert.deepEqual(closest('تيسير القرآن', tafsir), []);
  // Five-letter words ending "ul"/"us" are whole words, not glued articles.
  const shelf = [
    { id: 1, words: foldWords('Sirat Rasul Allah') },
    { id: 2, words: foldWords('Fusus al Hikam') },
  ];
  assert.deepEqual(closest('rasool allah', shelf), [1]);
  assert.notDeepEqual(foldWords('Fusus'), foldWords('Fusul'));
  assert.deepEqual(foldWords('nurul'), foldWords('nur'));
});

test('the query is folded, loses its articles, and drops a lone joining letter', () => {
  assert.equal(ftsQuery('أصول الشاشي'), '"اصول" AND "شاشي"*');
  assert.equal(ftsQuery('كِتَابُ التَّوْحِيدِ'), '"كتاب" AND "توحيد"*');
  assert.equal(ftsQuery('البداية و النهاية'), '"بدايه" AND "نهايه"*');
  assert.equal(ftsQuery('البداية والنهاية'), '"بدايه" AND "نهايه"*');
  assert.equal(ftsQuery('nur al-idah'), '"nur" AND "al" AND "idah"*');
  assert.equal(ftsQuery('و'), null);
});

// --- 2. the index, as migration 0059 builds it --------------------------------

const BOOKS = [
  // [title, title_ar, title_ur, author_ar]
  ['Usul al Shashi', 'اصول الشاشي', null, null],
  ['Adab al Mufrad', 'الادب المفرد', null, 'محمد بن إسماعيل البخاري'],
  ['Kashf al Zunun', 'كـشـف الـظـنـون عن أسـامـي الـكـتـب', null, null],
  ['Kitab al Tawhid', 'كِتَابُ التَّوْحِيدِ', null, null],
  ['Al Hidayah', 'الهداية', null, null],
  ['Al Bidayah wal Nihayah', 'البداية والنهاية', null, null],
  ['Aqidah Tahawiyyah', 'العقيدة الطحاوية', null, 'الإمام الطحاوي'],
  ['Fiqh al Muyassar', 'الفقه الميسر  (تهذيب كفاية الاخيار)', null, null],
  ['Harvesting Flowers', 'ٍقطف الازهار', null, null],
  ['Aap ke Masail', null, 'آپ کے مسائل اور ان کا حل', null],
  ['Nur al Idah', null, null, null],
];

/* Every query that failed live, its relatives, and the title it must find. */
const QUERIES = [
  ['أصول الشاشي', 'Usul al Shashi'],
  ['اصول الشاشي', 'Usul al Shashi'],
  ['الأدب المفرد', 'Adab al Mufrad'],
  ['ادب مفرد', 'Adab al Mufrad'],
  ['البخاري', 'Adab al Mufrad'],
  ['هداية', 'Al Hidayah'],
  ['الهدايه', 'Al Hidayah'],
  ['كشف الظنون', 'Kashf al Zunun'],
  ['أسامي الكتب', 'Kashf al Zunun'],
  ['كتاب التوحيد', 'Kitab al Tawhid'],
  ['كتاب توحيد', 'Kitab al Tawhid'],
  ['البداية و النهاية', 'Al Bidayah wal Nihayah'],
  ['نهاية', 'Al Bidayah wal Nihayah'],
  ['عقيدة طحاوية', 'Aqidah Tahawiyyah'],
  ['العقيده الطحاويه', 'Aqidah Tahawiyyah'],
  ['الطحاوي', 'Aqidah Tahawiyyah'],
  ['تهذيب كفاية', 'Fiqh al Muyassar'],
  ['الأخيار', 'Fiqh al Muyassar'],
  ['قطف الأزهار', 'Harvesting Flowers'],
  ['آپ کے مسائل', 'Aap ke Masail'],
  ['مسائل', 'Aap ke Masail'],
  ['nur al idah', 'Nur al Idah'],
];

const sqlString = (v) => (v === null ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);

/* Only the columns 0059 reads or writes, plus the version row it moves on. */
const setup = `
CREATE TABLE catalogue_version (id INTEGER PRIMARY KEY CHECK (id = 1), n INTEGER NOT NULL);
INSERT INTO catalogue_version (id, n) VALUES (1, 1);
CREATE TABLE books (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, title_ar TEXT, title_ur TEXT,
  author TEXT, publisher TEXT, description_html TEXT
);
${BOOKS.map(([title, ar, ur]) => `INSERT INTO books (title, title_ar, title_ur) VALUES (${sqlString(title)}, ${sqlString(ar)}, ${sqlString(ur)});`).join('\n')}
`;

const migration = readFileSync(new URL('../migrations/0059_arabic_search.sql', import.meta.url), 'utf8');

/* The Arabic authors go in after the migration, through UPDATE, so the
   update trigger is what puts them in the index - as the portal does it. */
const authors = BOOKS.map(([title, , , au], i) =>
  au ? `UPDATE books SET author_ar = ${sqlString(au)} WHERE id = ${i + 1};` : '',
).join('\n');

function sqlite(sql) {
  const out = execFileSync('sqlite3', [':memory:'], {
    input: `${setup}\n${migration}\n${authors}\n.mode json\n${sql}`,
    encoding: 'utf8',
  });
  return out.trim() ? JSON.parse(out.trim().split('\n').filter(Boolean).join('').replace(/\]\[/g, ',')) : [];
}

test('every live failure, and its relatives, finds its book', () => {
  const sql = QUERIES.map(
    ([q], i) =>
      `SELECT ${i} AS q, group_concat(b.title, ' | ') AS found
         FROM books_fts f JOIN books b ON b.id = f.rowid
        WHERE books_fts MATCH ${sqlString(ftsQuery(q))};`,
  ).join('\n');
  const rows = sqlite(sql);
  const failures = [];
  QUERIES.forEach(([q, expected], i) => {
    const found = rows.find((r) => r.q === i)?.found ?? '';
    if (!found.split(' | ').includes(expected)) failures.push(`${q} -> ${found || 'nothing'} (wanted ${expected})`);
  });
  assert.deepEqual(failures, []);
});

test('the migration cleans the two stored breakages', () => {
  const rows = sqlite('SELECT title_ar FROM books WHERE id IN (3, 9) ORDER BY id;');
  assert.deepEqual(rows.map((r) => r.title_ar), ['كشف الظنون عن أسامي الكتب', 'قطف الازهار']);
});

test('an edit reaches the index, and the old words leave it', () => {
  const rows = sqlite(`
    UPDATE books SET title_ar = 'أُصُولُ الفقه' WHERE id = 1;
    SELECT
      (SELECT count(*) FROM books_fts WHERE books_fts MATCH '"فقه"' AND rowid = 1) AS now_found,
      (SELECT count(*) FROM books_fts WHERE books_fts MATCH '"شاشي"') AS still_found;`);
  assert.deepEqual(rows, [{ now_found: 1, still_found: 0 }]);
});

// --- 3. the SQL fold is the TypeScript fold -----------------------------------

test('native_folded in SQL equals foldArabic in TypeScript, title by title', () => {
  const rows = sqlite('SELECT id, title_ar, title_ur, author_ar, native_folded FROM books ORDER BY id;');
  assert.equal(rows.length, BOOKS.length);
  for (const r of rows) {
    const expected = foldArabic([r.title_ar ?? '', r.title_ur ?? '', r.author_ar ?? ''].join(' '));
    assert.equal(r.native_folded, expected, `book ${r.id}`);
  }
});

test('every character the fold table names folds the same in SQL', () => {
  const marks = Array.from({ length: 0x065f - 0x064b + 1 }, (_, i) => String.fromCodePoint(0x064b + i));
  const sample = [
    ...ARABIC_FOLDS.map(([from]) => `ب${from}ب`),
    ...marks.map((m) => `ب${m}ب`),
    'بٰب', 'بۖب', 'بۭب', 'بـب', 'Latin stays', '٠١٢٣٤٥٦٧٨٩',
  ];
  const rows = execFileSync('sqlite3', [':memory:'], {
    input: `.mode json\n${sample.map((s, i) => `SELECT ${i} AS i, ${foldArabicSql(sqlString(s))} AS v;`).join('\n')}`,
    encoding: 'utf8',
  });
  const got = JSON.parse(rows.trim().split('\n').filter(Boolean).join('').replace(/\]\[/g, ','));
  got.forEach(({ i, v }) => assert.equal(v, foldArabic(sample[i]), `sample ${i}: ${sample[i]}`));
});

test('the migration was generated from the current fold table', () => {
  const source = `coalesce(title_ar,'') || ' ' || coalesce(title_ur,'') || ' ' || coalesce(author_ar,'')`;
  assert.ok(
    migration.includes(foldArabicSql(`(${source})`)),
    'migrations/0059 no longer matches src/lib/arabic.ts - write a new migration that rebuilds native_folded',
  );
  assert.ok(
    migration.includes(dropArabicArticlesSql('native_folded')),
    'migrations/0059 strips different articles from ARABIC_ARTICLES - write a new migration that rebuilds native_search',
  );
});

console.log(`\n${passed} passed`);
