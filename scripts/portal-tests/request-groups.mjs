import assert from 'node:assert/strict';
import { test } from './harness.mjs';
import { groupKey, groupRequests } from '../../src/lib/request-groups.ts';

test('request keys fold spacing, case and Arabic spellings', () => {
  assert.equal(groupKey('Sahih Muslim'), groupKey('sahih  muslim '));
  assert.equal(groupKey('تَفسير السعدي'), groupKey('تفسير السعدي'));
  assert.equal(groupKey('إِلى المَـدينة'), groupKey('الي المدينه'));
  assert.notEqual(groupKey('Sahih Muslim'), groupKey('Sahih Bukhari'));
});

test('request groups keep the earliest date and every original row', () => {
  const recent = { terms: 'Sahih Muslim', at: 30, email: 'recent@example.invalid' };
  const first = { terms: 'sahih  muslim ', at: 10, email: 'first@example.invalid' };
  const other = { terms: 'Sahih Bukhari', at: 20, email: 'other@example.invalid' };
  const [muslim, bukhari] = groupRequests([recent, other, first]);
  assert.deepEqual(muslim, { key: 'sahih muslim', terms: recent.terms, rows: [recent, first], firstAt: 10 });
  assert.deepEqual(bukhari.rows, [other]);
});
