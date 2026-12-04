import assert from 'node:assert/strict';
import { test } from './harness.mjs';
import { amendmentMessage } from '../../src/lib/order-status.ts';

const base = { ref: 'ASB-TEST', removed: 'Sharh al-Wiqayah', count: 1, fulfilment: 'collection', totalPence: null };

test('a book taken off from the shelf says its copies are back on the shelf', () => {
  const { line } = amendmentMessage(base);
  assert.equal(line, 'Sharh al-Wiqayah has been taken off your order. The rest of it is unchanged, and the copies that came off are back on the shelf.');
});

test('a book that never arrived does not claim to be back on the shelf', () => {
  const { subject, line, totalLine } = amendmentMessage({ ...base, notArrived: true });
  assert.equal(subject, 'Your order has been amended - ASB-TEST');
  assert.equal(line, 'Sharh al-Wiqayah has been taken off your order. The rest of it is unchanged.');
  assert.equal(totalLine, null);
});
