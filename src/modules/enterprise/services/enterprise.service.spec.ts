import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import * as dns from 'dns';
import { EnterpriseService } from './enterprise.service';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'admin-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: true,
};

describe('EnterpriseService', () => {
  let enterpriseRepository: any;
  let enterpriseAppRepository: any;
  let appRepository: any;
  let queryBuilder: any;
  let queryRunner: any;
  let dataSource: any;
  let auditContext: any;
  let dnsResolveSpy: jest.SpyInstance;
  let service: EnterpriseService;

  beforeEach(() => {
    dnsResolveSpy = jest
      .spyOn(dns.promises, 'resolve')
      .mockResolvedValue(['93.184.216.34'] as any);

    queryBuilder = {
      insert: jest.fn().mockReturnThis(),
      into: jest.fn().mockReturnThis(),
      values: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue(undefined),
    };
    queryRunner = {
      connect: jest.fn().mockResolvedValue(undefined),
      startTransaction: jest.fn().mockResolvedValue(undefined),
      commitTransaction: jest.fn().mockResolvedValue(undefined),
      rollbackTransaction: jest.fn().mockResolvedValue(undefined),
      release: jest.fn().mockResolvedValue(undefined),
      manager: {
        save: jest.fn(async (entity) => ({ id: 'ent-1', ...entity })),
        createQueryBuilder: jest.fn(() => queryBuilder),
      },
    };
    dataSource = {
      createQueryRunner: jest.fn(() => queryRunner),
    };
    enterpriseRepository = {
      create: jest.fn((dto) => ({ ...dto })),
      save: jest.fn(async (entity) => entity),
      findAll: jest.fn().mockResolvedValue([]),
      findOneById: jest.fn(),
      findByDomain: jest.fn().mockResolvedValue(null),
      softDelete: jest.fn().mockResolvedValue(true),
    };
    enterpriseAppRepository = {
      getAppsForEnterpriseIds: jest.fn().mockResolvedValue([]),
      getAppsForEnterprise: jest.fn().mockResolvedValue([]),
      softDeleteByEnterpriseId: jest.fn().mockResolvedValue(undefined),
      bulkCreate: jest.fn().mockResolvedValue(undefined),
    };
    appRepository = {
      findAll: jest.fn().mockResolvedValue([]),
      findByIds: jest.fn().mockResolvedValue([]),
    };
    auditContext = {
      setPreValue: jest.fn(),
    };

    service = new EnterpriseService(
      enterpriseRepository,
      enterpriseAppRepository,
      appRepository,
      dataSource,
      auditContext,
    );
  });

  afterEach(() => {
    dnsResolveSpy.mockRestore();
  });

  describe('create', () => {
    it('throws BadRequestException when DNS resolution fails for domain', async () => {
      dnsResolveSpy.mockRejectedValue(new Error('ENOTFOUND'));

      await expect(
        service.create({ name: 'Acme', domain: 'nonexistent.invalid' }, user),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(dataSource.createQueryRunner).not.toHaveBeenCalled();
    });

    it('throws ConflictException when domain already exists', async () => {
      enterpriseRepository.findByDomain.mockResolvedValue({ id: 'ent-old' });

      await expect(
        service.create({ name: 'Acme', domain: 'acme.com' }, user),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(dataSource.createQueryRunner).not.toHaveBeenCalled();
    });

    it('creates enterprise and maps all existing apps inside a transaction', async () => {
      appRepository.findAll.mockResolvedValue([
        { id: 'app-1', name: 'HRMS' },
        { id: 'app-2', name: 'Payroll' },
      ]);

      const result = await service.create(
        { name: 'Acme', domain: 'acme.com' },
        user,
      );

      expect(queryRunner.connect).toHaveBeenCalled();
      expect(queryRunner.startTransaction).toHaveBeenCalled();
      expect(queryRunner.manager.save).toHaveBeenCalled();
      expect(queryBuilder.into).toHaveBeenCalledWith('enterprise_app');
      expect(queryBuilder.values).toHaveBeenCalledWith([
        { enterprise_id: 'ent-1', app_id: 'app-1' },
        { enterprise_id: 'ent-1', app_id: 'app-2' },
      ]);
      expect(queryRunner.commitTransaction).toHaveBeenCalled();
      expect(queryRunner.release).toHaveBeenCalled();
      expect(result).toEqual({
        id: 'ent-1',
        name: 'Acme',
        domain: 'acme.com',
      });
    });

    it('skips creating app mappings when there are no apps in system', async () => {
      appRepository.findAll.mockResolvedValue([]);

      await service.create({ name: 'Acme', domain: 'acme.com' }, user);

      expect(queryRunner.manager.createQueryBuilder).not.toHaveBeenCalled();
      expect(queryRunner.commitTransaction).toHaveBeenCalled();
      expect(queryRunner.release).toHaveBeenCalled();
    });

    it('rolls back and releases queryRunner when transaction fails', async () => {
      queryRunner.manager.save.mockRejectedValue(new Error('DB write failed'));

      await expect(
        service.create({ name: 'Acme', domain: 'acme.com' }, user),
      ).rejects.toThrow('DB write failed');

      expect(queryRunner.rollbackTransaction).toHaveBeenCalled();
      expect(queryRunner.commitTransaction).not.toHaveBeenCalled();
      expect(queryRunner.release).toHaveBeenCalled();
    });
  });

  describe('findAll', () => {
    it('returns empty array when no enterprises exist', async () => {
      enterpriseRepository.findAll.mockResolvedValue([]);

      await expect(service.findAll(user)).resolves.toEqual([]);
      expect(
        enterpriseAppRepository.getAppsForEnterpriseIds,
      ).not.toHaveBeenCalled();
    });

    it('hydrates enterprises with their mapped apps and handles empty mappings', async () => {
      enterpriseRepository.findAll.mockResolvedValue([
        { id: 'ent-1', name: 'Acme' },
        { id: 'ent-2', name: 'Beta' },
      ]);
      enterpriseAppRepository.getAppsForEnterpriseIds.mockResolvedValue([
        { enterprise_id: 'ent-1', app_id: 'app-1' },
        { enterprise_id: 'ent-1', app_id: 'app-missing' },
        { enterprise_id: 'ent-2', app_id: 'app-1' },
      ]);
      appRepository.findByIds.mockResolvedValue([
        { id: 'app-1', name: 'HRMS' },
      ]);

      const result = await service.findAll(user);

      expect(appRepository.findByIds).toHaveBeenCalledWith([
        'app-1',
        'app-missing',
      ]);
      expect(result).toEqual([
        { id: 'ent-1', name: 'Acme', apps: [{ id: 'app-1', name: 'HRMS' }] },
        { id: 'ent-2', name: 'Beta', apps: [{ id: 'app-1', name: 'HRMS' }] },
      ]);

      // Empty mappings case skips findByIds
      appRepository.findByIds.mockClear();
      enterpriseAppRepository.getAppsForEnterpriseIds.mockResolvedValue([]);
      const noApps = await service.findAll(user);
      expect(appRepository.findByIds).not.toHaveBeenCalled();
      expect(noApps).toEqual([
        { id: 'ent-1', name: 'Acme', apps: [] },
        { id: 'ent-2', name: 'Beta', apps: [] },
      ]);
    });
  });

  describe('findOneById', () => {
    it('throws NotFoundException when enterprise does not exist', async () => {
      enterpriseRepository.findOneById.mockResolvedValue(null);

      await expect(service.findOneById('missing', user)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('returns enterprise with empty apps when no mappings exist', async () => {
      enterpriseRepository.findOneById.mockResolvedValue({
        id: 'ent-1',
        name: 'Acme',
      });
      enterpriseAppRepository.getAppsForEnterprise.mockResolvedValue([]);

      const result = await service.findOneById('ent-1', user);

      expect(appRepository.findByIds).not.toHaveBeenCalled();
      expect(result).toEqual({ id: 'ent-1', name: 'Acme', apps: [] });
    });

    it('returns enterprise with fetched apps', async () => {
      enterpriseRepository.findOneById.mockResolvedValue({
        id: 'ent-1',
        name: 'Acme',
      });
      enterpriseAppRepository.getAppsForEnterprise.mockResolvedValue([
        { app_id: 'app-1' },
      ]);
      appRepository.findByIds.mockResolvedValue([
        { id: 'app-1', name: 'HRMS' },
      ]);

      const result = await service.findOneById('ent-1', user);

      expect(appRepository.findByIds).toHaveBeenCalledWith(['app-1']);
      expect(result).toEqual({
        id: 'ent-1',
        name: 'Acme',
        apps: [{ id: 'app-1', name: 'HRMS' }],
      });
    });
  });

  describe('update', () => {
    it('throws NotFoundException when enterprise is missing', async () => {
      enterpriseRepository.findOneById.mockResolvedValue(null);

      await expect(
        service.update('missing', { name: 'New' }, user),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('updates without DNS/uniqueness checks when domain is unchanged or omitted', async () => {
      const existing = { id: 'ent-1', name: 'Acme', domain: 'acme.com' };
      enterpriseRepository.findOneById.mockResolvedValue(existing);
      let capturedPreValue: any;
      auditContext.setPreValue.mockImplementation((val: any) => {
        capturedPreValue = { ...val };
      });

      const result = await service.update(
        'ent-1',
        { name: 'Acme Updated', domain: 'acme.com' },
        user,
      );

      expect(dnsResolveSpy).not.toHaveBeenCalled();
      expect(enterpriseRepository.findByDomain).not.toHaveBeenCalled();
      expect(auditContext.setPreValue).toHaveBeenCalledTimes(1);
      expect(capturedPreValue).toEqual({
        ...existing,
        apps: [],
      });
      expect(enterpriseRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Acme Updated', domain: 'acme.com' }),
      );
      expect(result.name).toBe('Acme Updated');
    });

    it('validates new domain DNS and uniqueness when domain changes', async () => {
      enterpriseRepository.findOneById.mockResolvedValue({
        id: 'ent-1',
        name: 'Acme',
        domain: 'acme.com',
      });

      // Bad DNS
      dnsResolveSpy.mockRejectedValueOnce(new Error('ENOTFOUND'));
      await expect(
        service.update('ent-1', { domain: 'bad.invalid' }, user),
      ).rejects.toBeInstanceOf(BadRequestException);

      // Duplicate domain
      enterpriseRepository.findByDomain.mockResolvedValueOnce({ id: 'ent-2' });
      await expect(
        service.update('ent-1', { domain: 'taken.com' }, user),
      ).rejects.toBeInstanceOf(ConflictException);

      // Valid new domain
      const updated = await service.update(
        'ent-1',
        { domain: 'newacme.com' },
        user,
      );
      expect(updated.domain).toBe('newacme.com');
    });
  });

  describe('remove', () => {
    it('throws NotFoundException when enterprise does not exist', async () => {
      enterpriseRepository.findOneById.mockResolvedValue(null);

      await expect(service.remove('missing', user)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(dataSource.createQueryRunner).not.toHaveBeenCalled();
    });

    it('soft deletes enterprise and app mappings inside a transaction', async () => {
      enterpriseRepository.findOneById.mockResolvedValue({
        id: 'ent-1',
        name: 'Acme',
      });

      await service.remove('ent-1', user);

      expect(auditContext.setPreValue).toHaveBeenCalled();
      expect(
        enterpriseAppRepository.softDeleteByEnterpriseId,
      ).toHaveBeenCalledWith('ent-1');
      expect(enterpriseRepository.softDelete).toHaveBeenCalledWith('ent-1');
      expect(queryRunner.commitTransaction).toHaveBeenCalled();
      expect(queryRunner.release).toHaveBeenCalled();
    });

    it('rolls back and releases transaction on failure', async () => {
      enterpriseRepository.findOneById.mockResolvedValue({
        id: 'ent-1',
        name: 'Acme',
      });
      enterpriseRepository.softDelete.mockRejectedValue(new Error('TX failed'));

      await expect(service.remove('ent-1', user)).rejects.toThrow('TX failed');

      expect(queryRunner.rollbackTransaction).toHaveBeenCalled();
      expect(queryRunner.commitTransaction).not.toHaveBeenCalled();
      expect(queryRunner.release).toHaveBeenCalled();
    });
  });

  describe('assignAppsToEnterprise', () => {
    it('throws NotFoundException if enterprise does not exist', async () => {
      enterpriseRepository.findOneById.mockResolvedValue(null);

      await expect(
        service.assignAppsToEnterprise('missing', ['app-1'], user),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(enterpriseAppRepository.bulkCreate).not.toHaveBeenCalled();
    });

    it('bulk creates app mappings for existing enterprise', async () => {
      enterpriseRepository.findOneById.mockResolvedValue({ id: 'ent-1' });

      await service.assignAppsToEnterprise('ent-1', ['app-1', 'app-2'], user);

      expect(enterpriseAppRepository.bulkCreate).toHaveBeenCalledWith('ent-1', [
        'app-1',
        'app-2',
      ]);
    });
  });
});
