import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { IssuedLetterRepository } from '../repositories/issued-letter.repository';
import { IssuedLetter } from '../entities/issued-letter.entity';
import { IssuedLetterDeliveryStatus } from '../enums/issued-letter-delivery-status.enum';
import { LetterTemplateRepository } from '../../templates/repositories/letter-template.repository';
import { VariableResolverService } from '../../shared/services/variable-resolver.service';
import { RenderModelBuilderService } from '../../shared/services/render-model-builder.service';
import { PdfBuilderService } from '../../shared/services/pdf-builder.service';
import { NumberingService } from '../../shared/services/numbering.service';
import { DocumentService } from '../../../document/services/document.service';
import { FolderType } from '../../../document/enums/document.enum';
import { NotificationService } from '../../../notification/services/notification.service';
import { NotificationType } from '../../../../common/enums/notification-type.enum';
import { NotificationEventType } from '../../../../common/enums/notification-event-type.enum';
import { AUDIT_SERVICE_TOKEN } from '../../../audit/interfaces/audit-service.interface';
import type { IAuditService } from '../../../audit/interfaces/audit-service.interface';
import { AuditLogModule } from '../../../audit/enums/audit-log-module.enum';
import { AuditAction } from '../../../audit/enums/audit-action.enum';
import { EmployeeService } from '../../../user/services/employee.service';
import type { LoggedInUser } from '../../../auth/interfaces/logged-in-user.interface';
import {
  GenerateIssuedLetterDto,
  ResolveIssuedLetterDto,
  IssuedLetterFiltersDto,
} from '../dto/issued-letter.dto';

const IDEMPOTENCY_WINDOW_MS = 5 * 60 * 1000;

@Injectable()
export class IssuedLetterService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly issuedLetterRepository: IssuedLetterRepository,
    private readonly templateRepository: LetterTemplateRepository,
    private readonly variableResolver: VariableResolverService,
    private readonly renderModelBuilder: RenderModelBuilderService,
    private readonly pdfBuilder: PdfBuilderService,
    private readonly numberingService: NumberingService,
    private readonly documentService: DocumentService,
    private readonly notificationService: NotificationService,
    private readonly employeeService: EmployeeService,
    @Inject(AUDIT_SERVICE_TOKEN) private readonly auditService: IAuditService,
  ) {}

  async searchEmployees(user: LoggedInUser) {
    return this.employeeService.getDropdown(user);
  }

  /** Dry-run: resolves variables + builds the render model. No writes, no number reservation. */
  async resolve(user: LoggedInUser, dto: ResolveIssuedLetterDto) {
    const template = await this.templateRepository.findPublishedByOrg(
      dto.template_id,
      user.organizationId,
    );
    if (!template) {
      throw new NotFoundException('Template not found or not published');
    }

    const { values, missing } = await this.variableResolver.resolve(
      user,
      dto.employee_id,
    );
    const salaryTable = template.include_salary_table
      ? await this.variableResolver.getSalaryTable(dto.employee_id)
      : null;
    const signatory = await this.variableResolver.getSignatory(
      user.organizationId,
      template.signatory_id,
    );

    const preview = this.renderModelBuilder.build(
      template,
      values,
      salaryTable,
      signatory,
    );

    return { values, missing, preview };
  }

  async generate(
    user: LoggedInUser,
    dto: GenerateIssuedLetterDto,
    idempotencyKey?: string,
  ): Promise<{ letterId: string; letterNumber: string; downloadUrl: string }> {
    if (idempotencyKey) {
      const existing = await this.issuedLetterRepository.findByIdempotencyKey(
        user.organizationId,
        idempotencyKey,
      );
      if (
        existing &&
        Date.now() - existing.created_at.getTime() < IDEMPOTENCY_WINDOW_MS
      ) {
        return this.toGenerateResponse(user, existing);
      }
    }

    const template = await this.templateRepository.findPublishedByOrg(
      dto.template_id,
      user.organizationId,
    );
    if (!template) {
      throw new NotFoundException('Template not found or not published');
    }

    const { values, missing } = await this.variableResolver.resolve(
      user,
      dto.employee_id,
    );
    const merged = { ...values, ...(dto.manual_values ?? {}) };
    const stillMissing = missing.filter((key) => !merged[key]?.trim());
    if (stillMissing.length > 0) {
      throw new BadRequestException(
        `Missing required variable(s): ${stillMissing.join(', ')}`,
      );
    }

    const salaryTable = template.include_salary_table
      ? await this.variableResolver.getSalaryTable(dto.employee_id)
      : null;
    const signatory = await this.variableResolver.getSignatory(
      user.organizationId,
      template.signatory_id,
    );

    const issuedLetter = await this.dataSource.transaction(async (manager) => {
      const letterNumber = await this.numberingService.reserveNumber(
        user,
        manager,
      );
      merged.letter_number = letterNumber;

      const renderModel = this.renderModelBuilder.build(
        template,
        merged,
        salaryTable,
        signatory,
      );
      const pdfBuffer = await this.pdfBuilder.build(renderModel);

      // Upload happens inside this transaction for simplicity; if the final
      // insert below fails, the uploaded PDF is orphaned in storage (harmless
      // clutter, not a correctness issue — the DB row is what defines whether
      // a letter was legally issued).
      const document = await this.documentService.uploadDocument(
        user,
        {
          buffer: pdfBuffer,
          originalname: `${letterNumber}.pdf`,
          mimetype: 'application/pdf',
          size: pdfBuffer.length,
        },
        FolderType.LETTER_DOCUMENT,
        dto.employee_id,
      );

      return this.issuedLetterRepository.createWithManager(
        {
          organization_id: user.organizationId,
          enterprise_id: user.enterpriseId,
          employee_id: dto.employee_id,
          template_id: template.id,
          template_version: template.version,
          category_id: template.category_id,
          letter_number: letterNumber,
          title: template.name,
          variable_snapshot: merged,
          heading_snapshot: renderModel.heading,
          paragraphs_snapshot: renderModel.paragraphs,
          bullets_snapshot: renderModel.bulletList,
          blocks_snapshot: renderModel.blocks,
          salary_snapshot: renderModel.salaryTable,
          signatory_snapshot: renderModel.signatory,
          pdf_document_id: document.id,
          generated_by: user.userId,
          generated_at: new Date(),
          idempotency_key: idempotencyKey ?? null,
        },
        manager,
      );
    });

    const response = await this.toGenerateResponse(user, issuedLetter);

    // Fire-and-forget — never let notification failures affect the response.
    const letterUrl = `${this.notificationService.getFrontendUrl?.() ?? 'http://localhost:5173'}/employee-letters`;
    this.notificationService
      .broadcastAllChannels({
        user_id: dto.employee_id,
        organization_id: user.organizationId,
        event_type: NotificationEventType.LETTER_ISSUED,
        title: `${template.name} Issued (${issuedLetter.letter_number})`,
        message: `Your ${template.name} (${issuedLetter.letter_number}) has been issued. Please download, review, and acknowledge receipt in Brello.`,
        attachments: response.downloadUrl
          ? [
              {
                filename: `${issuedLetter.letter_number}.pdf`,
                url: response.downloadUrl,
              },
            ]
          : undefined,
        metadata: {
          category: 'HR Letter',
          letterId: issuedLetter.id,
          letterNumber: issuedLetter.letter_number,
          details: [
            { label: 'Letter', value: template.name },
            { label: 'Letter No.', value: issuedLetter.letter_number },
          ],
          ctaLabel: 'View & Acknowledge Letter',
          ctaUrl: letterUrl,
        },
      })
      .catch(() => {});

    void this.auditService.log({
      actor_id: user.userId,
      enterprise_id: user.enterpriseId,
      organization_id: user.organizationId,
      is_platform_admin: user.isPlatformAdmin,
      module: AuditLogModule.LETTER_MANAGEMENT,
      action: AuditAction.GENERATE,
      entity_type: 'issued_letter',
      entity_id: issuedLetter.id,
      entity_display_name: issuedLetter.letter_number,
      new_value: {
        employee_id: dto.employee_id,
        template_id: template.id,
        category_id: template.category_id,
        letter_number: issuedLetter.letter_number,
      },
    });

    return response;
  }

  private async toGenerateResponse(user: LoggedInUser, letter: IssuedLetter) {
    const { url } = await this.documentService.getSignedUrl(
      letter.pdf_document_id,
      user,
    );
    return {
      letterId: letter.id,
      letterNumber: letter.letter_number,
      downloadUrl: url,
    };
  }

  async findAll(
    user: LoggedInUser,
    filters?: IssuedLetterFiltersDto,
  ): Promise<IssuedLetter[]> {
    return this.issuedLetterRepository.findByOrgWithFilters(
      user.organizationId,
      filters,
    );
  }

  async findOne(user: LoggedInUser, id: string): Promise<IssuedLetter> {
    const letter = await this.issuedLetterRepository.findById(
      id,
      user.organizationId,
    );
    if (!letter) throw new NotFoundException(`Issued letter "${id}" not found`);
    return letter;
  }

  async download(user: LoggedInUser, id: string): Promise<{ url: string }> {
    const letter = await this.findOne(user, id);
    return this.documentService.getSignedUrl(letter.pdf_document_id, user);
  }

  async findMine(user: LoggedInUser): Promise<IssuedLetter[]> {
    return this.issuedLetterRepository.findByEmployee(
      user.organizationId,
      user.userId,
    );
  }

  async findMineById(user: LoggedInUser, id: string): Promise<IssuedLetter> {
    const letter = await this.issuedLetterRepository.findByIdForEmployee(
      id,
      user.organizationId,
      user.userId,
    );
    if (!letter) throw new NotFoundException(`Letter "${id}" not found`);

    if (letter.delivery_status === IssuedLetterDeliveryStatus.ISSUED) {
      const viewedAt = new Date();
      await this.issuedLetterRepository.markViewed(
        letter.id,
        user.organizationId,
      );
      letter.delivery_status = IssuedLetterDeliveryStatus.VIEWED;
      letter.viewed_at = viewedAt;
      this.fireViewedSideEffects(user, letter);
    }

    return letter;
  }

  private fireViewedSideEffects(
    user: LoggedInUser,
    letter: IssuedLetter,
  ): void {
    this.notificationService
      .send({
        user_id: letter.generated_by,
        title: 'Letter Viewed',
        message: `${letter.title} (${letter.letter_number}) was viewed by the employee.`,
        type: NotificationType.IN_APP,
        event_type: NotificationEventType.LETTER_VIEWED,
      })
      .catch(() => {});

    void this.auditService.log({
      actor_id: user.userId,
      enterprise_id: user.enterpriseId,
      organization_id: user.organizationId,
      is_platform_admin: user.isPlatformAdmin,
      module: AuditLogModule.LETTER_MANAGEMENT,
      action: AuditAction.VIEW,
      entity_type: 'issued_letter',
      entity_id: letter.id,
      entity_display_name: letter.letter_number,
      new_value: {
        delivery_status: IssuedLetterDeliveryStatus.VIEWED,
        viewed_at: letter.viewed_at,
      },
    });
  }

  async downloadMine(user: LoggedInUser, id: string): Promise<{ url: string }> {
    const letter = await this.findMineById(user, id); // also handles ISSUED→VIEWED promotion

    void this.auditService.log({
      actor_id: user.userId,
      enterprise_id: user.enterpriseId,
      organization_id: user.organizationId,
      is_platform_admin: user.isPlatformAdmin,
      module: AuditLogModule.LETTER_MANAGEMENT,
      action: AuditAction.DOWNLOAD,
      entity_type: 'issued_letter',
      entity_id: letter.id,
      entity_display_name: letter.letter_number,
    });

    return this.documentService.getSignedUrl(letter.pdf_document_id, user);
  }

  async acknowledgeMine(user: LoggedInUser, id: string): Promise<IssuedLetter> {
    const letter = await this.findMineById(user, id); // ownership check; may promote to VIEWED first

    if (letter.delivery_status === IssuedLetterDeliveryStatus.ACKNOWLEDGED) {
      throw new UnprocessableEntityException(
        'INVALID_STATE: letter is already ACKNOWLEDGED',
      );
    }

    await this.issuedLetterRepository.acknowledge(
      letter.id,
      user.organizationId,
    );
    const acknowledgedAt = new Date();
    letter.delivery_status = IssuedLetterDeliveryStatus.ACKNOWLEDGED;
    letter.acknowledged_at = acknowledgedAt;
    if (!letter.viewed_at) letter.viewed_at = acknowledgedAt;

    const issuerUrl = `${this.notificationService.getFrontendUrl?.() ?? 'http://localhost:5173'}/letter-management/issued-letters`;
    this.notificationService
      .broadcastAllChannels({
        user_id: letter.generated_by,
        organization_id: user.organizationId,
        title: `Letter Acknowledged (${letter.letter_number})`,
        message: `${letter.title} (${letter.letter_number}) was acknowledged by the employee.`,
        event_type: NotificationEventType.LETTER_ACKNOWLEDGED,
        metadata: {
          category: 'HR Letter',
          letterId: letter.id,
          letterNumber: letter.letter_number,
          details: [
            { label: 'Letter', value: letter.title },
            { label: 'Letter No.', value: letter.letter_number },
          ],
          highlightTone: 'success',
          ctaLabel: 'View Issued Letters',
          ctaUrl: issuerUrl,
        },
      })
      .catch(() => {});

    void this.auditService.log({
      actor_id: user.userId,
      enterprise_id: user.enterpriseId,
      organization_id: user.organizationId,
      is_platform_admin: user.isPlatformAdmin,
      module: AuditLogModule.LETTER_MANAGEMENT,
      action: AuditAction.ACKNOWLEDGE,
      entity_type: 'issued_letter',
      entity_id: letter.id,
      entity_display_name: letter.letter_number,
      new_value: {
        delivery_status: IssuedLetterDeliveryStatus.ACKNOWLEDGED,
        acknowledged_at: acknowledgedAt,
      },
    });

    return letter;
  }
}
