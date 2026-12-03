import assert from 'node:assert/strict';
import { test } from './harness.mjs';
import { needBoxes, needsHeadline, money, ago } from '../../src/lib/needs.ts';

const empty = {
  toConfirm: 0, lapsed: 0, soonestHoldHours: null, awaitingPayment: 0, awaitingPence: 0, toPost: 0,
  reservations: 0, reservationsToConfirm: 0, reservationsLapsed: 0,
  unread: { messages: 0, orders: 0, newest: null }, oldestUnreadHours: null,
  reviewsWaiting: 0, oldestReviewHours: null, oldest: { confirm: null, payment: null, post: null },
};

test('an empty shop: six clear boxes and nothing needs you', () => {
  const b = needBoxes(empty);
  assert.equal(b.length, 6);
  assert.ok(b.every((x) => x.state === 'clear' && x.word === 'All clear'));
  assert.equal(needsHeadline(b), 'Nothing needs you today');
  assert.ok(b.every((x) => !/NaN|undefined|null/.test(`${x.value}${x.line1}${x.line2}`)));
});

test('a lapsed hold makes To confirm overdue and names the oldest', () => {
  const b = needBoxes({ ...empty, toConfirm: 3, lapsed: 1, soonestHoldHours: 4,
    oldest: { ...empty.oldest, confirm: { ref: 'ASB-1', name: 'Ibrahim S.', pence: 4100, ageHours: 50 } } });
  const c = b.find((x) => x.kind === 'confirm');
  assert.equal(c.state, 'overdue');
  assert.equal(c.line1, 'Oldest: Ibrahim S. · £41');
  assert.equal(c.line2, '1 hold ran out · 4h left on the next');
  assert.equal(c.href, '/admin/orders/ASB-1');
  assert.equal(needsHeadline(b), '1 thing needs you today');
});

test('payment shows money and goes red after a week', () => {
  const b = needBoxes({ ...empty, awaitingPayment: 3, awaitingPence: 18600,
    oldest: { ...empty.oldest, payment: { ref: 'ASB-2', name: 'Omar', pence: 9000, ageHours: 9 * 24 } } });
  const p = b.find((x) => x.kind === 'payment');
  assert.equal(p.value, '£186');
  assert.equal(p.state, 'overdue');
  assert.equal(p.line2, 'Oldest asked 9 days ago');
  assert.equal(p.href, '/admin/orders?bucket=payment');
});

test('one unread conversation opens it', () => {
  const b = needBoxes({ ...empty, unread: { messages: 2, orders: 1, newest: { ref: 'ASB-3', name: 'Hafsa R.' } }, oldestUnreadHours: 0 });
  const m = b.find((x) => x.kind === 'messages');
  assert.equal(m.state, 'waiting');
  assert.equal(m.href, '/admin/orders/ASB-3#thread');
  assert.equal(m.line1, 'From Hafsa R.');
});

test('reservations all confirmed are clear, a lapsed week is red', () => {
  assert.equal(needBoxes({ ...empty, reservations: 5 }).find((x) => x.kind === 'reservations').state, 'clear');
  assert.equal(needBoxes({ ...empty, reservations: 5, reservationsLapsed: 1 }).find((x) => x.kind === 'reservations').state, 'overdue');
});

test('money and ages read naturally', () => {
  assert.equal(money(5850), '£58.50');
  assert.equal(money(18600), '£186');
  assert.equal(money(123456), '£1,234.56');
  assert.equal(ago(0), 'within the hour');
  assert.equal(ago(30), 'yesterday');
  assert.equal(ago(50), '2 days ago');
});
