import assert from 'node:assert/strict';
import { test } from './harness.mjs';
import { shouldSendNow, parsePrefs, DEFAULT_PREFS, inQuietHours, londonDate } from '../../src/lib/owner-push-rules.ts';

const prefs = DEFAULT_PREFS;
// 2026-12-02 is GMT (London = UTC); 2026-07-01 is BST (London = UTC+1).
const gmt = (hhmm) => new Date(`2026-12-02T${hhmm}:00Z`);
const bstLondon = (hhmm) => new Date(new Date(`2026-07-01T${hhmm}:00Z`).getTime() - 3600_000);

test('a switched-off kind is skipped', () => {
  assert.equal(shouldSendNow('message', { ...prefs, kinds: { ...prefs.kinds, message: false } }, gmt('12:00')), 'skip');
});
test('a new order at half eleven at night waits for morning', () => assert.equal(shouldSendNow('new_order', prefs, gmt('23:30')), 'hold'));
test('a hold running out comes through at night', () => assert.equal(shouldSendNow('hold_ending', prefs, gmt('23:30')), 'send'));
test('seven in the morning is no longer quiet', () => assert.equal(shouldSendNow('message', prefs, gmt('07:00')), 'send'));
test('quiet hours span midnight', () => {
  assert.equal(inQuietHours(prefs, gmt('02:00')), true);
  assert.equal(inQuietHours(prefs, gmt('21:59')), false);
});
test('in summer, 22:30 London is quiet though it is 21:30 UTC', () => {
  assert.equal(inQuietHours(prefs, bstLondon('22:30')), true);
  assert.equal(inQuietHours(prefs, bstLondon('21:30')), false);
});
test('the night the clocks go back, 22:30 London is still quiet', () => {
  // 25 October 2026: BST ends at 01:00 UTC. 22:30 London on the 24th is 21:30 UTC.
  assert.equal(inQuietHours(prefs, new Date('2026-10-24T21:30:00Z')), true);
  assert.equal(inQuietHours(prefs, new Date('2026-10-25T22:30:00Z')), true);
});
test('equal times mean no quiet hours', () => assert.equal(inQuietHours({ ...prefs, quietFrom: '22:00', quietTo: '22:00' }, gmt('23:00')), false));
test('stored prefs fall back field by field', () => {
  const p = parsePrefs('{"kinds":{"summary":false},"quietFrom":"25:99","muteTelegram":false}');
  assert.equal(p.kinds.summary, false);
  assert.equal(p.kinds.new_order, true);
  assert.equal(p.quietFrom, '22:00');
  assert.equal(p.muteTelegram, false);
  assert.deepEqual(parsePrefs('not json'), DEFAULT_PREFS);
});
test('the London date turns at London midnight', () => {
  assert.equal(londonDate(new Date('2026-07-01T23:30:00Z')), '2026-07-02');
  assert.equal(londonDate(new Date('2026-12-01T23:30:00Z')), '2026-12-01');
});
test('reviews are in the morning summary unless switched off', () => {
  assert.equal(parsePrefs(null).summaryReviews, true);
  assert.equal(parsePrefs('{"summaryReviews":false}').summaryReviews, false);
  assert.equal(parsePrefs('{"summaryReviews":"no"}').summaryReviews, true);
});
