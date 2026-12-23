import { z } from 'zod';
import {
  isoDateOrDatetimeSchema,
  uuidSchema,
} from '../../../common/schemas/common.schema';
import {
  BloodGroup,
  EmploymentType,
  Gender,
  MaritalStatus,
  TaxRegime,
  WorkLocation,
} from '../enums/user.enum';

export const birthdaysQuerySchema = z.object({
  month: z.coerce.number().int().min(1).max(12).optional(),
});

export type BirthdaysQueryInput = z.infer<typeof birthdaysQuerySchema>;

export const updateEmploymentDetailsSchema = z
  .object({
    firstName: z.string().trim().min(2).max(100).optional(),
    middleName: z.string().trim().min(2).max(100).optional(),
    lastName: z.string().trim().min(2).max(100).optional(),
    phone: z
      .string()
      .trim()
      .regex(/^\+?[1-9]\d{1,14}$/, 'Valid E.164 phone number required')
      .optional(),
    /** null clears the reporting manager */
    reportsTo: uuidSchema.nullable().optional(),
    departmentId: uuidSchema.optional(),
    designationId: uuidSchema.optional(),
    employeeId: z.string().trim().max(100).optional(),
    dob: isoDateOrDatetimeSchema.optional(),
    gender: z.nativeEnum(Gender).optional(),
    maritalStatus: z.nativeEnum(MaritalStatus).optional(),
    joiningDate: isoDateOrDatetimeSchema.optional(),
    employmentDate: isoDateOrDatetimeSchema.optional(),
    employmentType: z.nativeEnum(EmploymentType).optional(),
    workLocation: z.nativeEnum(WorkLocation).optional(),
    bloodGroup: z.nativeEnum(BloodGroup).optional(),
    noticePeriod: z.coerce.number().int().min(0).max(365).optional(),
    currentSalary: z.string().max(50).optional(),
    presentAddress: z.string().max(500).optional(),
    permanentAddress: z.string().max(500).optional(),
    probationPeriod: z.string().max(50).optional(),
    notes: z.string().max(2000).optional(),
    annualCtc: z.string().max(50).optional(),
    monthlyGross: z.string().max(50).optional(),
    allowances: z.string().max(50).optional(),
    bonus: z.string().max(50).optional(),
    totalCtc: z.string().max(50).optional(),
    taxRegime: z.nativeEnum(TaxRegime).optional(),
  })
  .strict();

export type UpdateEmploymentDetailsInput = z.infer<
  typeof updateEmploymentDetailsSchema
>;
