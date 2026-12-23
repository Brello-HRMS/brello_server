import { IsString, IsOptional, IsUUID, Length, IsIn } from 'class-validator';
import { SUPPORTED_DATE_FORMATS } from '../../shared/utils/formatters';

export class UpdateLetterSettingsDto {
  @IsString()
  @IsOptional()
  @Length(1, 20)
  letter_prefix?: string;

  @IsUUID()
  @IsOptional()
  default_signatory_id?: string;

  @IsString()
  @IsOptional()
  @IsIn(SUPPORTED_DATE_FORMATS as unknown as string[], {
    message: `date_format must be one of: ${SUPPORTED_DATE_FORMATS.join(', ')}`,
  })
  date_format?: string;
}
