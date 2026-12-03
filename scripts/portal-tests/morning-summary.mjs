import assert from 'node:assert/strict';
import { test } from './harness.mjs';
import { morningSummary, isSummaryDue } from '../../src/lib/morning-summary.ts';

const none = { toPost: 0, unpaidPence: 0, unpaidOrders: 0, reviewsWaiting: 0, ranOut: null };
test('nothing waiting sends nothing', () => assert.equal(morningSummary(none), null));
test('the agreed wording', () => {
  assert.deepEqual(morningSummary({ toPost: 4, unpaidPence: 18600, unpaidOrders: 3, reviewsWaiting: 2, ranOut: null }),
    { title: 'Good morning', body: '4 to post · £186 unpaid across 3 orders · 2 reviews to publish' });
});
test('one review is singular', () => assert.match(morningSummary({ ...none, reviewsWaiting: 1 }).body, /^1 review to publish$/));
test('ran out only when asked for', () => {
  assert.match(morningSummary({ ...none, ranOut: [{ title: 'A', views: 3 }] }).body, /1 book ran out yesterday/);
});
test('due at 08:00 London in summer (07:00 UTC)', () => {
  assert.equal(isSummaryDue(new Date('2026-07-01T07:00:00Z'), null), true);
  assert.equal(isSummaryDue(new Date('2026-07-01T06:59:00Z'), null), false);
});
test('due at 08:00 London in winter (08:00 UTC)', () => {
  assert.equal(isSummaryDue(new Date('2026-12-01T08:00:00Z'), null), true);
  assert.equal(isSummaryDue(new Date('2026-12-01T07:59:00Z'), null), false);
});
test('not twice in one day', () => assert.equal(isSummaryDue(new Date('2026-12-01T09:00:00Z'), '2026-12-01'), false));
