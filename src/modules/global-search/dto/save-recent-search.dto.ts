import { IsOptional, IsString, MaxLength } from 'class-validator';

export class SaveRecentSearchDto {
  @IsString()
  @IsOptional()
  @MaxLength(200)
  query?: string;

  @IsString()
  @IsOptional()
  @MaxLength(128)
  entity_id?: string;

  @IsString()
  @IsOptional()
  @MaxLength(64)
  entity_type?: string;

  @IsString()
  @IsOptional()
  @MaxLength(255)
  title?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  route?: string;
}
