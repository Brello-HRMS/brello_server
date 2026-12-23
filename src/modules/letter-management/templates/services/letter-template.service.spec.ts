import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { LetterTemplateService } from './letter-template.service';
import type { LetterTemplateRepository } from '../repositories/letter-template.repository';
import type { LetterCategoryRepository } from '../../categories/repositories/letter-category.repository';
import type { SignatoryRepository } from '../../signatories/repositories/signatory.repository';
import type { AuditContextService } from '../../../audit/services/audit-context.service';
import { TemplateStatus } from '../enums/template-status.enum';
import { LetterTemplateType } from '../enums/template-type.enum';
import type { LoggedInUser } from '../../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'user-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

describe('LetterTemplateService', () => {
  let templateRepository: {
    create: jest.Mock;
    findAllByOrg: jest.Mock;
    findOneByOrg: jest.Mock;
    update: jest.Mock;
  };
  let categoryRepository: { findOneByOrg: jest.Mock };
  let signatoryRepository: { findOneByOrg: jest.Mock };
  let auditContext: { setPreValue: jest.Mock };
  let service: LetterTemplateService;

  const baseTemplate = {
    id: 'tpl-1',
    category_id: 'cat-1',
    name: 'Offer Letter',
    description: 'Standard offer letter',
    heading: 'Offer for {{employee_name}}',
    paragraphs: ['Welcome to {{organization_name}}, {{employee_name}}.'],
    bullet_list: ['CTC: {{ctc}}'],
    include_salary_table: true,
    signatory_id: 'sig-1',
    variables: ['employee_name', 'organization_name', 'ctc'],
    version: 1,
    template_status: TemplateStatus.DRAFT,
    organization_id: 'org-1',
    enterprise_id: 'ent-1',
    modified_by: 'user-1',
  };

  beforeEach(() => {
    templateRepository = {
      create: jest.fn((data: Record<string, unknown>) =>
        Promise.resolve({ id: 'tpl-1', ...data }),
      ),
      findAllByOrg: jest.fn().mockResolvedValue([baseTemplate]),
      findOneByOrg: jest.fn().mockResolvedValue({ ...baseTemplate }),
      update: jest.fn((id: string, data: Record<string, unknown>) =>
        Promise.resolve({ ...baseTemplate, id, ...data }),
      ),
    };
    categoryRepository = {
      findOneByOrg: jest
        .fn()
        .mockResolvedValue({ id: 'cat-1', name: 'Onboarding' }),
    };
    signatoryRepository = {
      findOneByOrg: jest
        .fn()
        .mockResolvedValue({ id: 'sig-1', name: 'Sarah Thomas' }),
    };
    auditContext = {
      setPreValue: jest.fn(),
    };

    service = new LetterTemplateService(
      templateRepository as unknown as LetterTemplateRepository,
      categoryRepository as unknown as LetterCategoryRepository,
      signatoryRepository as unknown as SignatoryRepository,
      auditContext as unknown as AuditContextService,
    );
  });

  describe('create', () => {
    it('creates a draft template with extracted known variables', async () => {
      const result = await service.create(user, {
        category_id: 'cat-1',
        name: 'Offer Letter',
        description: 'Standard offer',
        heading: 'Dear {{employee_name}}',
        paragraphs: ['Joined {{organization_name}} on {{doj}}'],
        bullet_list: ['Compensation: {{ctc}}'],
        include_salary_table: true,
        signatory_id: 'sig-1',
      });

      expect(categoryRepository.findOneByOrg).toHaveBeenCalledWith(
        'cat-1',
        'org-1',
      );
      expect(signatoryRepository.findOneByOrg).toHaveBeenCalledWith(
        'sig-1',
        'org-1',
      );
      expect(templateRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          category_id: 'cat-1',
          name: 'Offer Letter',
          variables: ['employee_name', 'organization_name', 'doj', 'ctc'],
          version: 1,
          template_status: TemplateStatus.DRAFT,
          organization_id: 'org-1',
          enterprise_id: 'ent-1',
          modified_by: 'user-1',
        }),
      );
      expect(result.template_status).toBe(TemplateStatus.DRAFT);
    });

    it('defaults optional fields and skips signatory lookup when signatory_id is omitted', async () => {
      await service.create(user, {
        category_id: 'cat-1',
        name: 'Simple Notice',
      });

      expect(signatoryRepository.findOneByOrg).not.toHaveBeenCalled();
      expect(templateRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          heading: null,
          paragraphs: [],
          bullet_list: [],
          include_salary_table: false,
          signatory_id: null,
          variables: [],
        }),
      );
    });

    it('throws NotFoundException when category does not exist in org', async () => {
      categoryRepository.findOneByOrg.mockResolvedValueOnce(null);

      await expect(
        service.create(user, { category_id: 'missing-cat', name: 'Test' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('throws NotFoundException when signatory_id does not exist in org', async () => {
      signatoryRepository.findOneByOrg.mockResolvedValueOnce(null);

      await expect(
        service.create(user, {
          category_id: 'cat-1',
          name: 'Test',
          signatory_id: 'missing-sig',
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('throws BadRequestException when template uses unknown variables', async () => {
      await expect(
        service.create(user, {
          category_id: 'cat-1',
          name: 'Invalid Vars',
          heading: 'Hello {{unknown_var}}',
          paragraphs: ['And {{another_bad}}'],
        }),
      ).rejects.toThrow(
        new BadRequestException(
          'Unknown variable(s): {{unknown_var}}, {{another_bad}}',
        ),
      );
      expect(templateRepository.create).not.toHaveBeenCalled();
    });
  });

  describe('blocks and template type', () => {
    it('stores ordered blocks and derives the legacy arrays from them', async () => {
      await service.create(user, {
        category_id: 'cat-1',
        name: 'Mixed',
        blocks: [
          { type: 'paragraph', text: 'Hi {{employee_name}}' },
          { type: 'bullet', text: 'Joins {{doj}}' },
          { type: 'paragraph', text: 'Regards' },
        ],
      });

      expect(templateRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          blocks: [
            { type: 'paragraph', text: 'Hi {{employee_name}}' },
            { type: 'bullet', text: 'Joins {{doj}}' },
            { type: 'paragraph', text: 'Regards' },
          ],
          paragraphs: ['Hi {{employee_name}}', 'Regards'],
          bullet_list: ['Joins {{doj}}'],
          variables: ['employee_name', 'doj'],
        }),
      );
    });

    it('builds blocks as paragraphs then bullets when an older client sends only the legacy arrays', async () => {
      await service.create(user, {
        category_id: 'cat-1',
        name: 'Legacy',
        paragraphs: ['P1'],
        bullet_list: ['B1'],
      });

      expect(templateRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          blocks: [
            { type: 'paragraph', text: 'P1' },
            { type: 'bullet', text: 'B1' },
          ],
        }),
      );
    });

    it('rejects unknown variables inside blocks', async () => {
      await expect(
        service.create(user, {
          category_id: 'cat-1',
          name: 'Bad',
          blocks: [{ type: 'bullet', text: '{{nope}}' }],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('updates blocks and keeps legacy arrays in sync', async () => {
      await service.update(user, 'tpl-1', {
        blocks: [
          { type: 'bullet', text: 'First' },
          { type: 'paragraph', text: 'Second' },
        ],
      });

      const [, data] = templateRepository.update.mock.calls[0];
      expect(data).toEqual(
        expect.objectContaining({
          blocks: [
            { type: 'bullet', text: 'First' },
            { type: 'paragraph', text: 'Second' },
          ],
          paragraphs: ['Second'],
          bullet_list: ['First'],
        }),
      );
    });

    it('infers the template type from the category name, unless one is given', async () => {
      categoryRepository.findOneByOrg.mockResolvedValueOnce({
        id: 'cat-1',
        name: 'Offer Letter',
      });
      await service.create(user, { category_id: 'cat-1', name: 'Std' });
      expect(templateRepository.create).toHaveBeenLastCalledWith(
        expect.objectContaining({ template_type: LetterTemplateType.OFFER }),
      );

      await service.create(user, {
        category_id: 'cat-1',
        name: 'Std',
        template_type: LetterTemplateType.RELIEVING,
      });
      expect(templateRepository.create).toHaveBeenLastCalledWith(
        expect.objectContaining({
          template_type: LetterTemplateType.RELIEVING,
        }),
      );
    });
  });

  describe('findAll and findOne', () => {
    it('lists templates for the user organization with filters', async () => {
      const filters = {
        category_id: 'cat-1',
        template_status: TemplateStatus.PUBLISHED,
        search: 'Offer',
      };
      const result = await service.findAll(user, filters);

      expect(templateRepository.findAllByOrg).toHaveBeenCalledWith(
        'org-1',
        filters,
      );
      expect(result).toHaveLength(1);
    });

    it('returns a template by id and throws NotFoundException when missing', async () => {
      const found = await service.findOne(user, 'tpl-1');
      expect(found.id).toBe('tpl-1');

      templateRepository.findOneByOrg.mockResolvedValueOnce(null);
      await expect(service.findOne(user, 'missing')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('update', () => {
    it('updates a draft template without bumping version', async () => {
      const updated = await service.update(user, 'tpl-1', {
        heading: 'Updated {{designation}}',
      });

      expect(auditContext.setPreValue).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'tpl-1' }),
      );
      expect(templateRepository.update).toHaveBeenCalledWith(
        'tpl-1',
        expect.objectContaining({
          heading: 'Updated {{designation}}',
          variables: [
            'designation',
            'organization_name',
            'employee_name',
            'ctc',
          ],
          version: 1,
          modified_by: 'user-1',
        }),
      );
      expect(updated.version).toBe(1);
    });

    it('bumps version by 1 when updating a published template', async () => {
      templateRepository.findOneByOrg.mockResolvedValueOnce({
        ...baseTemplate,
        template_status: TemplateStatus.PUBLISHED,
        version: 2,
      });

      const updated = await service.update(user, 'tpl-1', {
        name: 'Offer Letter v3',
      });

      expect(templateRepository.update).toHaveBeenCalledWith(
        'tpl-1',
        expect.objectContaining({
          version: 3,
        }),
      );
      expect(updated.version).toBe(3);
    });

    it('throws ConflictException when attempting to edit an archived template', async () => {
      templateRepository.findOneByOrg.mockResolvedValueOnce({
        ...baseTemplate,
        template_status: TemplateStatus.ARCHIVED,
      });

      await expect(
        service.update(user, 'tpl-1', { name: 'Nope' }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('validates updated category_id and signatory_id', async () => {
      categoryRepository.findOneByOrg.mockResolvedValueOnce(null);
      await expect(
        service.update(user, 'tpl-1', { category_id: 'bad-cat' }),
      ).rejects.toBeInstanceOf(NotFoundException);

      signatoryRepository.findOneByOrg.mockResolvedValueOnce(null);
      await expect(
        service.update(user, 'tpl-1', { signatory_id: 'bad-sig' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('throws BadRequestException if merged fragments introduce unknown variables', async () => {
      await expect(
        service.update(user, 'tpl-1', { bullet_list: ['{{fake_field}}'] }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('throws NotFoundException when repository update returns null', async () => {
      templateRepository.update.mockResolvedValueOnce(null);
      await expect(
        service.update(user, 'tpl-1', { name: 'X' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('publish', () => {
    it('publishes a valid draft template', async () => {
      const result = await service.publish(user, 'tpl-1');

      expect(signatoryRepository.findOneByOrg).toHaveBeenCalledWith(
        'sig-1',
        'org-1',
      );
      expect(auditContext.setPreValue).toHaveBeenCalled();
      expect(templateRepository.update).toHaveBeenCalledWith(
        'tpl-1',
        expect.objectContaining({
          template_status: TemplateStatus.PUBLISHED,
          variables: ['employee_name', 'organization_name', 'ctc'],
          modified_by: 'user-1',
        }),
      );
      expect(result.template_status).toBe(TemplateStatus.PUBLISHED);
    });

    it('throws ConflictException when template is not in DRAFT status', async () => {
      templateRepository.findOneByOrg.mockResolvedValueOnce({
        ...baseTemplate,
        template_status: TemplateStatus.PUBLISHED,
      });

      await expect(service.publish(user, 'tpl-1')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('throws BadRequestException when template has neither heading nor paragraphs', async () => {
      templateRepository.findOneByOrg.mockResolvedValueOnce({
        ...baseTemplate,
        heading: null,
        paragraphs: [],
      });

      await expect(service.publish(user, 'tpl-1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('throws NotFoundException if signatory on draft no longer exists', async () => {
      signatoryRepository.findOneByOrg.mockResolvedValueOnce(null);

      await expect(service.publish(user, 'tpl-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('throws BadRequestException if draft contains unknown variables', async () => {
      templateRepository.findOneByOrg.mockResolvedValueOnce({
        ...baseTemplate,
        heading: 'Hi {{bogus}}',
      });

      await expect(service.publish(user, 'tpl-1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('throws NotFoundException if update returns null after publish', async () => {
      templateRepository.update.mockResolvedValueOnce(null);

      await expect(service.publish(user, 'tpl-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('duplicate, archive, and unarchive', () => {
    it('duplicates an existing template as a v1 draft copy', async () => {
      templateRepository.findOneByOrg.mockResolvedValueOnce({
        ...baseTemplate,
        version: 4,
        template_status: TemplateStatus.PUBLISHED,
      });

      const copy = await service.duplicate(user, 'tpl-1');

      expect(templateRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Offer Letter (Copy)',
          version: 1,
          template_status: TemplateStatus.DRAFT,
          category_id: 'cat-1',
        }),
      );
      expect(copy.name).toBe('Offer Letter (Copy)');
    });

    it('archives a template and throws NotFoundException if update returns null', async () => {
      const archived = await service.archive(user, 'tpl-1');
      expect(auditContext.setPreValue).toHaveBeenCalled();
      expect(archived.template_status).toBe(TemplateStatus.ARCHIVED);

      templateRepository.update.mockResolvedValueOnce(null);
      await expect(service.archive(user, 'tpl-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('unarchives an archived template back to DRAFT', async () => {
      templateRepository.findOneByOrg.mockResolvedValueOnce({
        ...baseTemplate,
        template_status: TemplateStatus.ARCHIVED,
      });

      const restored = await service.unarchive(user, 'tpl-1');
      expect(auditContext.setPreValue).toHaveBeenCalled();
      expect(restored.template_status).toBe(TemplateStatus.DRAFT);
    });

    it('throws ConflictException when unarchiving a non-archived template', async () => {
      await expect(service.unarchive(user, 'tpl-1')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('throws NotFoundException when unarchive update returns null', async () => {
      templateRepository.findOneByOrg.mockResolvedValueOnce({
        ...baseTemplate,
        template_status: TemplateStatus.ARCHIVED,
      });
      templateRepository.update.mockResolvedValueOnce(null);

      await expect(service.unarchive(user, 'tpl-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('preview', () => {
    it('substitutes sample values and includes sample salary table and signatory', async () => {
      templateRepository.findOneByOrg.mockResolvedValueOnce({
        ...baseTemplate,
        heading: 'Offer for {{employee_name}} ({{unknown_key}})',
        paragraphs: ['Organization: {{organization_name}}'],
        bullet_list: ['CTC: {{ctc}}'],
        include_salary_table: true,
        signatory_id: 'sig-1',
      });

      const preview = await service.preview(user, 'tpl-1');

      expect(preview).toEqual({
        heading: 'Offer for John Doe ({{unknown_key}})',
        blocks: [
          { type: 'paragraph', text: 'Organization: Acme Pvt Ltd' },
          { type: 'bullet', text: 'CTC: 7,20,000' },
        ],
        paragraphs: ['Organization: Acme Pvt Ltd'],
        bulletList: ['CTC: 7,20,000'],
        salaryTable: {
          components: [
            { component_name: 'Basic', amount: 25000 },
            { component_name: 'HRA', amount: 15000 },
          ],
          total: 480000,
        },
        signatory: { name: 'Sarah Thomas', designation: 'HR Manager' },
      });
    });

    it('returns null heading, salaryTable, and signatory when not configured', async () => {
      templateRepository.findOneByOrg.mockResolvedValueOnce({
        ...baseTemplate,
        heading: null,
        paragraphs: ['Plain text'],
        bullet_list: [],
        include_salary_table: false,
        signatory_id: null,
      });

      const preview = await service.preview(user, 'tpl-1');

      expect(preview).toEqual({
        heading: null,
        blocks: [{ type: 'paragraph', text: 'Plain text' }],
        paragraphs: ['Plain text'],
        bulletList: [],
        salaryTable: null,
        signatory: null,
      });
    });
  });
});
