import {
  BadRequestException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { IssuedLetterService } from './issued-letter.service';
import type { IssuedLetterRepository } from '../repositories/issued-letter.repository';
import type { LetterTemplateRepository } from '../../templates/repositories/letter-template.repository';
import type { VariableResolverService } from '../../shared/services/variable-resolver.service';
import type { RenderModelBuilderService } from '../../shared/services/render-model-builder.service';
import type { PdfBuilderService } from '../../shared/services/pdf-builder.service';
import type { NumberingService } from '../../shared/services/numbering.service';
import type { DocumentService } from '../../../document/services/document.service';
import type { NotificationService } from '../../../notification/services/notification.service';
import type { EmployeeService } from '../../../user/services/employee.service';
import type { IAuditService } from '../../../audit/interfaces/audit-service.interface';
import { IssuedLetterDeliveryStatus } from '../enums/issued-letter-delivery-status.enum';
import { FolderType } from '../../../document/enums/document.enum';
import { AuditLogModule } from '../../../audit/enums/audit-log-module.enum';
import { AuditAction } from '../../../audit/enums/audit-action.enum';
import { NotificationType } from '../../../../common/enums/notification-type.enum';
import { NotificationEventType } from '../../../../common/enums/notification-event-type.enum';
import type { LoggedInUser } from '../../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'hr-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

const employeeUser: LoggedInUser = {
  userId: 'emp-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

describe('IssuedLetterService', () => {
  let txManager: { id: string };
  let dataSource: { transaction: jest.Mock };
  let issuedLetterRepository: {
    findByIdempotencyKey: jest.Mock;
    createWithManager: jest.Mock;
    findByOrgWithFilters: jest.Mock;
    findById: jest.Mock;
    findByEmployee: jest.Mock;
    findByIdForEmployee: jest.Mock;
    markViewed: jest.Mock;
    acknowledge: jest.Mock;
  };
  let templateRepository: { findPublishedByOrg: jest.Mock };
  let variableResolver: {
    resolve: jest.Mock;
    getSalaryTable: jest.Mock;
    getSignatory: jest.Mock;
  };
  let renderModelBuilder: { build: jest.Mock };
  let pdfBuilder: { build: jest.Mock };
  let numberingService: { reserveNumber: jest.Mock };
  let documentService: { uploadDocument: jest.Mock; getSignedUrl: jest.Mock };
  let notificationService: {
    getFrontendUrl: jest.Mock;
    broadcastAllChannels: jest.Mock;
    send: jest.Mock;
  };
  let employeeService: { getDropdown: jest.Mock };
  let auditService: { log: jest.Mock };
  let service: IssuedLetterService;

  const publishedTemplate = {
    id: 'tpl-1',
    category_id: 'cat-1',
    name: 'Appointment Letter',
    version: 2,
    heading: 'Appointment for {{employee_name}}',
    paragraphs: ['Letter No: {{letter_number}}'],
    bullet_list: [],
    include_salary_table: true,
    signatory_id: 'sig-1',
  };

  const renderModel = {
    heading: 'Appointment for Asha',
    paragraphs: ['Letter No: BRLO-2026-000001'],
    bulletList: [],
    salaryTable: {
      components: [{ component_name: 'Basic', amount: 50000 }],
      total: 600000,
    },
    signatory: { name: 'Sarah Thomas', designation: 'HR Manager' },
  };

  const createdLetter = {
    id: 'let-1',
    organization_id: 'org-1',
    enterprise_id: 'ent-1',
    employee_id: 'emp-1',
    template_id: 'tpl-1',
    template_version: 2,
    category_id: 'cat-1',
    letter_number: 'BRLO-2026-000001',
    title: 'Appointment Letter',
    pdf_document_id: 'doc-1',
    generated_by: 'hr-1',
    delivery_status: IssuedLetterDeliveryStatus.ISSUED,
    created_at: new Date(),
    viewed_at: null,
    acknowledged_at: null,
  };

  beforeEach(() => {
    txManager = { id: 'tx-manager' };
    dataSource = {
      transaction: jest.fn((cb: (mgr: typeof txManager) => Promise<unknown>) =>
        cb(txManager),
      ),
    };
    issuedLetterRepository = {
      findByIdempotencyKey: jest.fn().mockResolvedValue(null),
      createWithManager: jest.fn((data: Record<string, unknown>) =>
        Promise.resolve({ ...createdLetter, ...data, id: 'let-1' }),
      ),
      findByOrgWithFilters: jest.fn().mockResolvedValue([createdLetter]),
      findById: jest.fn().mockResolvedValue({ ...createdLetter }),
      findByEmployee: jest.fn().mockResolvedValue([createdLetter]),
      findByIdForEmployee: jest.fn().mockResolvedValue({ ...createdLetter }),
      markViewed: jest.fn().mockResolvedValue(undefined),
      acknowledge: jest.fn().mockResolvedValue(undefined),
    };
    templateRepository = {
      findPublishedByOrg: jest.fn().mockResolvedValue({ ...publishedTemplate }),
    };
    variableResolver = {
      resolve: jest.fn().mockResolvedValue({
        values: { employee_name: 'Asha', organization_name: 'Acme' },
        missing: [],
      }),
      getSalaryTable: jest.fn().mockResolvedValue(renderModel.salaryTable),
      getSignatory: jest.fn().mockResolvedValue(renderModel.signatory),
    };
    renderModelBuilder = {
      build: jest.fn().mockReturnValue(renderModel),
    };
    pdfBuilder = {
      build: jest.fn().mockResolvedValue(Buffer.from('pdf-bytes')),
    };
    numberingService = {
      reserveNumber: jest.fn().mockResolvedValue('BRLO-2026-000001'),
    };
    documentService = {
      uploadDocument: jest.fn().mockResolvedValue({ id: 'doc-1' }),
      getSignedUrl: jest
        .fn()
        .mockResolvedValue({ url: 'https://cdn.example.com/let-1.pdf' }),
    };
    notificationService = {
      getFrontendUrl: jest.fn().mockReturnValue('https://app.brello.test'),
      broadcastAllChannels: jest.fn().mockResolvedValue(undefined),
      send: jest.fn().mockResolvedValue(undefined),
    };
    employeeService = {
      getDropdown: jest.fn().mockResolvedValue([{ id: 'emp-1', name: 'Asha' }]),
    };
    auditService = {
      log: jest.fn().mockResolvedValue(undefined),
    };

    service = new IssuedLetterService(
      dataSource as unknown as DataSource,
      issuedLetterRepository as unknown as IssuedLetterRepository,
      templateRepository as unknown as LetterTemplateRepository,
      variableResolver as unknown as VariableResolverService,
      renderModelBuilder as unknown as RenderModelBuilderService,
      pdfBuilder as unknown as PdfBuilderService,
      numberingService as unknown as NumberingService,
      documentService as unknown as DocumentService,
      notificationService as unknown as NotificationService,
      employeeService as unknown as EmployeeService,
      auditService as unknown as IAuditService,
    );
  });

  it('delegates searchEmployees to employeeService.getDropdown', async () => {
    const res = await service.searchEmployees(user);
    expect(employeeService.getDropdown).toHaveBeenCalledWith(user);
    expect(res).toEqual([{ id: 'emp-1', name: 'Asha' }]);
  });

  describe('resolve', () => {
    it('resolves variables, salary table, signatory, and preview without writing', async () => {
      const res = await service.resolve(user, {
        template_id: 'tpl-1',
        employee_id: 'emp-1',
      });

      expect(templateRepository.findPublishedByOrg).toHaveBeenCalledWith(
        'tpl-1',
        'org-1',
      );
      expect(variableResolver.resolve).toHaveBeenCalledWith(user, 'emp-1');
      expect(variableResolver.getSalaryTable).toHaveBeenCalledWith('emp-1');
      expect(variableResolver.getSignatory).toHaveBeenCalledWith(
        'org-1',
        'sig-1',
      );
      expect(renderModelBuilder.build).toHaveBeenCalledWith(
        publishedTemplate,
        { employee_name: 'Asha', organization_name: 'Acme' },
        renderModel.salaryTable,
        renderModel.signatory,
      );
      expect(res).toEqual({
        values: { employee_name: 'Asha', organization_name: 'Acme' },
        missing: [],
        preview: renderModel,
      });
    });

    it('skips getSalaryTable when template does not include salary table', async () => {
      templateRepository.findPublishedByOrg.mockResolvedValueOnce({
        ...publishedTemplate,
        include_salary_table: false,
      });

      await service.resolve(user, {
        template_id: 'tpl-1',
        employee_id: 'emp-1',
      });

      expect(variableResolver.getSalaryTable).not.toHaveBeenCalled();
      expect(renderModelBuilder.build).toHaveBeenCalledWith(
        expect.objectContaining({ include_salary_table: false }),
        expect.any(Object),
        null,
        renderModel.signatory,
      );
    });

    it('throws NotFoundException when published template is not found', async () => {
      templateRepository.findPublishedByOrg.mockResolvedValueOnce(null);

      await expect(
        service.resolve(user, { template_id: 'missing', employee_id: 'emp-1' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('generate', () => {
    it('reserves number, renders PDF, uploads document, persists letter, notifies, and audits', async () => {
      const result = await service.generate(
        user,
        { template_id: 'tpl-1', employee_id: 'emp-1' },
        'idem-1',
      );

      expect(issuedLetterRepository.findByIdempotencyKey).toHaveBeenCalledWith(
        'org-1',
        'idem-1',
      );
      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(numberingService.reserveNumber).toHaveBeenCalledWith(
        user,
        txManager,
      );
      expect(renderModelBuilder.build).toHaveBeenCalledWith(
        publishedTemplate,
        expect.objectContaining({
          employee_name: 'Asha',
          letter_number: 'BRLO-2026-000001',
        }),
        renderModel.salaryTable,
        renderModel.signatory,
      );
      expect(pdfBuilder.build).toHaveBeenCalledWith(renderModel);
      expect(documentService.uploadDocument).toHaveBeenCalledWith(
        user,
        expect.objectContaining({
          originalname: 'BRLO-2026-000001.pdf',
          mimetype: 'application/pdf',
        }),
        FolderType.LETTER_DOCUMENT,
        'emp-1',
      );
      expect(issuedLetterRepository.createWithManager).toHaveBeenCalledWith(
        expect.objectContaining({
          organization_id: 'org-1',
          employee_id: 'emp-1',
          template_id: 'tpl-1',
          template_version: 2,
          letter_number: 'BRLO-2026-000001',
          pdf_document_id: 'doc-1',
          idempotency_key: 'idem-1',
        }),
        txManager,
      );
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'emp-1',
          event_type: NotificationEventType.LETTER_ISSUED,
        }),
      );
      const issuedPayload = (
        notificationService.broadcastAllChannels.mock.calls[0] as [
          { metadata?: { ctaUrl?: string } },
        ]
      )[0];
      expect(issuedPayload.metadata?.ctaUrl).toBe(
        'https://app.brello.test/employee-letters',
      );
      expect(auditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          module: AuditLogModule.LETTER_MANAGEMENT,
          action: AuditAction.GENERATE,
          entity_id: 'let-1',
          entity_display_name: 'BRLO-2026-000001',
        }),
      );
      expect(result).toEqual({
        letterId: 'let-1',
        letterNumber: 'BRLO-2026-000001',
        downloadUrl: 'https://cdn.example.com/let-1.pdf',
      });
    });

    it('returns existing letter when idempotency key is within the 5-minute window', async () => {
      issuedLetterRepository.findByIdempotencyKey.mockResolvedValueOnce({
        ...createdLetter,
        created_at: new Date(Date.now() - 60_000),
      });

      const result = await service.generate(
        user,
        { template_id: 'tpl-1', employee_id: 'emp-1' },
        'idem-recent',
      );

      expect(dataSource.transaction).not.toHaveBeenCalled();
      expect(templateRepository.findPublishedByOrg).not.toHaveBeenCalled();
      expect(result).toEqual({
        letterId: 'let-1',
        letterNumber: 'BRLO-2026-000001',
        downloadUrl: 'https://cdn.example.com/let-1.pdf',
      });
    });

    it('regenerates when idempotency hit is older than 5 minutes', async () => {
      issuedLetterRepository.findByIdempotencyKey.mockResolvedValueOnce({
        ...createdLetter,
        created_at: new Date(Date.now() - 6 * 60_000),
      });

      await service.generate(
        user,
        { template_id: 'tpl-1', employee_id: 'emp-1' },
        'idem-expired',
      );

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    });

    it('throws NotFoundException if template is not found or not published', async () => {
      templateRepository.findPublishedByOrg.mockResolvedValueOnce(null);

      await expect(
        service.generate(user, { template_id: 'tpl-1', employee_id: 'emp-1' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('throws BadRequestException when required variables remain missing after manual_values', async () => {
      variableResolver.resolve.mockResolvedValueOnce({
        values: { employee_name: '', organization_name: '' },
        missing: ['employee_name', 'organization_name'],
      });

      await expect(
        service.generate(user, {
          template_id: 'tpl-1',
          employee_id: 'emp-1',
          manual_values: { employee_name: 'Asha', organization_name: '   ' },
        }),
      ).rejects.toThrow(
        new BadRequestException(
          'Missing required variable(s): organization_name',
        ),
      );
    });

    it('accepts manual_values that satisfy all missing variables and tolerates notification failure', async () => {
      variableResolver.resolve.mockResolvedValueOnce({
        values: { employee_name: '', organization_name: 'Acme' },
        missing: ['employee_name'],
      });
      templateRepository.findPublishedByOrg.mockResolvedValueOnce({
        ...publishedTemplate,
        include_salary_table: false,
      });
      notificationService.broadcastAllChannels.mockRejectedValueOnce(
        new Error('SES down'),
      );

      const res = await service.generate(user, {
        template_id: 'tpl-1',
        employee_id: 'emp-1',
        manual_values: { employee_name: 'Asha Manual' },
      });

      expect(variableResolver.getSalaryTable).not.toHaveBeenCalled();
      expect(res.letterNumber).toBe('BRLO-2026-000001');
    });
  });

  describe('HR read & download methods', () => {
    it('lists issued letters with filters', async () => {
      const filters = { employee_id: 'emp-1' };
      const res = await service.findAll(user, filters);
      expect(issuedLetterRepository.findByOrgWithFilters).toHaveBeenCalledWith(
        'org-1',
        filters,
      );
      expect(res).toHaveLength(1);
    });

    it('finds one issued letter or throws NotFoundException', async () => {
      const letter = await service.findOne(user, 'let-1');
      expect(letter.id).toBe('let-1');

      issuedLetterRepository.findById.mockResolvedValueOnce(null);
      await expect(service.findOne(user, 'missing')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('downloads issued letter signed URL via documentService', async () => {
      const res = await service.download(user, 'let-1');
      expect(documentService.getSignedUrl).toHaveBeenCalledWith('doc-1', user);
      expect(res).toEqual({ url: 'https://cdn.example.com/let-1.pdf' });
    });
  });

  describe('Employee self-service methods', () => {
    it('lists employee letters via findMine', async () => {
      const res = await service.findMine(employeeUser);
      expect(issuedLetterRepository.findByEmployee).toHaveBeenCalledWith(
        'org-1',
        'emp-1',
      );
      expect(res).toHaveLength(1);
    });

    it('promotes ISSUED letter to VIEWED on findMineById and triggers side effects', async () => {
      notificationService.send.mockRejectedValueOnce(new Error('push offline'));

      const letter = await service.findMineById(employeeUser, 'let-1');

      expect(issuedLetterRepository.markViewed).toHaveBeenCalledWith(
        'let-1',
        'org-1',
      );
      expect(letter.delivery_status).toBe(IssuedLetterDeliveryStatus.VIEWED);
      expect(letter.viewed_at).toBeInstanceOf(Date);
      expect(notificationService.send).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'hr-1',
          type: NotificationType.IN_APP,
          event_type: NotificationEventType.LETTER_VIEWED,
        }),
      );
      expect(auditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.VIEW,
          entity_id: 'let-1',
        }),
      );
    });

    it('does not re-mark VIEWED or ACKNOWLEDGED letters on findMineById', async () => {
      issuedLetterRepository.findByIdForEmployee.mockResolvedValueOnce({
        ...createdLetter,
        delivery_status: IssuedLetterDeliveryStatus.VIEWED,
        viewed_at: new Date('2026-01-01T00:00:00Z'),
      });

      const letter = await service.findMineById(employeeUser, 'let-1');

      expect(issuedLetterRepository.markViewed).not.toHaveBeenCalled();
      expect(notificationService.send).not.toHaveBeenCalled();
      expect(letter.delivery_status).toBe(IssuedLetterDeliveryStatus.VIEWED);
    });

    it('throws NotFoundException when employee letter does not exist', async () => {
      issuedLetterRepository.findByIdForEmployee.mockResolvedValueOnce(null);
      await expect(
        service.findMineById(employeeUser, 'missing'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('logs DOWNLOAD and returns signed URL in downloadMine', async () => {
      const res = await service.downloadMine(employeeUser, 'let-1');

      expect(issuedLetterRepository.markViewed).toHaveBeenCalledWith(
        'let-1',
        'org-1',
      );
      expect(auditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.DOWNLOAD,
          entity_id: 'let-1',
        }),
      );
      expect(documentService.getSignedUrl).toHaveBeenCalledWith(
        'doc-1',
        employeeUser,
      );
      expect(res).toEqual({ url: 'https://cdn.example.com/let-1.pdf' });
    });

    it('acknowledges a viewed letter, notifies issuer, and audits', async () => {
      issuedLetterRepository.findByIdForEmployee.mockResolvedValueOnce({
        ...createdLetter,
        delivery_status: IssuedLetterDeliveryStatus.VIEWED,
        viewed_at: new Date('2026-01-01T00:00:00Z'),
      });
      notificationService.broadcastAllChannels.mockRejectedValueOnce(
        new Error('mail error'),
      );

      const letter = await service.acknowledgeMine(employeeUser, 'let-1');

      expect(issuedLetterRepository.acknowledge).toHaveBeenCalledWith(
        'let-1',
        'org-1',
      );
      expect(letter.delivery_status).toBe(
        IssuedLetterDeliveryStatus.ACKNOWLEDGED,
      );
      expect(letter.acknowledged_at).toBeInstanceOf(Date);
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'hr-1',
          event_type: NotificationEventType.LETTER_ACKNOWLEDGED,
        }),
      );
      const ackPayload = (
        notificationService.broadcastAllChannels.mock.calls[0] as [
          { metadata?: { ctaUrl?: string } },
        ]
      )[0];
      expect(ackPayload.metadata?.ctaUrl).toBe(
        'https://app.brello.test/letter-management/issued-letters',
      );
      expect(auditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.ACKNOWLEDGE,
          entity_id: 'let-1',
        }),
      );
    });

    it('throws UnprocessableEntityException when acknowledging an already ACKNOWLEDGED letter', async () => {
      issuedLetterRepository.findByIdForEmployee.mockResolvedValueOnce({
        ...createdLetter,
        delivery_status: IssuedLetterDeliveryStatus.ACKNOWLEDGED,
        acknowledged_at: new Date(),
      });

      await expect(
        service.acknowledgeMine(employeeUser, 'let-1'),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
      expect(issuedLetterRepository.acknowledge).not.toHaveBeenCalled();
    });
  });
});
