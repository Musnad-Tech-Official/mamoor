import assert from 'node:assert/strict';
import test from 'node:test';
import { parseSupabaseEnv } from '../src/env.ts';

const url = 'https://abcdefghijklmnopqrst.supabase.co';
const key = 'sb_publishable_synthetic_only_1234567890';

test('valid hosted URL and modern publishable key', () => {
  assert.deepEqual(parseSupabaseEnv(url, key), { url, publishableKey: key });
  assert.deepEqual(parseSupabaseEnv(url + '/', key), {
    url,
    publishableKey: key,
  });
});

test('missing or invalid URL fails closed', () => {
  for (const bad of [
    undefined,
    null,
    '',
    123,
    'http://abcdefghijklmnopqrst.supabase.co',
    url + '/path',
    url + '?q=1',
    url + '#fragment',
    url + '@evil.test',
    url + '\n',
    url + ' ',
    'https://evil.test',
    'https://abcdefghijklmnopqrst.supabase.co.evil.test',
  ]) {
    assert.equal(parseSupabaseEnv(bad, key), null);
  }
});

test('missing, malformed, or privileged key fails closed', () => {
  for (const bad of [
    undefined,
    null,
    '',
    123,
    'sb_secret_' + 'synthetic_only_1234567890',
    'eyJhbGciOiJIUzI1NiJ9.fake.fake',
    key + '\n',
    key + ' ',
    'sb_publishable_short',
  ]) {
    assert.equal(parseSupabaseEnv(url, bad), null);
  }
});
