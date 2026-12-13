import { z } from 'zod';

export const preCheckQuerySchema = z.object({
  latitude: z.coerce.number().min(-90).max(90).optional(),
  longitude: z.coerce.number().min(-180).max(180).optional(),
});

export type PreCheckQueryInput = z.infer<typeof preCheckQuerySchema>;
