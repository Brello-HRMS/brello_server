import { z } from 'zod';
import { Status } from '../../../../common/enums';
import {
  optionalTrimmedString,
  uuidSchema,
} from '../../../../common/schemas/common.schema';
import { TemplateStatus } from '../../templates/enums/template-status.enum';
import { LetterTemplateType } from '../../templates/enums/template-type.enum';

export const listLetterTemplatesQuerySchema = z.object({
  category_id: uuidSchema.optional(),
  status: z.nativeEnum(TemplateStatus).optional(),
  type: z.nativeEnum(LetterTemplateType).optional(),
  search: optionalTrimmedString(200),
});

export type ListLetterTemplatesQueryInput = z.infer<
  typeof listLetterTemplatesQuerySchema
>;

export const listSignatoriesQuerySchema = z.object({
  status: z.nativeEnum(Status).optional(),
  search: optionalTrimmedString(200),
});

export type ListSignatoriesQueryInput = z.infer<
  typeof listSignatoriesQuerySchema
>;

export const listLetterCategoriesQuerySchema = z.object({
  search: optionalTrimmedString(200),
});

export type ListLetterCategoriesQueryInput = z.infer<
  typeof listLetterCategoriesQuerySchema
>;
