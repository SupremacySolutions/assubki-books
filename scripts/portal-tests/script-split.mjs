import assert from 'node:assert/strict';
import { test } from './harness.mjs';
import { isArabicQuery, splitByScript, rate } from '../../src/lib/script-split.ts';

test('arabic letters', () => assert.equal(isArabicQuery('رياض الصالحين'), true));
test('latin letters', () => assert.equal(isArabicQuery('riyad us saliheen'), false));
test('mixed counts as arabic', () => assert.equal(isArabicQuery('tafsir تفسير'), true));
test('split adds each side up', () => {
  const s = splitByScript([
    { query: 'riyad', clicks: 10, impressions: 100 },
    { query: 'رياض', clicks: 2, impressions: 120 },
    { query: 'adab', clicks: 5, impressions: 50 },
  ]);
  assert.deepEqual(s.english, { clicks: 15, impressions: 150 });
  assert.deepEqual(s.arabic, { clicks: 2, impressions: 120 });
});
test('nothing is zeros, not NaN', () => {
  const s = splitByScript([]);
  assert.deepEqual(s, { english: { clicks: 0, impressions: 0 }, arabic: { clicks: 0, impressions: 0 } });
  assert.equal(rate(s.arabic), 0);
});
