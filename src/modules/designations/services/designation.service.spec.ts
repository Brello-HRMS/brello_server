import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DesignationService } from './designation.service';
import { DesignationRepository } from '../repositories/designation.repository';
import { OrganizationService } from '../../organization/services/organization.service';
import { SearchIndexingService } from '../../global-search/services/search-indexing.service';
import { AuditContextService } from '../../audit/services/audit-context.service';
import { CreateDesignationDto } from '../dto/create-designation.dto';
import { FindDesignationsDto } from '../dto/find-designations.dto';
import { UpdateDesignationDto } from '../dto/update-designation.dto';

describe('DesignationService', () => {
  let designationRepository: {
    findByOrgAndCode: jest.Mock;
    create: jest.Mock;
    findAllByOrg: jest.Mock;
    findById: jest.Mock;
    update: jest.Mock;
    softDelete: jest.Mock;
  };
  let organizationService: {
    findOne: jest.Mock;
  };
  let searchIndexingService: {
    indexDesignation: jest.Mock;
    removeDesignation: jest.Mock;
  };
  let auditContext: {
    setPreValue: jest.Mock;
  };
  let service: DesignationService;

  beforeEach(() => {
    designationRepository = {
      findByOrgAndCode: jest.fn().mockResolvedValue(null),
      create: jest.fn((data: Record<string, unknown>) =>
        Promise.resolve({ id: 'desig-1', ...data }),
      ),
      findAllByOrg: jest.fn().mockResolvedValue([]),
      findById: jest.fn(),
      update: jest.fn((id: string, data: Record<string, unknown>) =>
        Promise.resolve({ id, ...data }),
      ),
      softDelete: jest.fn().mockResolvedValue(undefined),
    };
    organizationService = {
      findOne: jest.fn().mockResolvedValue({ id: 'org-1' }),
    };
    searchIndexingService = {
      indexDesignation: jest.fn(),
      removeDesignation: jest.fn(),
    };
    auditContext = {
      setPreValue: jest.fn(),
    };

    service = new DesignationService(
      designationRepository as unknown as DesignationRepository,
      organizationService as unknown as OrganizationService,
      searchIndexingService as unknown as SearchIndexingService,
      auditContext as unknown as AuditContextService,
    );
  });

  describe('create', () => {
    it('verifies org exists, normalizes code to uppercase, creates designation, and indexes it', async () => {
      const dto = {
        title: 'Senior Engineer',
        code: 'swe_sr',
        description: 'Senior IC',
      } as CreateDesignationDto;

      const res = await service.create('org-1', 'ent-1', dto);

      expect(organizationService.findOne).toHaveBeenCalledWith('org-1');
      expect(designationRepository.findByOrgAndCode).toHaveBeenCalledWith(
        'org-1',
        'SWE_SR',
      );
      expect(designationRepository.create).toHaveBeenCalledWith({
        ...dto,
        org_id: 'org-1',
        enterprise_id: 'ent-1',
        code: 'SWE_SR',
      });
      expect(searchIndexingService.indexDesignation).toHaveBeenCalledWith(
        res,
        'ent-1',
        'org-1',
      );
      expect(res.code).toBe('SWE_SR');
    });

    it('propagates NotFoundException when organization does not exist', async () => {
      organizationService.findOne.mockRejectedValueOnce(
        new NotFoundException('Organization not found'),
      );

      await expect(
        service.create('missing-org', 'ent-1', {
          code: 'ENG',
        } as CreateDesignationDto),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(designationRepository.create).not.toHaveBeenCalled();
    });

    it('throws BadRequestException when code already exists in organization', async () => {
      designationRepository.findByOrgAndCode.mockResolvedValueOnce({
        id: 'd-1',
      });

      await expect(
        service.create('org-1', 'ent-1', {
          code: 'swe_sr',
        } as CreateDesignationDto),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(designationRepository.create).not.toHaveBeenCalled();
    });
  });

  describe('findAll', () => {
    it('verifies organization and returns designations from repository', async () => {
      const list = [{ id: 'd-1', title: 'Engineer' }];
      designationRepository.findAllByOrg.mockResolvedValueOnce(list);
      const filters = {
        search: 'Eng',
        status: 'ACTIVE',
      } as unknown as FindDesignationsDto;

      const res = await service.findAll('org-1', filters);

      expect(organizationService.findOne).toHaveBeenCalledWith('org-1');
      expect(designationRepository.findAllByOrg).toHaveBeenCalledWith(
        'org-1',
        filters,
      );
      expect(res).toBe(list);
    });

    it('throws NotFoundException when organization check fails', async () => {
      organizationService.findOne.mockRejectedValueOnce(
        new NotFoundException(),
      );

      await expect(service.findAll('org-missing', {})).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('findOne', () => {
    it('returns designation when it belongs to the requested org', async () => {
      const desig = { id: 'd-1', org_id: 'org-1', title: 'Lead' };
      designationRepository.findById.mockResolvedValueOnce(desig);

      const res = await service.findOne('d-1', 'org-1');
      expect(res).toBe(desig);
    });

    it('throws NotFoundException when designation does not exist or belongs to another org', async () => {
      designationRepository.findById.mockResolvedValueOnce(null);
      await expect(service.findOne('missing', 'org-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );

      designationRepository.findById.mockResolvedValueOnce({
        id: 'd-2',
        org_id: 'org-other',
      });
      await expect(service.findOne('d-2', 'org-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('update', () => {
    const existing = {
      id: 'd-1',
      org_id: 'org-1',
      code: 'SWE',
      title: 'Engineer',
    };

    it('sets audit preValue, strips immutable code field, updates, and reindexes', async () => {
      designationRepository.findById.mockResolvedValueOnce(existing);
      const updated = { ...existing, title: 'Staff Engineer' };
      designationRepository.update.mockResolvedValueOnce(updated);

      const res = await service.update('d-1', 'org-1', 'ent-1', {
        title: 'Staff Engineer',
        code: 'NEW_CODE',
      } as UpdateDesignationDto);

      expect(auditContext.setPreValue).toHaveBeenCalledWith(existing);
      expect(designationRepository.update).toHaveBeenCalledWith('d-1', {
        title: 'Staff Engineer',
      });
      expect(searchIndexingService.indexDesignation).toHaveBeenCalledWith(
        updated,
        'ent-1',
        'org-1',
      );
      expect(res).toBe(updated);
    });

    it('throws NotFoundException when designation is missing or update returns null', async () => {
      designationRepository.findById.mockResolvedValueOnce(null);
      await expect(
        service.update('missing', 'org-1', 'ent-1', {
          title: 'X',
        } as UpdateDesignationDto),
      ).rejects.toBeInstanceOf(NotFoundException);

      designationRepository.findById.mockResolvedValueOnce(existing);
      designationRepository.update.mockResolvedValueOnce(null);
      await expect(
        service.update('d-1', 'org-1', 'ent-1', {
          title: 'X',
        } as UpdateDesignationDto),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('remove', () => {
    it('sets audit preValue, soft deletes designation, and removes from search index', async () => {
      const existing = { id: 'd-1', org_id: 'org-1' };
      designationRepository.findById.mockResolvedValueOnce(existing);

      await service.remove('d-1', 'org-1', 'ent-1');

      expect(auditContext.setPreValue).toHaveBeenCalledWith(existing);
      expect(designationRepository.softDelete).toHaveBeenCalledWith('d-1');
      expect(searchIndexingService.removeDesignation).toHaveBeenCalledWith(
        'd-1',
        'ent-1',
      );
    });

    it('throws NotFoundException when designation does not exist in org', async () => {
      designationRepository.findById.mockResolvedValueOnce({
        id: 'd-1',
        org_id: 'org-2',
      });

      await expect(
        service.remove('d-1', 'org-1', 'ent-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(designationRepository.softDelete).not.toHaveBeenCalled();
    });
  });
});
