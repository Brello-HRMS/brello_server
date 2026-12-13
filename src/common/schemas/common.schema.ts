import { z } from 'zod';

export const uuidSchema = z.string().uuid('Must be a valid UUID');

export const trimmedString = (min = 1, max = 255) =>
  z.string().trim().min(min).max(max);

export const optionalTrimmedString = (max = 500) =>
  z.string().trim().max(max).optional();

export const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format');

export const isoDateOrDatetimeSchema = z
  .string()
  .refine((val) => !Number.isNaN(Date.parse(val)), 'Invalid date string');

export const hhmmTimeSchema = z
  .string()
  .regex(
    /^([01]\d|2[0-3]):[0-5]\d$/,
    'Time must be in valid HH:MM (00:00–23:59) format',
  );

export const boundedPaginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export function hasValidDateRange(from?: string, to?: string): boolean {
  if (!from || !to) return true;
  return new Date(from).getTime() <= new Date(to).getTime();
}
