const MONTHS_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

const MONTHS_LONG = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** Every date pattern the letter/offer settings screens offer. */
export const SUPPORTED_DATE_FORMATS = [
  'DD MMM YYYY',
  'DD/MM/YYYY',
  'MMMM D, YYYY',
  'YYYY-MM-DD',
] as const;

export type SupportedDateFormat = (typeof SUPPORTED_DATE_FORMATS)[number];

export const DEFAULT_DATE_FORMAT: SupportedDateFormat = 'DD MMM YYYY';

export function isSupportedDateFormat(
  pattern: string | null | undefined,
): pattern is SupportedDateFormat {
  return (SUPPORTED_DATE_FORMATS as readonly string[]).includes(pattern ?? '');
}

/**
 * Parses a date value without shifting a plain `YYYY-MM-DD` date across a
 * timezone boundary (Postgres `date` columns arrive as that string, and
 * `new Date('2026-01-05')` is UTC midnight — which is 4 Jan in negative
 * offsets).
 */
function toDate(value: Date | string): Date {
  if (typeof value === 'string') {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return new Date(value);
  }
  return value;
}

/**
 * Formats a date with one of the SUPPORTED_DATE_FORMATS. Unknown patterns
 * fall back to the default (DD MMM YYYY) rather than printing garbage.
 */
export function formatDate(
  value: Date | string | null | undefined,
  pattern: string | null | undefined = DEFAULT_DATE_FORMAT,
): string {
  if (!value) return '';
  const date = toDate(value);
  if (Number.isNaN(date.getTime())) return '';

  const d = date.getDate();
  const dd = String(d).padStart(2, '0');
  const m = date.getMonth();
  const mm = String(m + 1).padStart(2, '0');
  const yyyy = String(date.getFullYear());

  switch (isSupportedDateFormat(pattern) ? pattern : DEFAULT_DATE_FORMAT) {
    case 'DD/MM/YYYY':
      return `${dd}/${mm}/${yyyy}`;
    case 'MMMM D, YYYY':
      return `${MONTHS_LONG[m]} ${d}, ${yyyy}`;
    case 'YYYY-MM-DD':
      return `${yyyy}-${mm}-${dd}`;
    case 'DD MMM YYYY':
    default:
      return `${dd} ${MONTHS_SHORT[m]} ${yyyy}`;
  }
}

export function formatCurrency(
  value: number | string | null | undefined,
): string {
  if (value === null || value === undefined || value === '') return '';
  const amount = typeof value === 'string' ? Number(value) : value;
  if (Number.isNaN(amount)) return '';
  return `₹${amount.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
}
