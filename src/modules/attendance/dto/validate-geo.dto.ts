import { IsUUID, IsNotEmpty, IsNumber, Max, Min } from 'class-validator';

export class ValidateGeoDto {
  @IsUUID('4', { message: 'employee_id must be a valid UUID' })
  @IsNotEmpty({ message: 'employee_id is required' })
  employee_id: string;

  @IsNumber()
  @Min(-90)
  @Max(90)
  @IsNotEmpty({ message: 'latitude is required' })
  latitude: number;

  @IsNumber()
  @Min(-180)
  @Max(180)
  @IsNotEmpty({ message: 'longitude is required' })
  longitude: number;
}
