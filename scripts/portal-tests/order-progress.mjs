import assert from 'node:assert/strict';
import { test } from './harness.mjs';
import { orderOrdinal, orderProgressCancelled, progress, stepLabel } from '../../src/lib/order-progress.ts';

const states = (status, fulfilment = 'delivery', cash = false) =>
  progress(status, fulfilment, cash).map(({ state }) => state);

test('a request starts the progress line and payment advances it to Paid', () => {
  assert.deepEqual(states('requested'), ['current', 'todo', 'todo', 'todo', 'todo']);
  assert.deepEqual(states('awaiting_payment'), ['done', 'current', 'todo', 'todo', 'todo']);
  assert.deepEqual(states('paid'), ['done', 'done', 'current', 'todo', 'todo']);
  assert.deepEqual(states('dispatched'), ['done', 'done', 'done', 'current', 'todo']);
  assert.deepEqual(states('completed'), Array(5).fill('done'));
});

test('collection uses Ready and Collected, and cash stays due until handover', () => {
  assert.equal(stepLabel('posted', 'collection'), 'Ready');
  assert.equal(stepLabel('delivered', 'collection'), 'Collected');
  assert.deepEqual(states('paid', 'collection'), ['done', 'done', 'done', 'current', 'todo']);
  assert.deepEqual(states('paid', 'collection', true), ['done', 'done', 'todo', 'current', 'todo']);
  assert.deepEqual(states('paid', 'delivery', true), ['done', 'current', 'todo', 'todo', 'todo']);
  assert.deepEqual(states('dispatched', 'delivery', true), ['done', 'done', 'todo', 'current', 'todo']);
  assert.deepEqual(states('completed', 'collection', true), Array(5).fill('done'));
});

test('a cancelled or expired order clears the progress line and only cancelled is flagged', () => {
  assert.deepEqual(states('cancelled'), Array(5).fill('todo'));
  assert.deepEqual(states('expired'), Array(5).fill('todo'));
  assert.equal(orderProgressCancelled('cancelled'), true);
  assert.equal(orderProgressCancelled('expired'), false);
});

test('returning orders use English ordinals, including the teens', () => {
  assert.deepEqual([2, 3, 11, 12, 13, 21, 22, 23].map(orderOrdinal),
    ['2nd', '3rd', '11th', '12th', '13th', '21st', '22nd', '23rd']);
});
