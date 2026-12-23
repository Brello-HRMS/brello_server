import { z } from 'zod';
import {
  boundedPaginationSchema,
  hasValidDateRange,
  isoDateSchema,
  uuidSchema,
} from '../../../common/schemas/common.schema';
import { TimesheetSubmissionStatus } from '../enums/timesheet-submission-status.enum';

export const submitTimesheetSchema = z
  .object({
    ids: z.array(uuidSchema).min(1).max(200).optional(),
    from_date: isoDateSchema.optional(),
    to_date: isoDateSchema.optional(),
  })
  .refine(
    (data) =>
      Boolean(data.ids?.length) ||
      (Boolean(data.from_date) && Boolean(data.to_date)),
    {
      message: 'Provide either ids or both from_date and to_date',
    },
  )
  .refine((data) => hasValidDateRange(data.from_date, data.to_date), {
    message: 'from_date must not be later than to_date',
  });

export type SubmitTimesheetInput = z.infer<typeof submitTimesheetSchema>;

export const adminTimesheetQuerySchema = boundedPaginationSchema
  .extend({
    status: z
      .union([z.nativeEnum(TimesheetSubmissionStatus), z.literal('ALL')])
      .optional(),
    user_id: uuidSchema.optional(),
    project_id: uuidSchema.optional(),
    from_date: isoDateSchema.optional(),
    to_date: isoDateSchema.optional(),
  })
  .refine((data) => hasValidDateRange(data.from_date, data.to_date), {
    message: 'from_date must not be later than to_date',
  });

export type AdminTimesheetQueryInput = z.infer<
  typeof adminTimesheetQuerySchema
>;

export const rejectTimesheetSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

export type RejectTimesheetInput = z.infer<typeof rejectTimesheetSchema>;

/** Approve many entries in one call (POST /timesheet/bulk-approve). */
export const bulkApproveTimesheetSchema = z.object({
  ids: z.array(uuidSchema).min(1).max(200),
});

export type BulkApproveTimesheetInput = z.infer<
  typeof bulkApproveTimesheetSchema
>;

/** Reject many entries with one reason (POST /timesheet/bulk-reject). */
export const bulkRejectTimesheetSchema = z.object({
  ids: z.array(uuidSchema).min(1).max(200),
  reason: z.string().trim().max(500).optional(),
});

export type BulkRejectTimesheetInput = z.infer<
  typeof bulkRejectTimesheetSchema
>;
