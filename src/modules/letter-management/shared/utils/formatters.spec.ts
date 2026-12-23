import {
  formatCurrency,
  formatDate,
  SUPPORTED_DATE_FORMATS,
} from './formatters';

describe('formatDate', () => {
  const date = new Date(2026, 0, 5); // 5 Jan 2026, local time

  it.each([
    ['DD MMM YYYY', '05 Jan 2026'],
    ['DD/MM/YYYY', '05/01/2026'],
    ['MMMM D, YYYY', 'January 5, 2026'],
    ['YYYY-MM-DD', '2026-01-05'],
  ])('formats %s', (pattern, expected) => {
    expect(formatDate(date, pattern)).toBe(expected);
  });

  it('covers every supported format', () => {
    expect(SUPPORTED_DATE_FORMATS).toHaveLength(4);
  });

  it('falls back to DD MMM YYYY for unknown or missing patterns', () => {
    expect(formatDate(date, 'nonsense')).toBe('05 Jan 2026');
    expect(formatDate(date, null)).toBe('05 Jan 2026');
    expect(formatDate(date)).toBe('05 Jan 2026');
  });

  it('reads a plain YYYY-MM-DD string as that calendar day (no timezone shift)', () => {
    expect(formatDate('2026-03-01', 'DD/MM/YYYY')).toBe('01/03/2026');
  });

  it('returns empty string for empty or invalid input', () => {
    expect(formatDate(null)).toBe('');
    expect(formatDate('not a date')).toBe('');
  });
});

describe('formatCurrency', () => {
  it('formats rupees with Indian grouping', () => {
    expect(formatCurrency(1200000)).toBe('₹12,00,000');
    expect(formatCurrency('720000.00')).toBe('₹7,20,000');
    expect(formatCurrency(null)).toBe('');
  });
});
