import assert from 'node:assert/strict';
import { test } from './harness.mjs';
import { suggestEmail } from '../../src/lib/email-typo.ts';

test('a near-miss provider domain is offered its correction', () => {
  for (const [typed, meant] of [
    ['shahbaz_aslam81@hormail.com', 'shahbaz_aslam81@hotmail.com'],
    ['a@gmial.com', 'a@gmail.com'],
    ['a@gmail.co', 'a@gmail.com'],
    ['a@gmail.con', 'a@gmail.com'],
    ['a@hotmial.co.uk', 'a@hotmail.co.uk'],
    ['a@outlok.com', 'a@outlook.com'],
    ['a@yahooo.co.uk', 'a@yahoo.co.uk'],
    ['A.Name@Icloud.con', 'A.Name@icloud.com'],
    ['a@hotmail.co.ul', 'a@hotmail.co.uk'],
    ['a@gmail.cmo', 'a@gmail.com'],
  ]) assert.equal(suggestEmail(typed), meant, typed);
});

test('correct, real or unrelated domains are left alone', () => {
  for (const typed of [
    'a@gmail.com', 'a@hotmail.co.uk', 'a@mail.com', 'a@gmx.com', 'a@ymail.com', 'a@me.com',
    'a@yahoo.co.in', 'a@yahoo.co.jp', 'a@hotmail.ca', 'a@hotmail.co.za', 'a@live.co.za', 'a@live.co.in',
    'a@hotmail.com.pk', 'a@yahoo.com.au', 'a@outlook.fr',
    'a@qmul.ac.uk', 'a@assubkibooks.co.uk', 'not an email', 'a@', '@gmail.com',
  ]) assert.equal(suggestEmail(typed), null, typed);
});
