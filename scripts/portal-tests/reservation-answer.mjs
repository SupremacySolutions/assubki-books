import assert from 'node:assert/strict';
import { test } from './harness.mjs';
import { RESERVATION_REPLIES, alertsOwner, reservationAnswer } from '../../src/lib/reservation-replies.ts';

const now = 1_800_000_000;
const said = (body, ago, sender = 'customer') => ({ sender, body, created_at: now - ago });

test('a reply pressed again within twelve hours is the same answer', () => {
  assert.equal(reservationAnswer([said(RESERVATION_REPLIES.confirm, 34)], now), 'confirm');
  assert.equal(reservationAnswer([said(RESERVATION_REPLIES.longer, 11 * 3600)], now), 'longer');
});

test('the shop writing back, or a day passing, clears it', () => {
  assert.equal(reservationAnswer([said(RESERVATION_REPLIES.confirm, 600), said('Thanks!', 60, 'owner')], now), null);
  // Extend says nothing in the thread: a week later "I need longer" is a new ask.
  assert.equal(reservationAnswer([said(RESERVATION_REPLIES.longer, 7 * 86400)], now), null);
});

test('only the two button sentences count, and the latest one wins', () => {
  assert.equal(reservationAnswer([said('Yes please', 60)], now), null);
  assert.equal(reservationAnswer([said(RESERVATION_REPLIES.longer, 600), said(RESERVATION_REPLIES.confirm, 60)], now), 'confirm');
});

test('"Yes please" is saved quietly; asking for longer still pings the owner', () => {
  assert.equal(alertsOwner('confirm'), false);
  assert.equal(alertsOwner('longer'), true);
});
