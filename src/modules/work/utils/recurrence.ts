/**
 * Recurring-task schedule maths. All dates are ISO calendar days (YYYY-MM-DD)
 * interpreted in UTC, matching how WORK stores due dates.
 */

export type WorkRecurrenceFrequency = 'DAILY' | 'WEEKLY' | 'MONTHLY';

export interface WorkRecurrence {
  frequency: WorkRecurrenceFrequency;
  /** Every N days / weeks / months (1 or more). */
  interval: number;
  /** WEEKLY only: days of the week, 0 = Sunday … 6 = Saturday. */
  weekdays?: number[];
  /** Day the series is measured from (the first occurrence). */
  anchor_date: string;
  /** Last day a copy may be due; null or absent repeats forever. */
  end_date?: string | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const toMs = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const toIso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export const addDaysIso = (iso: string, days: number) =>
  toIso(toMs(iso) + days * DAY_MS);

export const daysBetweenIso = (from: string, to: string) =>
  Math.round((toMs(to) - toMs(from)) / DAY_MS);

const weekdayOf = (iso: string) => new Date(toMs(iso)).getUTCDay();

/** Monday-based start of the week containing `iso`. */
const weekStart = (iso: string) => {
  const dow = weekdayOf(iso);
  return addDaysIso(iso, -((dow + 6) % 7));
};

const daysInMonth = (year: number, monthIndex: number) =>
  new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();

/** The day `monthsAhead` months after the anchor, clamped to the month's end. */
const monthlyOccurrence = (anchor: string, monthsAhead: number) => {
  const d = new Date(toMs(anchor));
  const day = d.getUTCDate();
  const target = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + monthsAhead, 1),
  );
  const clamped = Math.min(
    day,
    daysInMonth(target.getUTCFullYear(), target.getUTCMonth()),
  );
  return toIso(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), clamped),
  );
};

/** Normalises user input; throws a readable message when it can't be used. */
export const normaliseRecurrence = (
  input: Omit<WorkRecurrence, 'anchor_date'> & { anchor_date?: string },
  fallbackAnchor: string,
): WorkRecurrence => {
  const interval = Math.floor(Number(input.interval ?? 1));
  if (!Number.isFinite(interval) || interval < 1 || interval > 365) {
    throw new Error('Repeat interval must be between 1 and 365.');
  }
  const anchor = input.anchor_date ?? fallbackAnchor;
  const rule: WorkRecurrence = {
    frequency: input.frequency,
    interval,
    anchor_date: anchor,
    end_date: input.end_date ?? null,
  };
  if (input.frequency === 'WEEKLY') {
    const days = [...new Set(input.weekdays ?? [])]
      .map(Number)
      .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
      .sort((a, b) => a - b);
    rule.weekdays = days.length ? days : [weekdayOf(anchor)];
  }
  if (rule.end_date && rule.end_date < anchor) {
    throw new Error('The repeat end date is before the first occurrence.');
  }
  return rule;
};

/**
 * First occurrence strictly after `after`, or null when the series has ended.
 * The anchor itself is the first occurrence (the original task).
 */
export const nextOccurrence = (
  rule: WorkRecurrence,
  after: string,
): string | null => {
  const anchor = rule.anchor_date;
  const interval = Math.max(1, rule.interval);
  let candidate: string | null = null;

  if (rule.frequency === 'DAILY') {
    const gap = Math.max(0, daysBetweenIso(anchor, after));
    const steps = Math.floor(gap / interval) + 1;
    candidate = addDaysIso(anchor, steps * interval);
    if (after < anchor) candidate = anchor;
  } else if (rule.frequency === 'WEEKLY') {
    const weekdays = rule.weekdays?.length
      ? rule.weekdays
      : [weekdayOf(anchor)];
    const anchorWeek = weekStart(anchor);
    // Look ahead far enough to cover the longest gap between active weeks.
    const limit = 7 * interval + 7;
    let day = addDaysIso(after < anchor ? addDaysIso(anchor, -1) : after, 1);
    for (let i = 0; i < limit; i++, day = addDaysIso(day, 1)) {
      if (day < anchor) continue;
      const weeks = daysBetweenIso(anchorWeek, weekStart(day)) / 7;
      if (weeks % interval === 0 && weekdays.includes(weekdayOf(day))) {
        candidate = day;
        break;
      }
    }
  } else {
    if (after < anchor) {
      candidate = anchor;
    } else {
      for (let k = interval; ; k += interval) {
        const occ = monthlyOccurrence(anchor, k);
        if (occ > after) {
          candidate = occ;
          break;
        }
      }
    }
  }

  if (!candidate) return null;
  if (rule.end_date && candidate > rule.end_date) return null;
  return candidate;
};
