import { z } from 'zod';
import { uuidSchema } from '../../../common/schemas/common.schema';

export const assignAppsSchema = z.object({
  appIds: z.array(uuidSchema).max(100),
});

export type AssignAppsInput = z.infer<typeof assignAppsSchema>;

export const listPlansQuerySchema = z.object({
  enterprise_id: uuidSchema.optional(),
});

export type ListPlansQueryInput = z.infer<typeof listPlansQuerySchema>;
