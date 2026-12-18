import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from './harness.mjs';
import * as server from '../../src/lib/set-parts.ts';

/*
 * The builder's script cannot import src/lib/set-parts.ts, so it carries a
 * copy between `volume-ref:start` and `volume-ref:end`. Both copies go through
 * every case below: a fix made to one and not the other fails here.
 */
const page = readFileSync(new URL('../../src/pages/admin/books/[id].astro', import.meta.url), 'utf8');
const start = page.indexOf('/* volume-ref:start');
const end = page.indexOf('/* volume-ref:end */');
assert.ok(start > 0 && end > start, 'the builder carries the volume-ref block');
const client = new Function(
  `${page.slice(start, end)}\nreturn { parseVolumeRef, partName, volumeRefText, bookPartOf };`,
)();

for (const [who, lib] of [['server', server], ['builder', client]]) {
  const ref = (raw, volumes = 8, ppb = null) => lib.parseVolumeRef(raw, volumes, ppb);

  test(`${who}: book:part maps to (book - 1) * partsPerBook + part`, () => {
    const want = { '1:1': 1, '1:2': 2, '2:1': 3, '2:2': 4, '3:1': 5, '3:2': 6, '4:1': 7, '4:2': 8 };
    for (const [text, volume] of Object.entries(want)) {
      assert.deepEqual(ref(text, 8, 2), { ok: true, volume }, text);
    }
    assert.deepEqual(ref('2:3', 12, 4), { ok: true, volume: 7 });
  });

  test(`${who}: a phone keyboard's separators and spaces are book:part too`, () => {
    assert.deepEqual(ref('2.1', 8, 2), { ok: true, volume: 3 });
    assert.deepEqual(ref('2/1', 8, 2), { ok: true, volume: 3 });
    assert.deepEqual(ref(' 2 : 1 ', 8, 2), { ok: true, volume: 3 });
  });

  test(`${who}: a plain volume number still works with parts per book`, () => {
    assert.deepEqual(ref('3', 8, 2), { ok: true, volume: 3 });
    assert.deepEqual(ref('8', 8, 2), { ok: true, volume: 8 });
  });

  test(`${who}: a part above parts per book, or a book past the last, is refused`, () => {
    for (const text of ['2:3', '5:1', '0:1', '1:0', '9:9']) {
      assert.deepEqual(ref(text, 8, 2), { ok: false, why: 'bookpart' }, text);
    }
  });

  test(`${who}: book:part on a flat set is refused, not read as a number`, () => {
    /* parseInt read "2:1" as 2 - the bug that made 2:1 to 2:1 "from 2 to 1". */
    assert.deepEqual(ref('2:1', 8, null), { ok: false, why: 'bookpart' });
    assert.deepEqual(ref('1:2', 8, null), { ok: false, why: 'bookpart' });
  });

  test(`${who}: flat numbers behave as they always did`, () => {
    assert.deepEqual(ref('1', 4), { ok: true, volume: 1 });
    assert.deepEqual(ref('4', 4), { ok: true, volume: 4 });
    for (const text of ['0', '5', '', 'two', '-1', '1e1', '2abc']) {
      assert.deepEqual(ref(text, 4), { ok: false, why: 'range' }, JSON.stringify(text));
    }
  });

  test(`${who}: names read as the owner numbers the books`, () => {
    assert.equal(lib.partName(3, 3, 2), 'Book 2 Part 1');
    assert.equal(lib.partName(1, 4, 2), 'Books 1-2');
    assert.equal(lib.partName(3, 4, 2), 'Book 2');
    assert.equal(lib.partName(2, 3, 2), 'Book 1 Part 2 - Book 2 Part 1');
    assert.equal(lib.partName(1, 3, 2), 'Book 1 Part 1 - Book 2 Part 1');
    assert.equal(lib.partName(2, 2, null), 'Volume 2');
    assert.equal(lib.partName(1, 2, null), 'Volumes 1-2');
  });

  test(`${who}: a volume is written back as book:part`, () => {
    assert.equal(lib.volumeRefText(3, 2), '2:1');
    assert.equal(lib.volumeRefText(8, 2), '4:2');
    assert.equal(lib.volumeRefText(5, null), '5');
  });
}

test('parts per book: blank or 1 is the flat set', () => {
  for (const raw of [null, undefined, '', '  ', '0', '1']) {
    assert.equal(server.parsePartsPerBook(raw, 8), null, JSON.stringify(raw));
  }
});

test('parts per book has to divide the volumes evenly', () => {
  assert.equal(server.parsePartsPerBook('2', 8), 2);
  assert.equal(server.parsePartsPerBook('4', 8), 4);
  assert.equal(server.parsePartsPerBook('8', 8), 8);
  for (const raw of ['3', '9', '16', 'two', '2.5', '-2']) {
    assert.equal(server.parsePartsPerBook(raw, 8), 'partsperbook', raw);
  }
});
