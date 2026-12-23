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

/**
 * Either start_time + end_time (a timed entry) or hours (an hours-only entry)
 * must be given. When both are sent the times win.
 */
export class CreateTimesheetDto {
  @IsUUID()
  @IsNotEmpty()
  project_id: string;

  /** ISO 8601 date string: YYYY-MM-DD */
  @IsDateString()
  @IsNotEmpty()
  entry_date: string;

  /** 24-hour time string: HH:MM */
  @IsOptional()
  @IsString()
  @Matches(TIME_PATTERN, { message: `start_time ${TIME_PATTERN_MESSAGE}` })
  start_time?: string;

  /** 24-hour time string: HH:MM — must be greater than start_time */
  @IsOptional()
  @IsString()
  @Matches(TIME_PATTERN, { message: `end_time ${TIME_PATTERN_MESSAGE}` })
  end_time?: string;

  /** Duration in hours (e.g. 2.5) for an entry without start and end times. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.01)
  @Max(24)
  hours?: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  task_description: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}
