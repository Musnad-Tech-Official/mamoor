import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatLocalDate,
  formatLocalTime,
  localDate,
  localDayRange,
  localTime,
  localTimeRange,
} from '../src/components/local-date-time.ts';

test('validates real Gregorian local dates and normalizes Arabic numerals', () => {
  assert.equal(localDate(' ٢٠٢٨-٠٢-٢٩ '), '2028-02-29');
  assert.equal(localDate('2000-02-29'), '2000-02-29');
  for (const value of [
    '2025-02-29',
    '1900-02-29',
    '2028-04-31',
    '0000-01-01',
    '2026-12-',
    '2026-00-01',
  ]) {
    assert.equal(localDate(value), null, value);
  }
  assert.equal(localDayRange('٢٠٢٦-١٢-١٢', '2026-12-12'), true);
  assert.equal(localDayRange('2026-12-13', '2026-12-12'), false);
});

test('validates same-day clock ranges and preserves unfinished drafts for the caller', () => {
  assert.equal(localTime('۲۳:۵۹'), '23:59');
  assert.equal(localTime('00:00'), '00:00');
  assert.equal(localTime('24:00'), null);
  assert.equal(localTime('07:60'), null);
  assert.equal(localTime('07:'), null);
  assert.equal(localTimeRange('١٦:٠٠', '17:00'), true);
  assert.equal(localTimeRange('16:00', '16:00'), false);
  assert.equal(localTimeRange('23:00', '01:00'), false);
});

test('local display does not shift the entered calendar date or clock time', () => {
  assert.equal(formatLocalDate('2026-12-12', 'en'), 'December 12, 2026');
  assert.equal(formatLocalTime('16:00', 'en'), '4:00 PM');
  assert.match(formatLocalDate('٢٠٢٦-١٢-١٢', 'ar'), /(?:١٢|12) ديسمبر/);
  assert.equal(formatLocalTime('16:', 'ar'), null);
});
