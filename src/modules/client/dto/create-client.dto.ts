import {
  IsString,
  IsEmail,
  IsNotEmpty,
  IsEnum,
  IsOptional,
  ValidateIf,
} from 'class-validator';
import { Status } from '../../../common/enums';

export class CreateClientDto {
  @IsNotEmpty()
  @IsString()
  name: string;

  // Contact person and address are optional ('' clears them on update).
  @IsOptional()
  @IsString()
  poc_name?: string;

  @IsOptional()
  @ValidateIf((o: CreateClientDto) => !!o.poc_email)
  @IsEmail()
  poc_email?: string;

  @IsOptional()
  @IsString()
  poc_phone?: string;

  @IsOptional()
  @IsString()
  address?: string;

  @IsNotEmpty()
  @IsEnum(Status)
  status: Status;

  @IsOptional()
  @IsString()
  logo?: string;
}
