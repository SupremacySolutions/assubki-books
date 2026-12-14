import assert from 'node:assert/strict';
import { test } from './harness.mjs';
import { shelfKind, byShelfKind, classmark } from '../../src/lib/classmarks.ts';

test('edition shelves are told apart from subjects', () => {
  assert.equal(shelfKind('pakistan-india-books'), 'edition');
  assert.equal(shelfKind('leather-bound-books'), 'edition');
  assert.equal(shelfKind('hadith'), 'subject');
  assert.equal(shelfKind('uncategorised'), 'unsorted');
});

test('subjects lead, by size; Uncategorised closes them; editions follow', () => {
  const shelves = [
    { slug: 'pakistan-india-books', count: 253 },
    { slug: 'logic', count: 6 },
    { slug: 'uncategorised', count: 35 },
    { slug: 'hadith', count: 141 },
    { slug: 'bangladesh-books', count: 18 },
  ];
  assert.deepEqual(shelves.sort(byShelfKind).map((s) => s.slug),
    ['hadith', 'logic', 'uncategorised', 'pakistan-india-books', 'bangladesh-books']);
});

test('every shelf in the shop has a code of its own, not its first three letters', () => {
  for (const [slug, code] of [['south-african-books', 'RSA'], ['pakistan-india-books', 'P/I'],
    ['islamic-finance', 'MML'], ['dictionaries', 'MJM'], ['leather-bound-books', 'JLD']]) {
    assert.equal(classmark(slug), code, slug);
  }
});
