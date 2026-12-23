import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In, Between, FindOptionsWhere, LessThan } from 'typeorm';
import { Invoice, InvoiceStatus } from '../entities/invoice.entity';
import { Status } from 'src/common/enums';

export const OPEN_INVOICE_STATUSES = [
  InvoiceStatus.PENDING,
  InvoiceStatus.FAILED,
  InvoiceStatus.OVERDUE,
];

@Injectable()
export class InvoiceRepository {
  constructor(
    @InjectRepository(Invoice)
    private readonly repository: Repository<Invoice>,
  ) {}

  create(data: Partial<Invoice>): Invoice {
    return this.repository.create(data);
  }

  save(invoice: Invoice): Promise<Invoice> {
    return this.repository.save(invoice);
  }

  findOneById(id: string, organizationId: string): Promise<Invoice | null> {
    return this.repository.findOne({
      where: { id, organization_id: organizationId, status: Status.ACTIVE },
      relations: ['line_items'],
    });
  }

  findCurrentForOrg(organizationId: string): Promise<Invoice | null> {
    return this.repository.findOne({
      where: {
        organization_id: organizationId,
        status: Status.ACTIVE,
        invoice_status: In(OPEN_INVOICE_STATUSES),
      },
      relations: ['line_items'],
      order: { invoice_date: 'DESC' },
    });
  }

  findOpenForOrg(organizationId: string): Promise<Invoice[]> {
    return this.repository.find({
      where: {
        organization_id: organizationId,
        status: Status.ACTIVE,
        invoice_status: In(OPEN_INVOICE_STATUSES),
      },
      relations: ['line_items'],
      order: { invoice_date: 'DESC' },
    });
  }

  findOpenForSubscriptionAndPeriod(
    subscriptionId: string,
    periodStart: Date,
  ): Promise<Invoice | null> {
    return this.repository.findOne({
      where: {
        subscription_id: subscriptionId,
        billing_period_start: periodStart,
        status: Status.ACTIVE,
        invoice_status: In([
          InvoiceStatus.PENDING,
          InvoiceStatus.OVERDUE,
          InvoiceStatus.PAID,
        ]),
      },
      relations: ['line_items'],
    });
  }

  async cancelOpenForOrg(
    organizationId: string,
    excludeInvoiceId?: string,
  ): Promise<Invoice[]> {
    const open = await this.findOpenForOrg(organizationId);
    const toCancel = open.filter((inv) => inv.id !== excludeInvoiceId);
    for (const inv of toCancel) {
      inv.invoice_status = InvoiceStatus.CANCELLED;
      await this.repository.save(inv);
    }
    return toCancel;
  }

  async findPendingPastDue(now: Date): Promise<Invoice[]> {
    return this.repository.find({
      where: {
        status: Status.ACTIVE,
        invoice_status: InvoiceStatus.PENDING,
        due_date: LessThan(now),
      },
      relations: ['line_items'],
    });
  }

  async findAllForOrg(
    organizationId: string,
    opts: {
      invoice_status?: InvoiceStatus[];
      from?: Date;
      to?: Date;
      page: number;
      limit: number;
    },
  ): Promise<{ data: Invoice[]; total: number }> {
    const where: FindOptionsWhere<Invoice> = {
      organization_id: organizationId,
      status: Status.ACTIVE,
    };
    if (opts.invoice_status?.length) {
      where.invoice_status =
        opts.invoice_status.length === 1
          ? opts.invoice_status[0]
          : In(opts.invoice_status);
    }
    if (opts.from && opts.to) where.invoice_date = Between(opts.from, opts.to);

    const [data, total] = await this.repository.findAndCount({
      where,
      order: { invoice_date: 'DESC' },
      skip: (opts.page - 1) * opts.limit,
      take: opts.limit,
    });
    return { data, total };
  }

  async nextSequenceForMonth(yyyymm: string): Promise<number> {
    const prefix = `BRL-${yyyymm}-`;
    const rows = await this.repository
      .createQueryBuilder('inv')
      .select('inv.invoice_number', 'invoice_number')
      .where('inv.invoice_number LIKE :prefix', { prefix: `${prefix}%` })
      .getRawMany<{ invoice_number: string }>();

    let maxSeq = 0;
    for (const r of rows) {
      const suffix = r.invoice_number.slice(prefix.length);
      const parsed = Number.parseInt(suffix, 10);
      if (Number.isFinite(parsed) && parsed > maxSeq) {
        maxSeq = parsed;
      }
    }
    return maxSeq + 1;
  }
}
