import assert from 'node:assert/strict';
import test from 'node:test';
import { fontFamilies, fontFamily, resolveFontStatus } from '@mamoor/ui';

test('language and weight mapping', () => {
  assert.deepEqual(fontFamilies.ar, {
    body: 'Tajawal_400Regular',
    control: 'Tajawal_500Medium',
    subheading: 'Tajawal_500Medium',
    heading: 'Tajawal_700Bold',
  });
  assert.deepEqual(fontFamilies.en, {
    body: 'Poppins_400Regular',
    control: 'Poppins_500Medium',
    subheading: 'Poppins_600SemiBold',
    heading: 'Poppins_700Bold',
  });
});

test('load and failure states use readable platform fallback', () => {
  assert.equal(resolveFontStatus(false, null), 'loading');
  assert.equal(resolveFontStatus(true, null), 'ready');
  assert.equal(resolveFontStatus(false, new Error('fixture')), 'fallback');
  assert.equal(resolveFontStatus(true, new Error('fixture')), 'fallback');
  assert.equal(fontFamily('ar', 'body', 'loading'), undefined);
  assert.equal(fontFamily('en', 'heading', 'fallback'), undefined);
  assert.equal(fontFamily('ar', 'heading', 'ready'), 'Tajawal_700Bold');
  assert.equal(fontFamily('en', 'subheading', 'ready'), 'Poppins_600SemiBold');
});
