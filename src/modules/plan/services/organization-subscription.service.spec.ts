import { BadRequestException, NotFoundException } from '@nestjs/common';
import { OrganizationSubscriptionService } from './organization-subscription.service';
import { SubscriptionStatus } from '../entities/organization-subscription.entity';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'user-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: true,
};

describe('OrganizationSubscriptionService', () => {
  let orgSubRepository: any;
  let organizationService: any;
  let enterpriseService: any;
  let planAppRepository: any;
  let service: OrganizationSubscriptionService;

  beforeEach(() => {
    orgSubRepository = {
      findActiveByOrganization: jest.fn().mockResolvedValue(null),
      create: jest.fn((data) => ({ id: 'sub-1', ...data })),
      save: jest.fn(async (sub) => sub),
      findAll: jest.fn().mockResolvedValue([]),
      findOneById: jest.fn(),
      findByOrganizationId: jest.fn().mockResolvedValue([]),
      softDelete: jest.fn().mockResolvedValue(true),
    };
    organizationService = {
      findOne: jest
        .fn()
        .mockResolvedValue({ id: 'org-1', enterprise_id: 'ent-1' }),
    };
    enterpriseService = {
      assignAppsToEnterprise: jest.fn().mockResolvedValue(undefined),
    };
    planAppRepository = {
      getAppsForPlan: jest.fn().mockResolvedValue([]),
    };

    service = new OrganizationSubscriptionService(
      orgSubRepository,
      organizationService,
      enterpriseService,
      planAppRepository,
    );
  });

  describe('create', () => {
    it('throws BadRequestException when organization already has an active subscription and new sub_status is Active', async () => {
      orgSubRepository.findActiveByOrganization.mockResolvedValue({
        id: 'sub-existing',
      });

      await expect(
        service.create(
          {
            organization_id: 'org-1',
            plan_id: 'plan-1',
            start_date: '2026-01-01',
            sub_status: SubscriptionStatus.ACTIVE,
          },
          user,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(orgSubRepository.save).not.toHaveBeenCalled();
    });

    it('allows creating a non-Active subscription even if an active subscription exists', async () => {
      orgSubRepository.findActiveByOrganization.mockResolvedValue({
        id: 'sub-existing',
      });

      const result = await service.create(
        {
          organization_id: 'org-1',
          plan_id: 'plan-1',
          start_date: '2026-01-01',
          sub_status: SubscriptionStatus.TRIAL,
        },
        user,
      );

      expect(orgSubRepository.save).toHaveBeenCalled();
      expect(result.sub_status).toBe(SubscriptionStatus.TRIAL);
    });

    it('creates subscription with converted dates and assigns plan apps to enterprise', async () => {
      planAppRepository.getAppsForPlan.mockResolvedValue([
        { app_id: 'app-1' },
        { app_id: 'app-2' },
      ]);

      const result = await service.create(
        {
          organization_id: 'org-1',
          plan_id: 'plan-1',
          start_date: '2026-01-01T00:00:00Z',
          end_date: '2027-01-01T00:00:00Z',
          sub_status: SubscriptionStatus.ACTIVE,
        },
        user,
      );

      expect(orgSubRepository.create).toHaveBeenCalledWith({
        organization_id: 'org-1',
        plan_id: 'plan-1',
        start_date: new Date('2026-01-01T00:00:00Z'),
        end_date: new Date('2027-01-01T00:00:00Z'),
        sub_status: SubscriptionStatus.ACTIVE,
      });
      expect(organizationService.findOne).toHaveBeenCalledWith('org-1', user);
      expect(planAppRepository.getAppsForPlan).toHaveBeenCalledWith('plan-1');
      expect(enterpriseService.assignAppsToEnterprise).toHaveBeenCalledWith(
        'ent-1',
        ['app-1', 'app-2'],
        user,
      );
      expect(result.id).toBe('sub-1');
    });

    it('skips assigning apps when plan has no apps or organization has no enterprise_id', async () => {
      planAppRepository.getAppsForPlan.mockResolvedValue([]);
      await service.create(
        {
          organization_id: 'org-1',
          plan_id: 'plan-1',
          start_date: '2026-01-01',
        },
        user,
      );
      expect(enterpriseService.assignAppsToEnterprise).not.toHaveBeenCalled();

      organizationService.findOne.mockResolvedValue({
        id: 'org-1',
        enterprise_id: null,
      });
      planAppRepository.getAppsForPlan.mockClear();

      await service.create(
        {
          organization_id: 'org-1',
          plan_id: 'plan-1',
          start_date: '2026-01-01',
        },
        user,
      );
      expect(planAppRepository.getAppsForPlan).not.toHaveBeenCalled();
      expect(enterpriseService.assignAppsToEnterprise).not.toHaveBeenCalled();
    });
  });

  describe('findAll', () => {
    it('returns all subscriptions from repository', async () => {
      const subs = [{ id: 'sub-1' }];
      orgSubRepository.findAll.mockResolvedValue(subs);

      await expect(service.findAll(user)).resolves.toBe(subs);
    });
  });

  describe('findOne', () => {
    it('returns subscription when found', async () => {
      const sub = { id: 'sub-1' };
      orgSubRepository.findOneById.mockResolvedValue(sub);

      await expect(service.findOne('sub-1', user)).resolves.toBe(sub);
    });

    it('throws NotFoundException when subscription does not exist', async () => {
      orgSubRepository.findOneById.mockResolvedValue(null);

      await expect(service.findOne('missing', user)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('update', () => {
    it('throws NotFoundException when subscription is missing', async () => {
      orgSubRepository.findOneById.mockResolvedValue(null);

      await expect(
        service.update(
          'missing',
          { sub_status: SubscriptionStatus.CANCELLED },
          user,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('updates end_date and sub_status when provided and saves', async () => {
      const existing = {
        id: 'sub-1',
        sub_status: SubscriptionStatus.ACTIVE,
        end_date: new Date('2026-06-01T00:00:00Z'),
      };
      orgSubRepository.findOneById.mockResolvedValue(existing);

      const updated = await service.update(
        'sub-1',
        {
          end_date: '2026-12-31T00:00:00Z',
          sub_status: SubscriptionStatus.GRACE,
        },
        user,
      );

      expect(updated.end_date).toEqual(new Date('2026-12-31T00:00:00Z'));
      expect(updated.sub_status).toBe(SubscriptionStatus.GRACE);
      expect(orgSubRepository.save).toHaveBeenCalledWith(existing);
    });

    it('preserves existing fields when dto fields are omitted', async () => {
      const originalEnd = new Date('2026-06-01T00:00:00Z');
      const existing = {
        id: 'sub-1',
        sub_status: SubscriptionStatus.ACTIVE,
        end_date: originalEnd,
      };
      orgSubRepository.findOneById.mockResolvedValue(existing);

      const updated = await service.update('sub-1', {}, user);

      expect(updated.end_date).toBe(originalEnd);
      expect(updated.sub_status).toBe(SubscriptionStatus.ACTIVE);
    });
  });

  describe('findByOrganizationId', () => {
    it('delegates to orgSubRepository.findByOrganizationId', async () => {
      const list = [{ id: 'sub-1', organization_id: 'org-1' }];
      orgSubRepository.findByOrganizationId.mockResolvedValue(list);

      await expect(service.findByOrganizationId('org-1')).resolves.toBe(list);
      expect(orgSubRepository.findByOrganizationId).toHaveBeenCalledWith(
        'org-1',
      );
    });
  });

  describe('remove', () => {
    it('throws NotFoundException when subscription is missing', async () => {
      orgSubRepository.findOneById.mockResolvedValue(null);

      await expect(service.remove('missing', user)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(orgSubRepository.softDelete).not.toHaveBeenCalled();
    });

    it('validates existence and soft-deletes subscription', async () => {
      orgSubRepository.findOneById.mockResolvedValue({ id: 'sub-1' });

      await service.remove('sub-1', user);

      expect(orgSubRepository.softDelete).toHaveBeenCalledWith('sub-1');
    });
  });
});
