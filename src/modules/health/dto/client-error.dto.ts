import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

/** A browser error reported by the web or admin app. */
export class ClientErrorDto {
  @IsIn(['webapp', 'admin'])
  app: 'webapp' | 'admin';

  @IsString()
  @MaxLength(2000)
  message: string;

  @IsOptional()
  @IsString()
  @MaxLength(8000)
  stack?: string;

  /** Page path where it happened (no query string). */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  url?: string;

  /** Build or version of the app. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  release?: string;

  /** Request id of a failed API call, when the error came from one. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  requestId?: string;
}
