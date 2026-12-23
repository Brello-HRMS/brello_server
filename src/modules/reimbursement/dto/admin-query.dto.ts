import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { Transform } from 'class-transformer';
import { EmployeeReimbursementQueryDto } from './employee-query.dto';

export class AdminReimbursementQueryDto extends EmployeeReimbursementQueryDto {
  @IsOptional()
  @IsUUID()
  employee_id?: string;

  /** Matches claim title, employee name or employee code (all pages). */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(100)
  search?: string;
}
