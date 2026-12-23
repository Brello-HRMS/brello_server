import { IsUUID, IsOptional, IsNotEmpty, IsBoolean } from 'class-validator';

export class MapDepartmentDesignationDto {
  @IsNotEmpty()
  @IsUUID()
  userId: string;

  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @IsOptional()
  @IsUUID()
  designationId?: string;

  /**
   * Move the user: replace an existing department/designation with the ones
   * sent. Without it only empty fields are filled (the original behaviour).
   */
  @IsOptional()
  @IsBoolean()
  overwrite?: boolean;
}
