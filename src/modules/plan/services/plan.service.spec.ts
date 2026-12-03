import { ConflictException, NotFoundException } from '@nestjs/common';
import { PlanService } from './plan.service';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { Plan } from '../entities/plan.entity';

const adminUser: LoggedInUser = {
  userId: 'admin-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: true,
};

const normalUser: LoggedInUser = {
  ...adminUser,
  isPlatformAdmin: false,
};

describe('PlanService', () => {
  let planRepository: any;
  let planAppRepository: any;
  let auditContext: any;
  let service: PlanService;

  beforeEach(() => {
    planRepository = {
      create: jest.fn((dto) => ({ id: 'plan-1', ...dto })),
      save: jest.fn(async (plan) => plan),
      findAll: jest.fn().mockResolvedValue([]),
      findOneById: jest.fn(),
      softDelete: jest.fn().mockResolvedValue(true),
    };
    planAppRepository = {
      getAppsForPlan: jest.fn().mockResolvedValue([]),
      syncAppsForPlan: jest.fn().mockResolvedValue(undefined),
    };
    auditContext = {
      setPreValue: jest.fn(),
    };

    service = new PlanService(
      planRepository,
      planAppRepository,
      auditContext,
    );
  });

  describe('create', () => {
    it('creates and saves a new plan', async () => {
      const dto = { name: 'Pro', price: 99 };

      const result = await service.create(dto, adminUser);

      expect(planRepository.create).toHaveBeenCalledWith(dto);
      expect(planRepository.save).toHaveBeenCalledWith({
        id: 'plan-1',
        ...dto,
      });
      expect(result).toEqual({ id: 'plan-1', ...dto });
    });

    it('throws ConflictException when saving duplicate plan name fails', async () => {
      planRepository.save.mockRejectedValue(new Error('unique violation'));

      await expect(
        service.create({ name: 'Pro', price: 99 }, adminUser),
      ).rejects.toThrow(
        new ConflictException('Plan with name "Pro" already exists.'),
      );
    });
  });

  describe('findAll', () => {
    it('forwards isPlatformAdmin flag and filters to repository', async () => {
      const plans = [{ id: 'plan-1', name: 'Starter' } as Plan];
      planRepository.findAll.mockResolvedValue(plans);

      await expect(
        service.findAll(adminUser, { enterprise_id: 'ent-1' }),
      ).resolves.toBe(plans);
      expect(planRepository.findAll).toHaveBeenCalledWith(true, {
        enterprise_id: 'ent-1',
      });

      await service.findAll(normalUser);
      expect(planRepository.findAll).toHaveBeenCalledWith(false, undefined);

      await service.findAll(undefined);
      expect(planRepository.findAll).toHaveBeenCalledWith(false, undefined);
    });
  });

  describe('findOne', () => {
    it('returns plan by id', async () => {
      const plan = { id: 'plan-1', name: 'Pro' } as Plan;
      planRepository.findOneById.mockResolvedValue(plan);

      await expect(service.findOne('plan-1', normalUser)).resolves.toBe(plan);
      expect(planRepository.findOneById).toHaveBeenCalledWith('plan-1');
    });

    it('propagates NotFoundException when plan is missing', async () => {
      planRepository.findOneById.mockRejectedValue(
        new NotFoundException('Plan with ID "missing" not found'),
      );

      await expect(service.findOne('missing')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('update', () => {
    it('records audit pre-value, updates fields, and saves plan', async () => {
      const existing = { id: 'plan-1', name: 'Basic', price: 49 } as Plan;
      planRepository.findOneById.mockResolvedValue(existing);

      const result = await service.update(
        'plan-1',
        { name: 'Plus', price: 79 },
        adminUser,
      );

      expect(auditContext.setPreValue).toHaveBeenCalledWith(existing);
      expect(planRepository.save).toHaveBeenCalledWith({
        id: 'plan-1',
        name: 'Plus',
        price: 79,
      });
      expect(result.name).toBe('Plus');
      expect(result.price).toBe(79);
    });

    it('throws ConflictException when save fails due to duplicate name', async () => {
      planRepository.findOneById.mockResolvedValue({
        id: 'plan-1',
        name: 'Basic',
        price: 49,
      });
      planRepository.save.mockRejectedValue(new Error('duplicate'));

      await expect(
        service.update('plan-1', { name: 'Enterprise' }, adminUser),
      ).rejects.toThrow(
        new ConflictException('Plan with name "Enterprise" already exists.'),
      );
    });

    it('propagates NotFoundException when plan does not exist', async () => {
      planRepository.findOneById.mockRejectedValue(
        new NotFoundException('Plan not found'),
      );

      await expect(
        service.update('missing', { price: 10 }, adminUser),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(planRepository.save).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('records audit pre-value and soft deletes plan', async () => {
      const existing = { id: 'plan-1', name: 'Basic' } as Plan;
      planRepository.findOneById.mockResolvedValue(existing);

      await service.remove('plan-1', adminUser);

      expect(auditContext.setPreValue).toHaveBeenCalledWith(existing);
      expect(planRepository.softDelete).toHaveBeenCalledWith('plan-1');
    });

    it('propagates NotFoundException without soft deleting when missing', async () => {
      planRepository.findOneById.mockRejectedValue(
        new NotFoundException('Not found'),
      );

      await expect(service.remove('missing', adminUser)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(planRepository.softDelete).not.toHaveBeenCalled();
    });
  });

  describe('getAppsForPlan', () => {
    it('returns plan app mappings', async () => {
      const apps = [{ id: 'pa-1', plan_id: 'plan-1', app_id: 'app-1' }];
      planAppRepository.getAppsForPlan.mockResolvedValue(apps);

      await expect(service.getAppsForPlan('plan-1')).resolves.toBe(apps);
      expect(planAppRepository.getAppsForPlan).toHaveBeenCalledWith('plan-1');
    });
  });

  describe('assignAppsToPlan', () => {
    it('validates plan existence and syncs apps', async () => {
      planRepository.findOneById.mockResolvedValue({ id: 'plan-1' });

      await service.assignAppsToPlan('plan-1', ['app-1', 'app-2'], adminUser);

      expect(planRepository.findOneById).toHaveBeenCalledWith('plan-1');
      expect(planAppRepository.syncAppsForPlan).toHaveBeenCalledWith('plan-1', [
        'app-1',
        'app-2',
      ]);
    });

    it('does not sync apps if plan is not found', async () => {
      planRepository.findOneById.mockRejectedValue(
        new NotFoundException('Plan not found'),
      );

      await expect(
        service.assignAppsToPlan('missing', ['app-1'], adminUser),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(planAppRepository.syncAppsForPlan).not.toHaveBeenCalled();
    });
  });
});
