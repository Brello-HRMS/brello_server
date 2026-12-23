import { nextOccurrence, normaliseRecurrence } from './recurrence';

describe('recurrence', () => {
  it('daily every 2 days', () => {
    const rule = normaliseRecurrence(
      { frequency: 'DAILY', interval: 2 },
      '2026-12-01',
    );
    expect(nextOccurrence(rule, '2026-12-01')).toBe('2026-12-03');
    expect(nextOccurrence(rule, '2026-12-02')).toBe('2026-12-03');
    expect(nextOccurrence(rule, '2026-12-03')).toBe('2026-12-05');
  });

  it('weekly on Mon and Thu', () => {
    // 2026-12-07 is a Monday
    const rule = normaliseRecurrence(
      { frequency: 'WEEKLY', interval: 1, weekdays: [1, 4] },
      '2026-12-07',
    );
    expect(nextOccurrence(rule, '2026-12-07')).toBe('2026-12-10');
    expect(nextOccurrence(rule, '2026-12-10')).toBe('2026-12-14');
  });

  it('every other week skips the off week', () => {
    const rule = normaliseRecurrence(
      { frequency: 'WEEKLY', interval: 2, weekdays: [1] },
      '2026-12-07',
    );
    expect(nextOccurrence(rule, '2026-12-07')).toBe('2026-12-21');
  });

  it('weekly defaults to the anchor weekday', () => {
    const rule = normaliseRecurrence(
      { frequency: 'WEEKLY', interval: 1 },
      '2026-12-09',
    );
    expect(rule.weekdays).toEqual([3]);
    expect(nextOccurrence(rule, '2026-12-09')).toBe('2026-12-16');
  });

  it('monthly clamps to the end of short months', () => {
    const rule = normaliseRecurrence(
      { frequency: 'MONTHLY', interval: 1 },
      '2027-01-31',
    );
    expect(nextOccurrence(rule, '2027-01-31')).toBe('2027-02-28');
    expect(nextOccurrence(rule, '2027-02-28')).toBe('2027-03-31');
  });

  it('stops after the end date', () => {
    const rule = normaliseRecurrence(
      { frequency: 'DAILY', interval: 1, end_date: '2026-12-02' },
      '2026-12-01',
    );
    expect(nextOccurrence(rule, '2026-12-01')).toBe('2026-12-02');
    expect(nextOccurrence(rule, '2026-12-02')).toBeNull();
  });

  it('rejects bad input', () => {
    expect(() =>
      normaliseRecurrence({ frequency: 'DAILY', interval: 0 }, '2026-12-01'),
    ).toThrow();
    expect(() =>
      normaliseRecurrence(
        { frequency: 'DAILY', interval: 1, end_date: '2026-11-01' },
        '2026-12-01',
      ),
    ).toThrow();
  });
});
