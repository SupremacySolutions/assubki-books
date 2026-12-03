import assert from 'node:assert/strict';
import { test } from './harness.mjs';
import { readiness, readyCount } from '../../src/lib/listing-ready.ts';

const complete = {
  image_key: 'cover.jpg',
  description_html: '<p>A useful description.</p>',
  subject_count: 1,
  telegram_message_id: 10,
  price_pence: 1250,
};

test('a complete listing is ready in all five ways', () => {
  assert.deepEqual(readiness(complete), { photo: true, text: true, shelf: true, posted: true, price: true });
  assert.equal(readyCount(readiness(complete)), 5);
});

test('empty markup and non-breaking spaces do not make a description', () => {
  for (const description_html of [null, '', '<p></p>', '<p>&nbsp;<br>&#160;&#xA0;</p>', '<!-- empty -->']) {
    assert.equal(readiness({ ...complete, description_html }).text, false);
  }
  assert.equal(readiness({ ...complete, description_html: '<p>الأدب</p>' }).text, true);
});

test('missing photos, shelves, posts and positive prices are incomplete', () => {
  const r = readiness({ image_key: null, description_html: null, subject_count: 0, telegram_message_id: null, price_pence: 0 });
  assert.equal(readyCount(r), 0);
  assert.equal(readiness({ ...complete, price_pence: null }).price, false);
});
