import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  ConflictException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { ReimbursementRepository } from '../repositories/reimbursement.repository';
import { CreateReimbursementDto } from '../dto/create-reimbursement.dto';
import { UpdateReimbursementDto } from '../dto/update-reimbursement.dto';
import { EmployeeReimbursementQueryDto } from '../dto/employee-query.dto';
import { ReimbursementStatus } from '../enums/reimbursement.enum';
import { SearchIndexingService } from '../../global-search/services/search-indexing.service';
import { AuditContextService } from '../../audit/services/audit-context.service';
import { Document } from '../../document/entities/document.entity';
import { DocumentService } from '../../document/services/document.service';
import { NotificationService } from '../../notification/services/notification.service';
import { NotificationEventType } from '../../../common/enums/notification-event-type.enum';

@Injectable()
export class ReimbursementService {
  constructor(
    private readonly reimbursementRepository: ReimbursementRepository,
    private readonly searchIndexingService: SearchIndexingService,
    private readonly auditContext: AuditContextService,
    @InjectRepository(Document)
    private readonly documentRepo: Repository<Document>,
    @Optional()
    private readonly notificationService?: NotificationService,
    @Optional()
    private readonly documentService?: DocumentService,
  ) {}

  /**
   * Prevents attaching another tenant's/employee's document to a claim by
   * guessed/reused document id — every attachment must belong to the
   * submitting employee, in their own org.
   */
  private async assertDocumentsOwnedByEmployee(
    documentIds: string[],
    userId: string,
    orgId: string,
  ): Promise<void> {
    if (documentIds.length === 0) return;

    const documents = await this.documentRepo.findBy({ id: In(documentIds) });
    const foundIds = new Set(documents.map((d) => d.id));
    const missing = documentIds.filter((id) => !foundIds.has(id));
    if (missing.length > 0) {
      throw new BadRequestException(
        `Document(s) not found: ${missing.join(', ')}`,
      );
    }

    const unauthorized = documents.some(
      (d) => d.organization_id !== orgId || d.employee_id !== userId,
    );
    if (unauthorized) {
      throw new ForbiddenException(
        'One or more attachments do not belong to you.',
      );
    }
  }

  async create(
    userId: string,
    enterpriseId: string,
    orgId: string,
    dto: CreateReimbursementDto,
  ) {
    if (!dto.document_ids || dto.document_ids.length === 0) {
      throw new BadRequestException('At least one attachment is required.');
    }

    const amount = Number(dto.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException('Amount must be greater than zero.');
    }

    const expenseDate = new Date(dto.expense_date);
    if (isNaN(expenseDate.getTime())) {
      throw new BadRequestException('Invalid expense date.');
    }
    if (expenseDate > new Date()) {
      throw new BadRequestException('Expense date cannot be in the future.');
    }

    await this.assertDocumentsOwnedByEmployee(dto.document_ids, userId, orgId);

    const reimbursement =
      await this.reimbursementRepository.createWithAttachments(
        {
          employee_id: userId,
          enterprise_id: enterpriseId,
          organization_id: orgId,
          title: dto.title,
          expense_description: dto.expense_description,
          category: dto.category ?? null,
          expense_date: expenseDate,
          amount: dto.amount,
          created_by: userId,
        },
        dto.document_ids,
      );

    this.searchIndexingService.indexReimbursement(
      reimbursement,
      enterpriseId,
      orgId,
    );
    void this.notifyReimbursementSubmitted(userId, orgId, reimbursement);
    return reimbursement;
  }

  private async notifyReimbursementSubmitted(
    userId: string,
    organizationId: string,
    reimbursement: {
      id: string;
      title: string;
      amount: number;
      currency?: string;
      expense_date: Date;
      expense_description?: string;
    },
  ): Promise<void> {
    if (!this.notificationService) return;
    const emp = await this.notificationService.resolveUserInfo(userId);
    const empName = emp?.name ?? 'An employee';
    const amountLabel = `₹${Number(reimbursement.amount).toFixed(2)}`;
    const dateLabel = new Date(reimbursement.expense_date).toLocaleDateString(
      'en-GB',
      {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      },
    );

    await this.notificationService.notifyManagerAndOrgAdmins({
      employeeId: userId,
      organizationId,
      event_type: NotificationEventType.REIMBURSEMENT_SUBMITTED,
      title: `Reimbursement submitted by ${empName} (${amountLabel})`,
      message: `${empName} submitted an expense claim "${reimbursement.title}" for ${amountLabel} dated ${dateLabel}.`,
      metadata: {
        category: 'Reimbursement',
        details: [
          { label: 'Employee', value: empName },
          { label: 'Claim', value: reimbursement.title },
          { label: 'Amount', value: amountLabel },
          { label: 'Expense Date', value: dateLabel },
        ],
        highlightText: reimbursement.expense_description
          ? `Notes: ${reimbursement.expense_description}`
          : undefined,
        highlightTone: 'info',
        ctaLabel: 'Review Claims',
        ctaUrl: `${this.notificationService.getFrontendUrl()}/reimbursement`,
      },
    });
  }

  async findMine(
    userId: string,
    enterpriseId: string,
    orgId: string,
    query: EmployeeReimbursementQueryDto,
  ) {
    const [items, total] = await this.reimbursementRepository.findByEmployee(
      userId,
      enterpriseId,
      orgId,
      query,
    );

    const docIds = items.flatMap((item) =>
      (item.attachments ?? []).map((att) => att.document_id).filter(Boolean),
    );
    const docMap = new Map<string, Document>();
    if (docIds.length > 0 && this.documentRepo) {
      const docs = await this.documentRepo.find({ where: { id: In(docIds) } });
      for (const doc of docs) {
        docMap.set(doc.id, doc);
      }
    }

    const enrichedItems = items.map((item) => ({
      ...item,
      attachments: (item.attachments ?? []).map((att) => {
        const doc = docMap.get(att.document_id);
        return {
          ...att,
          original_name: doc?.original_name ?? null,
          mime_type: doc?.mime_type ?? null,
          url:
            doc && this.documentService
              ? this.documentService.buildViewUrl(doc)
              : null,
        };
      }),
    }));

    return {
      items: enrichedItems,
      pagination: {
        page: query.page ?? 1,
        limit: query.limit ?? 20,
        total,
      },
    };
  }

  async update(
    userId: string,
    id: string,
    dto: UpdateReimbursementDto,
    organizationId?: string,
  ) {
    const reimbursement = await this.reimbursementRepository.findById(id);

    if (
      !reimbursement ||
      (organizationId && reimbursement.organization_id !== organizationId)
    ) {
      throw new NotFoundException('Reimbursement not found.');
    }
    if (reimbursement.employee_id !== userId)
      throw new ForbiddenException('Access denied.');
    if (
      reimbursement.reimb_status !== ReimbursementStatus.PENDING ||
      reimbursement.is_paid
    ) {
      throw new ConflictException('Only pending reimbursements can be edited.');
    }
    if (reimbursement.version !== dto.version) {
      throw new ConflictException(
        'Version mismatch. Please refresh and try again.',
      );
    }
    this.auditContext.setPreValue(
      reimbursement as unknown as Record<string, unknown>,
    );

    const changes: any = {};
    if (dto.title !== undefined) {
      if (!dto.title.trim())
        throw new BadRequestException('Title cannot be empty.');
      changes.title = dto.title.trim();
    }
    if (dto.expense_description !== undefined)
      changes.expense_description = dto.expense_description;
    if (dto.category !== undefined) changes.category = dto.category ?? null;
    if (dto.expense_date) {
      const expDate = new Date(dto.expense_date);
      if (isNaN(expDate.getTime()))
        throw new BadRequestException('Invalid expense date.');
      if (expDate > new Date())
        throw new BadRequestException('Expense date cannot be in the future.');
      changes.expense_date = expDate;
    }
    if (dto.amount !== undefined) {
      const parsedAmount = Number(dto.amount);
      if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
        throw new BadRequestException('Amount must be greater than zero.');
      }
      changes.amount = parsedAmount;
    }

    await this.assertDocumentsOwnedByEmployee(
      dto.add_document_ids ?? [],
      userId,
      reimbursement.organization_id,
    );

    const updated = await this.reimbursementRepository.updateWithAttachments(
      reimbursement,
      changes,
      dto.add_document_ids ?? [],
      dto.remove_document_ids ?? [],
      userId,
    );
    this.searchIndexingService.indexReimbursement(
      updated,
      reimbursement.enterprise_id,
      reimbursement.organization_id,
    );
    return updated;
  }

  async remove(userId: string, id: string, organizationId?: string) {
    const reimbursement = await this.reimbursementRepository.findById(id);

    if (
      !reimbursement ||
      (organizationId && reimbursement.organization_id !== organizationId)
    ) {
      throw new NotFoundException('Reimbursement not found.');
    }
    if (reimbursement.employee_id !== userId)
      throw new ForbiddenException('Access denied.');
    if (
      reimbursement.reimb_status !== ReimbursementStatus.PENDING ||
      reimbursement.is_paid
    ) {
      throw new ConflictException(
        'Only pending reimbursements can be deleted.',
      );
    }

    this.auditContext.setPreValue(
      reimbursement as unknown as Record<string, unknown>,
    );
    await this.reimbursementRepository.softDelete(reimbursement, userId);
    this.searchIndexingService.removeReimbursement(
      id,
      reimbursement.enterprise_id,
    );
    return { success: true };
  }
}
