import { ConflictException, NotFoundException } from '@nestjs/common';
import { LetterCategoryService } from './letter-category.service';
import type { LetterCategoryRepository } from '../repositories/letter-category.repository';
import type { AuditContextService } from '../../../audit/services/audit-context.service';
import { Status } from '../../../../common/enums';
import type { LoggedInUser } from '../../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'user-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

describe('LetterCategoryService', () => {
  let categoryRepository: {
    findByName: jest.Mock;
    create: jest.Mock;
    findAllByOrg: jest.Mock;
    findOneByOrg: jest.Mock;
    update: jest.Mock;
    countPublishedTemplatesByCategory: jest.Mock;
  };
  let auditContext: { setPreValue: jest.Mock };
  let service: LetterCategoryService;

  const baseCategory = {
    id: 'cat-1',
    name: 'Onboarding',
    description: 'Onboarding letters',
    status: Status.ACTIVE,
    organization_id: 'org-1',
    enterprise_id: 'ent-1',
    modified_by: 'user-1',
  };

  beforeEach(() => {
    categoryRepository = {
      findByName: jest.fn().mockResolvedValue(null),
      create: jest.fn((data: Record<string, unknown>) =>
        Promise.resolve({ id: 'cat-1', ...data }),
      ),
      findAllByOrg: jest.fn().mockResolvedValue([baseCategory]),
      findOneByOrg: jest.fn().mockResolvedValue({ ...baseCategory }),
      update: jest.fn((id: string, data: Record<string, unknown>) =>
        Promise.resolve({ ...baseCategory, id, ...data }),
      ),
      countPublishedTemplatesByCategory: jest.fn().mockResolvedValue(0),
    };
    auditContext = {
      setPreValue: jest.fn(),
    };

    service = new LetterCategoryService(
      categoryRepository as unknown as LetterCategoryRepository,
      auditContext as unknown as AuditContextService,
    );
  });

  describe('create', () => {
    it('creates an active letter category when name is unique in org', async () => {
      const result = await service.create(user, {
        name: 'Onboarding',
        description: 'Onboarding letters',
      });

      expect(categoryRepository.findByName).toHaveBeenCalledWith(
        'org-1',
        'Onboarding',
      );
      expect(categoryRepository.create).toHaveBeenCalledWith({
        name: 'Onboarding',
        description: 'Onboarding letters',
        organization_id: 'org-1',
        enterprise_id: 'ent-1',
        modified_by: 'user-1',
        status: Status.ACTIVE,
      });
      expect(result.status).toBe(Status.ACTIVE);
    });

    it('throws ConflictException when category name already exists in org', async () => {
      categoryRepository.findByName.mockResolvedValueOnce(baseCategory);

      await expect(
        service.create(user, { name: 'Onboarding' }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(categoryRepository.create).not.toHaveBeenCalled();
    });
  });

  describe('findAll and findOne', () => {
    it('lists categories with default empty filters and custom filters', async () => {
      await service.findAll(user);
      expect(categoryRepository.findAllByOrg).toHaveBeenCalledWith('org-1', {});

      const filters = { status: Status.ACTIVE, search: 'Onboard' };
      await service.findAll(user, filters);
      expect(categoryRepository.findAllByOrg).toHaveBeenCalledWith(
        'org-1',
        filters,
      );
    });

    it('returns category by id and throws NotFoundException when absent', async () => {
      const found = await service.findOne(user, 'cat-1');
      expect(found.id).toBe('cat-1');

      categoryRepository.findOneByOrg.mockResolvedValueOnce(null);
      await expect(service.findOne(user, 'missing')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('update', () => {
    it('sets audit pre-value and updates the category', async () => {
      const updated = await service.update(user, 'cat-1', {
        description: 'Updated desc',
      });

      expect(auditContext.setPreValue).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'cat-1' }),
      );
      expect(categoryRepository.update).toHaveBeenCalledWith('cat-1', {
        description: 'Updated desc',
        modified_by: 'user-1',
      });
      expect(updated.description).toBe('Updated desc');
    });

    it('throws NotFoundException when update returns null', async () => {
      categoryRepository.update.mockResolvedValueOnce(null);
      await expect(
        service.update(user, 'cat-1', { name: 'New' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('archive and unarchive', () => {
    it('archives category when there are no published templates', async () => {
      const archived = await service.archive(user, 'cat-1');

      expect(
        categoryRepository.countPublishedTemplatesByCategory,
      ).toHaveBeenCalledWith('cat-1');
      expect(auditContext.setPreValue).toHaveBeenCalled();
      expect(categoryRepository.update).toHaveBeenCalledWith('cat-1', {
        status: Status.ARCHIVED,
        modified_by: 'user-1',
      });
      expect(archived.status).toBe(Status.ARCHIVED);
    });

    it('throws ConflictException when category has published templates', async () => {
      categoryRepository.countPublishedTemplatesByCategory.mockResolvedValueOnce(
        2,
      );

      await expect(service.archive(user, 'cat-1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(categoryRepository.update).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when archive update returns null', async () => {
      categoryRepository.update.mockResolvedValueOnce(null);
      await expect(service.archive(user, 'cat-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('unarchives an archived category back to ACTIVE', async () => {
      categoryRepository.findOneByOrg.mockResolvedValueOnce({
        ...baseCategory,
        status: Status.ARCHIVED,
      });

      const restored = await service.unarchive(user, 'cat-1');

      expect(auditContext.setPreValue).toHaveBeenCalled();
      expect(categoryRepository.update).toHaveBeenCalledWith('cat-1', {
        status: Status.ACTIVE,
        modified_by: 'user-1',
      });
      expect(restored.status).toBe(Status.ACTIVE);
    });

    it('throws ConflictException when unarchiving an active category', async () => {
      await expect(service.unarchive(user, 'cat-1')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('throws NotFoundException when unarchive update returns null', async () => {
      categoryRepository.findOneByOrg.mockResolvedValueOnce({
        ...baseCategory,
        status: Status.ARCHIVED,
      });
      categoryRepository.update.mockResolvedValueOnce(null);

      await expect(service.unarchive(user, 'cat-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });
});
