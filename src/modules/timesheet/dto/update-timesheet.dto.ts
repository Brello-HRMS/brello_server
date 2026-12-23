import {
  IsDateString,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const TIME_PATTERN_MESSAGE = 'must be in HH:MM format (e.g. "09:00")';

export class UpdateTimesheetDto {
  @IsOptional()
  @IsUUID()
  project_id?: string;

  @IsOptional()
  @IsDateString()
  entry_date?: string;

  @IsOptional()
  @IsString()
  @Matches(TIME_PATTERN, { message: `start_time ${TIME_PATTERN_MESSAGE}` })
  start_time?: string;

  @IsOptional()
  @IsString()
  @Matches(TIME_PATTERN, { message: `end_time ${TIME_PATTERN_MESSAGE}` })
  end_time?: string;

  /**
   * Duration in hours. Sent without start_time/end_time it turns the entry
   * into an hours-only entry (its times are cleared).
   */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.01)
  @Max(24)
  hours?: number;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  task_description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}
