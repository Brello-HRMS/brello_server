import { z } from 'zod';
import {
  hasValidDateRange,
  isoDateOrDatetimeSchema,
  uuidSchema,
} from '../../../common/schemas/common.schema';

export const orgAuditStatsQuerySchema = z
  .object({
    date_from: isoDateOrDatetimeSchema.optional(),
    date_to: isoDateOrDatetimeSchema.optional(),
  })
  .refine((data) => hasValidDateRange(data.date_from, data.date_to), {
    message: 'date_from must not be later than date_to',
  });

export type OrgAuditStatsQueryInput = z.infer<typeof orgAuditStatsQuerySchema>;

export const platformAuditFilterQuerySchema = z.object({
  organization_id: uuidSchema.optional(),
});

export type PlatformAuditFilterQueryInput = z.infer<
  typeof platformAuditFilterQuerySchema
>;

export const platformAuditStatsQuerySchema = z
  .object({
    organization_id: uuidSchema.optional(),
    date_from: isoDateOrDatetimeSchema.optional(),
    date_to: isoDateOrDatetimeSchema.optional(),
  })
  .refine((data) => hasValidDateRange(data.date_from, data.date_to), {
    message: 'date_from must not be later than date_to',
  });

export type PlatformAuditStatsQueryInput = z.infer<
  typeof platformAuditStatsQuerySchema
>;

export const platformEntityHistoryQuerySchema = z.object({
  organization_id: uuidSchema,
});

export type PlatformEntityHistoryQueryInput = z.infer<
  typeof platformEntityHistoryQuerySchema
>;
