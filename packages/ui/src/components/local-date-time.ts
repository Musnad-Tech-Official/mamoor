function normalizeDigits(value: string) {
  return value.trim().replace(/[٠-٩۰-۹]/g, (digit) => {
    const code = digit.charCodeAt(0);
    return String(code - (code >= 0x06f0 ? 0x06f0 : 0x0660));
  });
}

export function localDate(value: string): string | null {
  const normalized = normalizeDigits(value);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(normalized);
  if (!match) return null;
  const [, yearValue, monthValue, dayValue] = match;
  const year = Number(yearValue);
  const month = Number(monthValue);
  const day = Number(dayValue);
  if (year < 1 || month < 1 || month > 12 || day < 1) return null;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= (days[month - 1] ?? 0) ? normalized : null;
}

export function localTime(value: string): string | null {
  const normalized = normalizeDigits(value);
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(normalized) ? normalized : null;
}

export function localDayRange(start: string, end: string): boolean {
  const first = localDate(start);
  const last = localDate(end);
  return first !== null && last !== null && first <= last;
}

export function localTimeRange(start: string, end: string): boolean {
  const first = localTime(start);
  const last = localTime(end);
  return first !== null && last !== null && first < last;
}

export function formatLocalDate(value: string, locale: 'en' | 'ar') {
  const date = localDate(value);
  return date
    ? new Intl.DateTimeFormat(locale, {
        dateStyle: 'long',
        calendar: 'gregory',
        timeZone: 'UTC',
      }).format(new Date(date + 'T00:00:00.000Z'))
    : null;
}

export function formatLocalTime(value: string, locale: 'en' | 'ar') {
  const time = localTime(value);
  return time
    ? new Intl.DateTimeFormat(locale, {
        hour: 'numeric',
        minute: '2-digit',
        timeZone: 'UTC',
      }).format(new Date('2000-01-01T' + time + ':00.000Z'))
    : null;
}
