import {
  IsUUID,
  IsNumber,
  IsOptional,
  IsObject,
  IsArray,
  IsPositive,
  Min,
  Max,
} from 'class-validator';

export class DryRunDto {
  @IsUUID()
  template_id: string;

  @IsNumber()
  @IsPositive()
  ctc: number;

  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  component_ids?: string[];

  @IsOptional()
  @IsObject()
  overrides?: Record<string, any>;

  @IsOptional()
  @IsNumber()
  @Min(0)
  bonus?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  loan_emi?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(31)
  lwp_days?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  other_deductions?: number;
}
