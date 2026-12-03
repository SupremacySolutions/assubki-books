import assert from 'node:assert/strict';
import { test } from './harness.mjs';
import { describeSection } from '../../src/lib/home-layout.ts';
import { shipmentStage, stageAction } from '../../src/lib/shipment-stage.ts';

test('shipments progress from writing to reservations to arrival and published spares', () => {
  for (const status of ['draft', 'open']) {
    assert.equal(shipmentStage({ status, spareCopies: 0, sparesListed: false }), status);
  }
  assert.equal(shipmentStage({ status: 'arrived', spareCopies: 5, sparesListed: true }), 'arrived');
  assert.equal(shipmentStage({ status: 'arrived', spareCopies: 0, sparesListed: false }), 'arrived');
  assert.equal(shipmentStage({ status: 'arrived', spareCopies: 0, sparesListed: true }), 'spares_listed');
});

test('each stage has one action and a stuck notice takes priority', () => {
  for (const [stage, label, tone] of [
    ['draft', 'Check and open it', 'primary'],
    ['open', 'Record the delivery', 'primary'],
    ['arrived', 'List the spare copies', 'primary'],
    ['spares_listed', 'Open', 'plain'],
  ]) {
    assert.deepEqual(stageAction(stage, false), { label, tone });
    assert.deepEqual(stageAction(stage, true), { label: 'Retry the emails', tone: 'danger' });
  }
});

test('front-page descriptions explain empty rows and unavailable stock', () => {
  assert.deepEqual(describeSection('arriving', { total: 0 }), {
    now: 'Hiding itself: nothing on the way',
    hidingItself: true,
  });
  assert.deepEqual(describeSection('shelf:9', { total: 12, out: 2 }), {
    now: '12 books in stock · 2 out of stock shown after them',
    hidingItself: false,
  });
  assert.equal(describeSection('shelf:9', { total: 0, out: 2 }).hidingItself, false);
  assert.equal(describeSection('shelf:9', { total: 0, out: 0 }).hidingItself, true);
  assert.equal(describeSection('new', { total: 0 }).hidingItself, true);
  assert.equal(describeSection('shelves', { total: 1 }).now, 'The index of 1 shelf');
});
