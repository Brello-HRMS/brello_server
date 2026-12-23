import { IsOptional, IsEnum, IsUUID } from 'class-validator';
import { Status } from '../../../common/enums';
import { EmployeeStatus, WorkLocation } from '../enums/user.enum';
import { ListQueryDto } from '../../../common/dto/pagination.dto';

export class ListEmployeesDto extends ListQueryDto {
  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @IsOptional()
  @IsUUID()
  designationId?: string;

  @IsOptional()
  @IsEnum(Status)
  status?: Status;

  @IsOptional()
  @IsEnum(EmployeeStatus)
  employeeStatus?: EmployeeStatus;

  @IsOptional()
  @IsEnum(WorkLocation)
  workLocation?: WorkLocation;
}
