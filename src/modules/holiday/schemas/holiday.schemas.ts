import { z } from 'zod';
import { trimmedString } from '../../../common/schemas/common.schema';

export const cloneCalendarSchema = z.object({
  name: trimmedString(2, 100),
  year: z.coerce.number().int().min(2000).max(2100),
  set_active: z.boolean().optional(),
});

export type CloneCalendarInput = z.infer<typeof cloneCalendarSchema>;

export const monthViewQuerySchema = z.object({
  month: z.coerce.number().int().min(1).max(12),
  year: z.coerce.number().int().min(2000).max(2100),
});

export type MonthViewQueryInput = z.infer<typeof monthViewQuerySchema>;

export const employeeHolidaysQuerySchema = z.object({
  year: z.coerce.number().int().min(2000).max(2100).optional(),
});

export type EmployeeHolidaysQueryInput = z.infer<
  typeof employeeHolidaysQuerySchema
>;
