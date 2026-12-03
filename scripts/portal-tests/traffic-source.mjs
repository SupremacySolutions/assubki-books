import assert from 'node:assert/strict';
import { test } from './harness.mjs';
import { classifySource, deviceOf } from '../../src/lib/traffic-source.ts';

test('google search', () => assert.equal(classifySource('https://www.google.co.uk/', null), 'google'));
test('google in another country', () => assert.equal(classifySource('https://www.google.com.my/', null), 'google'));
test('telegram', () => assert.equal(classifySource('https://t.me/AsSubkiBooks', null), 'telegram'));
test('instagram link wrapper', () => assert.equal(classifySource('https://l.instagram.com/?u=x', null), 'instagram'));
test('whatsapp by tag', () => assert.equal(classifySource(null, 'whatsapp'), 'whatsapp'));
test('no referrer is typed in', () => assert.equal(classifySource(null, null), 'direct'));
test('our own pages are not a new arrival', () => assert.equal(classifySource('https://assubkibooks.co.uk/x', null), 'direct'));
test('the .com address is ours too', () => assert.equal(classifySource('https://www.assubkibooks.com/', null), 'direct'));
test('anything else', () => assert.equal(classifySource('https://bing.com', null), 'other'));
test('a broken referrer is typed in', () => assert.equal(classifySource('not a url', null), 'direct'));
test('phones and computers', () => {
  assert.equal(deviceOf('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'), 'phone');
  assert.equal(deviceOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)'), 'computer');
});
