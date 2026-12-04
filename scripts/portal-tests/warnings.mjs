import assert from 'node:assert/strict';
import { test } from './harness.mjs';
import { dashboardBanners, systemStatus } from '../../src/lib/warnings.ts';

const NOW = 1_800_000_000_000;
const fine = {
  emailConfigured: true, emailError: null, notifyError: null,
  stuckOrders: 0, stuckError: null, telegramConfigured: true, now: NOW,
};

test('all fine: no banners, all systems normal', () => {
  assert.deepEqual(dashboardBanners(fine), []);
  assert.deepEqual(systemStatus(fine), { ok: true, text: 'All systems normal', problems: [] });
});
test('email failing is a banner', () => {
  const b = dashboardBanners({ ...fine, emailError: 'domain not verified' });
  assert.equal(b.length, 1);
  assert.match(b[0].text, /^Customer emails are failing\./);
  assert.equal(systemStatus({ ...fine, emailError: 'x' }).text, 'Email needs a look');
});
test('email not configured at all is a banner', () => {
  const b = dashboardBanners({ ...fine, emailConfigured: false });
  assert.equal(b.length, 1);
  assert.match(b[0].text, /not being emailed/);
});
test('customers not told about arrivals is a banner', () => {
  const b = dashboardBanners({ ...fine, stuckOrders: 2, stuckError: 'mailbox full' });
  assert.equal(b.length, 1);
  assert.match(b[0].text, /2 people have not been told/);
  assert.match(b[0].text, /mailbox full/);
});
test('one customer reads singular', () => {
  assert.match(dashboardBanners({ ...fine, stuckOrders: 1 })[0].text, /1 person has not been told/);
});
test('a stale notify error is not a banner', () => {
  const at = NOW - 25 * 3600_000;
  assert.deepEqual(dashboardBanners({ ...fine, notifyError: { message: 'x', at } }), []);
});
test('a fresh notify error is a banner', () => {
  const at = NOW - 2 * 3600_000;
  const b = dashboardBanners({ ...fine, notifyError: { message: 'paid for ASB-1 - no email', at } });
  assert.equal(b.length, 1);
  assert.match(b[0].text, /was not told their order changed/);
});
test('telegram missing is not a banner but is a problem', () => {
  const i = { ...fine, telegramConfigured: false };
  assert.deepEqual(dashboardBanners(i), []);
  const s = systemStatus(i);
  assert.equal(s.ok, false);
  assert.equal(s.text, 'Telegram needs a look');
});
test('two problems are counted', () => {
  const s = systemStatus({ ...fine, telegramConfigured: false, emailError: 'x' });
  assert.equal(s.text, '2 things to check');
});

test('emails kept to send again are a banner, pointing at them', () => {
  const b = dashboardBanners({ ...fine, failedEmails: 3 });
  assert.equal(b.length, 1);
  assert.match(b[0].text, /^3 emails did not go\. They can be sent again\./);
  assert.equal(b[0].href, '/admin/settings?s=health#failed-emails');
  assert.equal(systemStatus({ ...fine, failedEmails: 1 }).text, 'Email needs a look');
});
test('kept emails and a provider error are one banner, not two', () => {
  const b = dashboardBanners({ ...fine, failedEmails: 1, emailError: 'You have reached your daily email sending quota.' });
  assert.equal(b.length, 1);
  assert.match(b[0].text, /^1 email did not go\. The provider said: “You have reached/);
});
