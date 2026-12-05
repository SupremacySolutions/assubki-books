import assert from 'node:assert/strict';
import { test } from './harness.mjs';
import { bucketOf, rowAction, orderTiming } from '../../src/lib/order-buckets.ts';
import { paymentReminder } from '../../src/lib/payment-reminder.ts';

const order = { status: 'requested', fulfilment: 'delivery', cash_payment: 0, reservation: false };

test('order buckets and actions follow the journey', () => {
  for (const [status, fulfilment, bucket, label, endpoint] of [
    ['requested', 'delivery', 'confirm', 'Confirm', 'confirm'],
    ['awaiting_payment', 'delivery', 'payment', 'Mark paid', 'status'],
    ['paid', 'delivery', 'post', 'Mark posted', 'status'],
    ['paid', 'collection', 'post', 'Collected', 'status'],
    ['dispatched', 'delivery', 'onway', 'Open', null],
    ['completed', 'collection', 'done', 'Open', null],
    ['cancelled', 'delivery', 'done', 'Open', null],
    ['expired', 'delivery', 'done', 'Open', null],
  ]) {
    const input = { ...order, status, fulfilment };
    assert.equal(bucketOf(input), bucket);
    assert.deepEqual(rowAction(input), { label, endpoint });
  }
});

test('unarrived reservations stay in Reserved until they can be handled', () => {
  const waiting = { ...order, reservation: true };
  assert.equal(bucketOf(waiting), 'reserved');
  assert.deepEqual(rowAction(waiting), { label: 'Open', endpoint: null });
  assert.equal(bucketOf({ ...waiting, status: 'cancelled' }), 'done');
  assert.equal(bucketOf({ ...waiting, status: 'paid' }), 'post');
});

test('order timings apply the portal attention rules and preserve deadline wording', () => {
  const day = 86400;
  const now = 10 * day;
  const stamps = { created_at: day, confirmed_at: null, paid_at: null, expires_at: null, pay_by: null, lapsed_at: null };
  assert.deepEqual(orderTiming('confirm', { ...stamps, pay_by: now - 1 }, now),
    { tone: 'overdue', label: 'week set aside ran out' });
  assert.deepEqual(orderTiming('confirm', { ...stamps, expires_at: now + 4 * 3600 }, now),
    { tone: 'waiting', label: '4h left' });
  // Days, not hours, once it is two days or more away - rounded as the order page rounds them.
  assert.equal(orderTiming('confirm', { ...stamps, pay_by: now + 135 * 3600 }, now).label, '6 days left');
  assert.equal(orderTiming('confirm', { ...stamps, pay_by: now + 47 * 3600 }, now).label, '47h left');
  assert.equal(orderTiming('payment', stamps, now).tone, 'overdue');
  assert.equal(orderTiming('post', { ...stamps, paid_at: now - 3 * day }, now).tone, 'waiting');
  assert.equal(orderTiming('post', { ...stamps, paid_at: now - 3 * day - 1 }, now).tone, 'overdue');
  assert.equal(orderTiming('onway', stamps, now).tone, 'clear');
});

test('reminders repeat the stored payment instructions and quote the current total', () => {
  const input = { ref: 'ASB-TEST', total: '£21.00', instructions: 'Use the account we agreed.\nSort code: 00-00-00.', fulfilment: 'collection', cashPayment: false };
  const transfer = paymentReminder(input);
  assert.equal(transfer.subject, 'A gentle reminder about your order ASB-TEST');
  assert.match(transfer.line, /£21\.00/);
  assert.match(transfer.line, /quote ASB-TEST with your payment/);
  assert.equal(transfer.after, input.instructions);
  const cash = paymentReminder({ ...input, cashPayment: true });
  assert.match(cash.line, /payable in cash when you collect/);
  assert.doesNotMatch(cash.line, /quote.*payment/);
});
