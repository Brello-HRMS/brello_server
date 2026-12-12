import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { CompanyPolicyTypeService } from './company-policy-type.service';
import { Status } from '../../../common/enums';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'u-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

describe('CompanyPolicyTypeService', () => {
  let typeRepository: any;
  let policyRepository: any;
  let auditContext: any;
  let service: CompanyPolicyTypeService;

  beforeEach(() => {
    typeRepository = {
      findActiveByOrg: jest.fn().mockResolvedValue([]),
      findByName: jest.fn().mockResolvedValue(null),
      create: jest.fn(async (d) => ({ id: 'type-1', ...d })),
      update: jest.fn(async (id, d) => ({ id, ...d })),
      softDelete: jest.fn().mockResolvedValue(undefined),
      findOneById: jest.fn().mockResolvedValue(null),
    };
    policyRepository = {
      countByTypeId: jest.fn().mockResolvedValue(0),
    };
    auditContext = {
      setPreValue: jest.fn(),
    };

    service = new CompanyPolicyTypeService(
      typeRepository,
      policyRepository,
      auditContext,
    );
  });

  describe('findAll', () => {
    it('returns active policy types for the user organization', async () => {
      const types = [{ id: 'type-1', name: 'IT Security' }];
      typeRepository.findActiveByOrg.mockResolvedValueOnce(types);

      const res = await service.findAll(user);

      expect(typeRepository.findActiveByOrg).toHaveBeenCalledWith('org-1');
      expect(res).toEqual(types);
    });
  });

  describe('create', () => {
    it('creates a custom policy type with is_system=false and default ACTIVE status', async () => {
      const res = await service.create(user, { name: 'Travel', icon: 'plane' });

      expect(typeRepository.findByName).toHaveBeenCalledWith('Travel', 'org-1');
      expect(typeRepository.create).toHaveBeenCalledWith({
        name: 'Travel',
        icon: 'plane',
        organization_id: 'org-1',
        enterprise_id: 'ent-1',
        is_system: false,
        status: Status.ACTIVE,
        modified_by: 'u-1',
      });
      expect(res.id).toBe('type-1');
    });

    it('throws ConflictException when a policy type with the same name already exists in org', async () => {
      typeRepository.findByName.mockResolvedValueOnce({
        id: 'existing-1',
        name: 'Travel',
      });

      await expect(
        service.create(user, { name: 'Travel' }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(typeRepository.create).not.toHaveBeenCalled();
    });
  });

  describe('findOne', () => {
    it('returns policy type belonging to the user organization', async () => {
      const type = { id: 'type-1', organization_id: 'org-1', is_system: false };
      typeRepository.findOneById.mockResolvedValueOnce(type);

      await expect(service.findOne(user, 'type-1')).resolves.toEqual(type);
    });

    it('returns system policy type regardless of organization_id', async () => {
      const sysType = { id: 'sys-1', organization_id: null, is_system: true };
      typeRepository.findOneById.mockResolvedValueOnce(sysType);

      await expect(service.findOne(user, 'sys-1')).resolves.toEqual(sysType);
    });

    it('throws NotFoundException when type does not exist or belongs to another org', async () => {
      typeRepository.findOneById.mockResolvedValueOnce(null);
      await expect(service.findOne(user, 'missing')).rejects.toBeInstanceOf(
        NotFoundException,
      );

      typeRepository.findOneById.mockResolvedValueOnce({
        id: 'type-other',
        organization_id: 'org-other',
        is_system: false,
      });
      await expect(service.findOne(user, 'type-other')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('update', () => {
    it('sets audit pre-value and updates a custom policy type', async () => {
      const existing = {
        id: 'type-1',
        name: 'Travel',
        organization_id: 'org-1',
        is_system: false,
      };
      typeRepository.findOneById.mockResolvedValueOnce(existing);
      typeRepository.update.mockResolvedValueOnce({
        ...existing,
        name: 'Expense',
      });

      const res = await service.update(user, 'type-1', { name: 'Expense' });

      expect(auditContext.setPreValue).toHaveBeenCalledWith(existing);
      expect(typeRepository.update).toHaveBeenCalledWith('type-1', {
        name: 'Expense',
        modified_by: 'u-1',
      });
      expect(res.name).toBe('Expense');
    });

    it('throws BadRequestException when modifying a system policy type', async () => {
      typeRepository.findOneById.mockResolvedValueOnce({
        id: 'sys-1',
        is_system: true,
      });

      await expect(
        service.update(user, 'sys-1', { name: 'Hacked' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(typeRepository.update).not.toHaveBeenCalled();
    });

    it('throws BadRequestException when deactivating a type that has linked policies', async () => {
      typeRepository.findOneById.mockResolvedValueOnce({
        id: 'type-1',
        organization_id: 'org-1',
        is_system: false,
      });
      policyRepository.countByTypeId.mockResolvedValueOnce(2);

      await expect(
        service.update(user, 'type-1', { status: Status.INACTIVE }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(typeRepository.update).not.toHaveBeenCalled();
    });

    it('allows deactivating a type when zero policies are linked', async () => {
      typeRepository.findOneById.mockResolvedValueOnce({
        id: 'type-1',
        organization_id: 'org-1',
        is_system: false,
      });
      policyRepository.countByTypeId.mockResolvedValueOnce(0);

      const res = await service.update(user, 'type-1', {
        status: Status.INACTIVE,
      });
      expect(res.status).toBe(Status.INACTIVE);
    });

    it('throws NotFoundException if repository update returns null', async () => {
      typeRepository.findOneById.mockResolvedValueOnce({
        id: 'type-1',
        organization_id: 'org-1',
        is_system: false,
      });
      typeRepository.update.mockResolvedValueOnce(null);

      await expect(
        service.update(user, 'type-1', { name: 'Renamed' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('remove', () => {
    it('throws BadRequestException when deleting a system policy type', async () => {
      typeRepository.findOneById.mockResolvedValueOnce({
        id: 'sys-1',
        is_system: true,
      });

      await expect(service.remove(user, 'sys-1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(typeRepository.softDelete).not.toHaveBeenCalled();
    });

    it('throws BadRequestException when deleting a type with linked policies', async () => {
      typeRepository.findOneById.mockResolvedValueOnce({
        id: 'type-1',
        organization_id: 'org-1',
        is_system: false,
      });
      policyRepository.countByTypeId.mockResolvedValueOnce(1);

      await expect(service.remove(user, 'type-1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(typeRepository.softDelete).not.toHaveBeenCalled();
    });

    it('sets audit pre-value and soft-deletes when unlinked custom type', async () => {
      const existing = {
        id: 'type-1',
        organization_id: 'org-1',
        is_system: false,
      };
      typeRepository.findOneById.mockResolvedValueOnce(existing);
      policyRepository.countByTypeId.mockResolvedValueOnce(0);

      await service.remove(user, 'type-1');

      expect(auditContext.setPreValue).toHaveBeenCalledWith(existing);
      expect(typeRepository.softDelete).toHaveBeenCalledWith('type-1', 'u-1');
    });
  });
});
