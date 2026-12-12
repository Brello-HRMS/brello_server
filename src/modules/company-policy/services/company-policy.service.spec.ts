import { NotFoundException } from '@nestjs/common';
import { CompanyPolicyService } from './company-policy.service';
import { Status } from '../../../common/enums';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'u-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

describe('CompanyPolicyService', () => {
  let policyRepository: any;
  let typeService: any;
  let searchIndexingService: any;
  let auditContext: any;
  let userRepo: any;
  let notificationService: any;
  let service: CompanyPolicyService;

  beforeEach(() => {
    policyRepository = {
      create: jest.fn(async (d) => ({ id: 'pol-1', ...d })),
      findByOrg: jest.fn().mockResolvedValue([]),
      findGroupedByOrg: jest.fn().mockResolvedValue([]),
      findByIds: jest.fn().mockResolvedValue([]),
      findOneById: jest.fn().mockResolvedValue(null),
      update: jest.fn(async (id, d) => ({ id, ...d })),
      softDelete: jest.fn().mockResolvedValue(undefined),
    };
    typeService = {
      findOne: jest.fn().mockResolvedValue({ id: 'type-1', name: 'HR' }),
    };
    searchIndexingService = {
      indexPolicy: jest.fn(),
      removePolicy: jest.fn(),
    };
    auditContext = {
      setPreValue: jest.fn(),
    };
    userRepo = {
      findByOrganizationId: jest.fn().mockResolvedValue([]),
    };
    notificationService = {
      broadcastAllChannels: jest.fn().mockResolvedValue(undefined),
    };

    service = new CompanyPolicyService(
      policyRepository,
      typeService,
      searchIndexingService,
      auditContext,
      userRepo,
      notificationService,
    );
  });

  describe('create', () => {
    const baseDto = {
      title: 'Remote Work Policy',
      type_id: 'type-1',
      content: '<p>Guidelines</p>',
    };

    it('validates type, creates ACTIVE policy by default, indexes, and notifies org users', async () => {
      userRepo.findByOrganizationId.mockResolvedValueOnce([
        { id: 'emp-1' },
        { id: 'emp-2' },
      ]);
      notificationService.broadcastAllChannels
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('notify error'));

      const result = await service.create(user, baseDto);
      await new Promise((r) => setImmediate(r));

      expect(typeService.findOne).toHaveBeenCalledWith(user, 'type-1');
      expect(policyRepository.create).toHaveBeenCalledWith({
        ...baseDto,
        organization_id: 'org-1',
        enterprise_id: 'ent-1',
        status: Status.ACTIVE,
        modified_by: 'u-1',
      });
      expect(searchIndexingService.indexPolicy).toHaveBeenCalledWith(
        result,
        'ent-1',
        'org-1',
      );
      expect(userRepo.findByOrganizationId).toHaveBeenCalledWith('org-1');
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledTimes(2);
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith({
        user_id: 'emp-1',
        title: 'New Company Policy Published',
        message:
          'A new company policy "Remote Work Policy" has been published.',
        event_type: 'POLICY_PUBLISHED',
      });
    });

    it('does not notify users when created with INACTIVE status', async () => {
      const result = await service.create(user, {
        ...baseDto,
        status: Status.INACTIVE,
      });

      expect(result.status).toBe(Status.INACTIVE);
      expect(userRepo.findByOrganizationId).not.toHaveBeenCalled();
      expect(notificationService.broadcastAllChannels).not.toHaveBeenCalled();
    });

    it('propagates NotFoundException when type_id is invalid', async () => {
      typeService.findOne.mockRejectedValueOnce(
        new NotFoundException('Type not found'),
      );

      await expect(service.create(user, baseDto)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(policyRepository.create).not.toHaveBeenCalled();
    });
  });

  describe('findAll, findGrouped, findByIdsForOrg', () => {
    it('passes ACTIVE status when onlyActive is true and undefined when false', async () => {
      await service.findAll(user);
      expect(policyRepository.findByOrg).toHaveBeenCalledWith(
        'org-1',
        Status.ACTIVE,
      );

      await service.findAll(user, false);
      expect(policyRepository.findByOrg).toHaveBeenCalledWith(
        'org-1',
        undefined,
      );
    });

    it('maps grouped policies and parses policy_count as integer', async () => {
      policyRepository.findGroupedByOrg.mockResolvedValueOnce([
        {
          type_id: 'type-1',
          type_name: 'Leave',
          icon: 'calendar',
          policy_count: '3',
          policies: [{ id: 'pol-1' }],
        },
      ]);

      const res = await service.findGrouped(user, true);

      expect(policyRepository.findGroupedByOrg).toHaveBeenCalledWith(
        'org-1',
        true,
      );
      expect(res).toEqual([
        {
          type_id: 'type-1',
          type_name: 'Leave',
          icon: 'calendar',
          policy_count: 3,
          policies: [{ id: 'pol-1' }],
        },
      ]);
    });

    it('delegates findByIdsForOrg with org scope', async () => {
      const expected = [{ id: 'pol-1' }];
      policyRepository.findByIds.mockResolvedValueOnce(expected);

      const res = await service.findByIdsForOrg(['pol-1'], 'org-1');

      expect(policyRepository.findByIds).toHaveBeenCalledWith(
        ['pol-1'],
        'org-1',
      );
      expect(res).toEqual(expected);
    });
  });

  describe('findOne', () => {
    it('throws NotFoundException when policy does not exist in org', async () => {
      policyRepository.findOneById.mockResolvedValueOnce(null);

      await expect(service.findOne(user, 'pol-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(policyRepository.findOneById).toHaveBeenCalledWith(
        'pol-1',
        'org-1',
      );
    });

    it('throws NotFoundException for inactive policy when checkActive is true', async () => {
      policyRepository.findOneById.mockResolvedValueOnce({
        id: 'pol-1',
        status: Status.INACTIVE,
      });

      await expect(service.findOne(user, 'pol-1', true)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('returns inactive policy when checkActive is false', async () => {
      const policy = { id: 'pol-1', status: Status.INACTIVE };
      policyRepository.findOneById.mockResolvedValueOnce(policy);

      const res = await service.findOne(user, 'pol-1', false);
      expect(res).toEqual(policy);
    });
  });

  describe('update', () => {
    it('updates policy, sets audit pre-value, re-indexes, and notifies when transitioning to ACTIVE', async () => {
      const existing = {
        id: 'pol-1',
        title: 'Dress Code',
        status: Status.INACTIVE,
        type_id: 'type-1',
      };
      const updated = {
        ...existing,
        status: Status.ACTIVE,
        type_id: 'type-2',
      };
      policyRepository.findOneById.mockResolvedValueOnce(existing);
      policyRepository.update.mockResolvedValueOnce(updated);
      userRepo.findByOrganizationId.mockResolvedValueOnce([{ id: 'emp-1' }]);

      const res = await service.update(user, 'pol-1', {
        status: Status.ACTIVE,
        type_id: 'type-2',
      });
      await new Promise((r) => setImmediate(r));

      expect(auditContext.setPreValue).toHaveBeenCalledWith(existing);
      expect(typeService.findOne).toHaveBeenCalledWith(user, 'type-2');
      expect(policyRepository.update).toHaveBeenCalledWith('pol-1', {
        status: Status.ACTIVE,
        type_id: 'type-2',
        modified_by: 'u-1',
      });
      expect(searchIndexingService.indexPolicy).toHaveBeenCalledWith(
        updated,
        'ent-1',
        'org-1',
      );
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledTimes(1);
      expect(res).toEqual(updated);
    });

    it('does not re-validate type or notify when already ACTIVE and type_id omitted', async () => {
      const existing = {
        id: 'pol-1',
        title: 'Dress Code',
        status: Status.ACTIVE,
      };
      policyRepository.findOneById.mockResolvedValueOnce(existing);
      policyRepository.update.mockResolvedValueOnce({
        ...existing,
        title: 'Updated',
      });

      await service.update(user, 'pol-1', { title: 'Updated' });

      expect(typeService.findOne).not.toHaveBeenCalled();
      expect(notificationService.broadcastAllChannels).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when repository update returns null', async () => {
      policyRepository.findOneById.mockResolvedValueOnce({
        id: 'pol-1',
        status: Status.ACTIVE,
      });
      policyRepository.update.mockResolvedValueOnce(null);

      await expect(
        service.update(user, 'pol-1', { title: 'Updated' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('remove', () => {
    it('sets audit pre-value, soft-deletes policy, and removes from search index', async () => {
      const existing = { id: 'pol-1', status: Status.INACTIVE };
      policyRepository.findOneById.mockResolvedValueOnce(existing);

      await service.remove(user, 'pol-1');

      expect(auditContext.setPreValue).toHaveBeenCalledWith(existing);
      expect(policyRepository.softDelete).toHaveBeenCalledWith('pol-1', 'u-1');
      expect(searchIndexingService.removePolicy).toHaveBeenCalledWith(
        'pol-1',
        'ent-1',
      );
    });

    it('throws NotFoundException if policy does not exist in org', async () => {
      policyRepository.findOneById.mockResolvedValueOnce(null);

      await expect(service.remove(user, 'missing')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(policyRepository.softDelete).not.toHaveBeenCalled();
    });
  });
});
