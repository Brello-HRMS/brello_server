import {
  IsEnum,
  IsOptional,
  IsDateString,
  IsInt,
  Min,
  Max,
  ArrayMaxSize,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { InvoiceStatus } from '../entities/invoice.entity';

/**
 * Accepts one status or several, as a comma-separated value
 * (`invoice_status=Pending,Overdue`) or a repeated param
 * (`invoice_status=Pending&invoice_status=Overdue`).
 */
const toStatusList = ({ value }: { value: unknown }): unknown => {
  if (value === undefined || value === null || value === '') return undefined;
  const raw = Array.isArray(value) ? value : [value];
  const list = raw
    .flatMap((v) => String(v).split(','))
    .map((v) => v.trim())
    .filter(Boolean);
  return list.length ? Array.from(new Set(list)) : undefined;
};

export class ListInvoicesDto {
  @IsOptional()
  @Transform(toStatusList)
  @IsEnum(InvoiceStatus, { each: true })
  @ArrayMaxSize(Object.keys(InvoiceStatus).length)
  invoice_status?: InvoiceStatus[];

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}
