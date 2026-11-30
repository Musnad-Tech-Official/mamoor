import assert from 'node:assert/strict';
import test from 'node:test';
import {
  defaultThemePreference,
  resolveColors,
  resolveTheme,
  themes,
} from '@mamoor/ui';

test('system follows appearance and falls back safely', () => {
  assert.equal(defaultThemePreference, 'system');
  for (const system of [null, undefined, 'unknown', 'light']) {
    assert.equal(resolveTheme('system', system), 'light');
    assert.equal(resolveColors('system', system), themes.light);
  }
  assert.equal(resolveTheme('system', 'dark'), 'dark');
  assert.equal(resolveColors('system', 'dark'), themes.dark);
});

test('explicit choices override changes and system can be restored', () => {
  for (const system of ['light', 'dark', null]) {
    assert.equal(resolveTheme('light', system), 'light');
    assert.equal(resolveTheme('dark', system), 'dark');
  }
  assert.equal(resolveTheme('system', 'dark'), 'dark');
  assert.equal(resolveTheme('system', 'light'), 'light');
});
