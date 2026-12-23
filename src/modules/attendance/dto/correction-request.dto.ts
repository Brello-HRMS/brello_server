import {
  IsDateString,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';
import { CorrectionStatus } from '../enums/correction-status.enum';
import { CorrectionType } from '../enums/correction-type.enum';

/**
 * Two shapes are accepted (backward compatible):
 *
 * 1. Auto-checkout dispute (original): `attendance_session_id` +
 *    `requested_check_out_at` (+ optional `correction_type: AUTO_CHECKOUT`).
 * 2. Fix any past day: `correction_type` (MISSED_CHECK_IN | MISSED_CHECK_OUT |
 *    WRONG_TIME | ABSENT) + `date` + `requested_check_in_at` and/or
 *    `requested_check_out_at`.
 */
export class SubmitCorrectionDto {
  @IsOptional()
  @IsEnum(CorrectionType)
  correction_type?: CorrectionType;

  @ValidateIf(
    (o: SubmitCorrectionDto) =>
      !o.correction_type || o.correction_type === CorrectionType.AUTO_CHECKOUT,
  )
  @IsUUID()
  attendance_session_id?: string;

  /** The day being fixed (YYYY-MM-DD). Required for day fixes. */
  @ValidateIf(
    (o: SubmitCorrectionDto) =>
      !!o.correction_type && o.correction_type !== CorrectionType.AUTO_CHECKOUT,
  )
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'date must be YYYY-MM-DD' })
  date?: string;

  /** The check-in time the employee asserts actually happened (ISO 8601). */
  @IsOptional()
  @IsDateString()
  requested_check_in_at?: string;

  /** The checkout time the employee asserts actually happened (ISO 8601). */
  @ValidateIf(
    (o: SubmitCorrectionDto) =>
      !o.correction_type ||
      o.correction_type === CorrectionType.AUTO_CHECKOUT ||
      o.requested_check_out_at !== undefined,
  )
  @IsDateString()
  requested_check_out_at?: string;

  @IsString()
  @MinLength(10, {
    message: 'Please provide a reason of at least 10 characters.',
  })
  employee_reason: string;
}

export class RejectCorrectionDto {
  @IsOptional()
  @IsString()
  reviewer_notes?: string;
}

export class CorrectionListQueryDto {
  @IsOptional()
  @IsEnum(CorrectionStatus)
  approval_status?: CorrectionStatus;

  @IsOptional()
  @IsUUID()
  employee_id?: string;

  @IsOptional()
  @IsDateString()
  from_date?: string;

  @IsOptional()
  @IsDateString()
  to_date?: string;

  @IsOptional()
  @Type(() => Number)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  limit?: number = 20;
}
