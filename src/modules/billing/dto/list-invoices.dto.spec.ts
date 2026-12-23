import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ListInvoicesDto } from './list-invoices.dto';
import { InvoiceStatus } from '../entities/invoice.entity';

// Mirrors the global ValidationPipe (transform + implicit conversion).
const parse = (query: Record<string, unknown>) =>
  plainToInstance(ListInvoicesDto, query, { enableImplicitConversion: true });

describe('ListInvoicesDto.invoice_status', () => {
  it('accepts a single status', async () => {
    const dto = parse({ invoice_status: 'Paid' });
    expect(dto.invoice_status).toEqual([InvoiceStatus.PAID]);
    expect(await validate(dto)).toHaveLength(0);
  });

  it('accepts a comma-separated list', async () => {
    const dto = parse({ invoice_status: 'Pending,Overdue, Failed' });
    expect(dto.invoice_status).toEqual([
      InvoiceStatus.PENDING,
      InvoiceStatus.OVERDUE,
      InvoiceStatus.FAILED,
    ]);
    expect(await validate(dto)).toHaveLength(0);
  });

  it('accepts a repeated param', async () => {
    const dto = parse({ invoice_status: ['Pending', 'Overdue'] });
    expect(dto.invoice_status).toEqual([
      InvoiceStatus.PENDING,
      InvoiceStatus.OVERDUE,
    ]);
    expect(await validate(dto)).toHaveLength(0);
  });

  it('rejects an unknown status', async () => {
    const dto = parse({ invoice_status: 'Pending,Bogus' });
    const errors = await validate(dto);
    expect(errors.map((e) => e.property)).toContain('invoice_status');
  });

  it('treats an empty value as no filter', async () => {
    const dto = parse({ invoice_status: '' });
    expect(dto.invoice_status).toBeUndefined();
    expect(await validate(dto)).toHaveLength(0);
  });
});
