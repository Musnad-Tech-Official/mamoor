import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseAuthCallback,
  takeBrowserAuthCallback,
} from '../src/lib/auth/callback.ts';

const origin = 'https://example.test';
const token = 'x'.repeat(64);

test('callback purpose is fixed by the exact HTTPS route', () => {
  assert.deepEqual(
    parseAuthCallback(origin + '/auth/activate#token_hash=' + token, origin),
    { purpose: 'invite', tokenHash: token },
  );
  assert.deepEqual(
    parseAuthCallback(origin + '/auth/recovery#token_hash=' + token, origin),
    { purpose: 'recovery', tokenHash: token },
  );
});

test('rejects other origins, query strings, provider JWTs and duplicate fragments', () => {
  const suffix = '/auth/recovery#token_hash=' + token;
  for (const value of [
    'http://example.test' + suffix,
    'https://other.test' + suffix,
    'https://user@example.test' + suffix,
    origin + '/auth/recovery?token_hash=' + token,
    origin + '/auth/recovery?#token_hash=' + token,
    origin + '/auth/recovery#access_token=' + token,
    origin + suffix + '&refresh_token=' + token,
    origin + suffix + '&token_hash=' + token,
    origin + suffix + '&type=invite',
    origin + '/auth/../auth/recovery#token_hash=' + token,
    origin + '/auth/recovery/#token_hash=' + token,
    origin + '/auth/recovery#token_hash=short',
  ])
    assert.equal(parseAuthCallback(value, origin), null);
});

test('history must be scrubbed before the callback token can be returned', () => {
  const seen = [];
  const value = origin + '/auth/recovery#token_hash=' + token;
  assert.deepEqual(
    takeBrowserAuthCallback(value, origin, (path) => seen.push(path)),
    { purpose: 'recovery', tokenHash: token },
  );
  assert.deepEqual(seen, ['/auth/recovery']);
  assert.equal(
    takeBrowserAuthCallback(value, origin, () => {
      throw new Error('history unavailable');
    }),
    null,
  );
  assert.equal(
    takeBrowserAuthCallback(origin, origin, () => assert.fail()),
    null,
  );
});

test('invalid callback secrets are scrubbed without becoming usable tokens', () => {
  const seen = [];
  assert.equal(
    takeBrowserAuthCallback(
      origin + '/auth/recovery#access_token=' + token,
      origin,
      (path) => seen.push(path),
    ),
    null,
  );
  assert.equal(
    takeBrowserAuthCallback(
      origin + '/auth/activate?token_hash=' + token,
      origin,
      (path) => seen.push(path),
    ),
    null,
  );
  assert.deepEqual(seen, ['/auth/recovery', '/auth/activate']);
});
