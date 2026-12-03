import assert from 'node:assert/strict';
import { test } from './harness.mjs';
import { attentionFor, ATTENTION_WORD } from '../../src/lib/attention.ts';

test('nothing waiting is all clear', () => assert.equal(attentionFor('confirm', { count: 0, oldestAgeHours: null }), 'clear'));
test('a lapsed hold is overdue', () => assert.equal(attentionFor('confirm', { count: 3, oldestAgeHours: 50, lapsed: 1 }), 'overdue'));
test('holds within time are waiting', () => assert.equal(attentionFor('confirm', { count: 2, oldestAgeHours: 47, lapsed: 0 }), 'waiting'));
test('a message unanswered over 24 h is overdue', () => assert.equal(attentionFor('messages', { count: 1, oldestAgeHours: 25 }), 'overdue'));
test('a message under 24 h is waiting', () => assert.equal(attentionFor('messages', { count: 1, oldestAgeHours: 2 }), 'waiting'));
test('paid but unsent over 3 days is overdue', () => assert.equal(attentionFor('post', { count: 1, oldestAgeHours: 73 }), 'overdue'));
test('unpaid over 7 days is overdue', () => assert.equal(attentionFor('payment', { count: 1, oldestAgeHours: 169 }), 'overdue'));
test('unpaid within a week is waiting', () => assert.equal(attentionFor('payment', { count: 1, oldestAgeHours: 30 }), 'waiting'));
test('a lapsed reservation reply is overdue', () => assert.equal(attentionFor('reservations', { count: 5, oldestAgeHours: null, lapsed: 1 }), 'overdue'));
test('reservations all confirmed are clear', () => assert.equal(attentionFor('reservations', { count: 5, oldestAgeHours: null, lapsed: 0, waiting: 0 }), 'clear'));
test('reservations to confirm are waiting', () => assert.equal(attentionFor('reservations', { count: 5, oldestAgeHours: null, lapsed: 0, waiting: 2 }), 'waiting'));
test('reviews are never overdue', () => assert.equal(attentionFor('reviews', { count: 9, oldestAgeHours: 900 }), 'waiting'));
test('words', () => assert.deepEqual(ATTENTION_WORD, { overdue: 'Overdue', waiting: 'Waiting', clear: 'All clear' }));
