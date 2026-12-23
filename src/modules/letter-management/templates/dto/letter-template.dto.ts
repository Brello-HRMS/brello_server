import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsUUID,
  IsBoolean,
  IsArray,
  Length,
  ArrayMaxSize,
  IsEnum,
  IsIn,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { LetterTemplateType } from '../enums/template-type.enum';
import type { LetterBlockType } from '../../shared/interfaces/render-model.interface';

export class LetterBlockDto {
  @IsIn(['paragraph', 'bullet'])
  type: LetterBlockType;

  @IsString()
  text: string;
}

export class CreateLetterTemplateDto {
  @IsUUID()
  category_id: string;

  @IsString()
  @IsNotEmpty({ message: 'Template name is required' })
  @Length(2, 150)
  name: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsString()
  @IsOptional()
  heading?: string;

  @IsEnum(LetterTemplateType)
  @IsOptional()
  template_type?: LetterTemplateType;

  /**
   * Ordered body. When sent, it wins over paragraphs/bullet_list (which are
   * then derived from it). Older clients may keep sending only the legacy
   * arrays; blocks are then built as paragraphs followed by bullets.
   */
  @IsArray()
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => LetterBlockDto)
  @IsOptional()
  blocks?: LetterBlockDto[];

  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(30)
  @IsOptional()
  paragraphs?: string[];

  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(30)
  @IsOptional()
  bullet_list?: string[];

  @IsBoolean()
  @IsOptional()
  include_salary_table?: boolean;

  @IsUUID()
  @IsOptional()
  signatory_id?: string;
}

export class UpdateLetterTemplateDto {
  @IsUUID()
  @IsOptional()
  category_id?: string;

  @IsString()
  @IsOptional()
  @Length(2, 150)
  name?: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsString()
  @IsOptional()
  heading?: string;

  @IsEnum(LetterTemplateType)
  @IsOptional()
  template_type?: LetterTemplateType;

  /**
   * Ordered body. When sent, it wins over paragraphs/bullet_list (which are
   * then derived from it). Older clients may keep sending only the legacy
   * arrays; blocks are then built as paragraphs followed by bullets.
   */
  @IsArray()
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => LetterBlockDto)
  @IsOptional()
  blocks?: LetterBlockDto[];

  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(30)
  @IsOptional()
  paragraphs?: string[];

  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(30)
  @IsOptional()
  bullet_list?: string[];

  @IsBoolean()
  @IsOptional()
  include_salary_table?: boolean;

  @IsUUID()
  @IsOptional()
  signatory_id?: string;
}

export class PreviewLetterTemplateDto {
  @IsUUID()
  @IsOptional()
  employee_id?: string;
}
