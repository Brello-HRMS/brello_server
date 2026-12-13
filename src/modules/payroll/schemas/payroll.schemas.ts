import { z } from 'zod';
import { uuidSchema } from '../../../common/schemas/common.schema';

export const propagationPreviewQuerySchema = z.object({
  component_id: uuidSchema,
});

export type PropagationPreviewQueryInput = z.infer<
  typeof propagationPreviewQuerySchema
>;
