import {
  IsString,
  IsOptional,
  IsUUID,
  IsNumber,
  IsInt,
  IsBoolean,
  IsArray,
  IsNotEmpty,
  Min,
  Max,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

class ApprovalChainItemDto {
  @IsString()
  @IsNotEmpty()
  role_name: string;

  @IsUUID()
  @IsOptional()
  role_id?: string;

  @IsNumber()
  @Min(0)
  @IsOptional()
  requires_at_ctc_above?: number;
}

class RequiredOnboardingDocumentDto {
  @IsString()
  @IsNotEmpty()
  name: string;

  @IsBoolean()
  is_required: boolean;

  @IsString()
  @IsOptional()
  description?: string;
}

export class UpdateOfferSettingsDto {
  @IsString()
  @IsOptional()
  offer_prefix?: string;

  @IsNumber()
  @IsOptional()
  @Min(1)
  offer_expiry_days?: number;

  @IsArray()
  @IsInt({ each: true })
  @Min(1, { each: true })
  @IsOptional()
  reminder_days_before_expiry?: number[];

  @IsUUID()
  @IsOptional()
  default_template_id?: string;

  @IsUUID()
  @IsOptional()
  default_signatory_id?: string;

  @IsBoolean()
  @IsOptional()
  allow_download?: boolean;

  @IsBoolean()
  @IsOptional()
  enable_request_changes?: boolean;

  @IsBoolean()
  @IsOptional()
  enable_digital_signature?: boolean;

  @IsBoolean()
  @IsOptional()
  auto_welcome_email?: boolean;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ApprovalChainItemDto)
  @IsOptional()
  approval_chain?: ApprovalChainItemDto[];

  @IsInt()
  @Min(0)
  @Max(3650)
  @IsOptional()
  default_probation_days?: number | null;

  @IsInt()
  @Min(0)
  @Max(3650)
  @IsOptional()
  default_notice_period_days?: number | null;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RequiredOnboardingDocumentDto)
  @IsOptional()
  required_onboarding_documents?: RequiredOnboardingDocumentDto[];
}
