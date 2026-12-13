import {
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { FolderType } from '../enums/document.enum';

export class GenerateUploadUrlDto {
  @IsEnum(FolderType)
  @IsNotEmpty()
  folderType: FolderType;

  @IsUUID()
  @IsOptional()
  enterpriseId?: string;

  @IsUUID()
  @IsOptional()
  organizationId?: string;

  @IsUUID()
  @IsOptional()
  employeeId?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  originalName: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  mimeType: string;

  @IsNumber()
  @IsInt()
  @Min(1)
  @Max(50 * 1024 * 1024)
  size: number;
}
