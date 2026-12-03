import { AuditService } from './audit.service';
import { AuditLogRepository } from '../repositories/audit-log.repository';
import { AuditActorResolver } from './audit-actor-resolver.service';
import { AuditContextService } from './audit-context.service';
import { CreateAuditLogDto } from '../dto/create-audit-log.dto';
import {
  AuditLogQueryDto,
  PlatformAuditLogQueryDto,
} from '../dto/audit-log-query.dto';

describe('AuditService', () => {
  let auditRepo: {
    insert: jest.Mock;
    findByOrg: jest.Mock;
    findByPlatform: jest.Mock;
    findEntityHistory: jest.Mock;
    getStatsByOrg: jest.Mock;
    getPlatformStats: jest.Mock;
    getFilterOptions: jest.Mock;
  };
  let actorResolver: {
    resolve: jest.Mock;
  };
  let auditContext: {
    getContext: jest.Mock;
  };
  let service: AuditService;

  beforeEach(() => {
    auditRepo = {
      insert: jest.fn().mockResolvedValue(undefined),
      findByOrg: jest.fn().mockResolvedValue({ items: [], total: 0 }),
      findByPlatform: jest.fn().mockResolvedValue({ items: [], total: 0 }),
      findEntityHistory: jest.fn().mockResolvedValue([]),
      getStatsByOrg: jest.fn().mockResolvedValue({}),
      getPlatformStats: jest.fn().mockResolvedValue({}),
      getFilterOptions: jest.fn().mockResolvedValue({}),
    };
    actorResolver = {
      resolve: jest.fn().mockResolvedValue({
        name: 'Asha Rao',
        email: 'asha@brello.io',
      }),
    };
    auditContext = {
      getContext: jest.fn().mockReturnValue(undefined),
    };

    service = new AuditService(
      auditRepo as unknown as AuditLogRepository,
      actorResolver as unknown as AuditActorResolver,
      auditContext as unknown as AuditContextService,
    );
  });

  describe('log', () => {
    const baseDto = {
      actor_id: 'user-1',
      action: 'UPDATE',
      entity_type: 'department',
      entity_id: 'dept-1',
      old_value: { name: 'Old' },
      new_value: { name: 'New' },
      ip_address: '10.0.0.1',
      user_agent: 'ManualAgent',
    } as unknown as CreateAuditLogDto;

    it('resolves actor and inserts audit log with dto fields when no context exists', async () => {
      await service.log(baseDto);

      expect(actorResolver.resolve).toHaveBeenCalledWith('user-1');
      expect(auditRepo.insert).toHaveBeenCalledWith({
        ...baseDto,
        actor_name: 'Asha Rao',
        actor_email: 'asha@brello.io',
        old_value: { name: 'Old' },
        ip_address: '10.0.0.1',
        user_agent: 'ManualAgent',
      });
    });

    it('prefers preValue, ip, and userAgent from auditContext over dto values', async () => {
      auditContext.getContext.mockReturnValueOnce({
        actorId: 'user-1',
        isPlatformAdmin: false,
        enterpriseId: 'ent-1',
        organizationId: 'org-1',
        preValue: { name: 'ContextOld' },
        ip: '192.168.1.5',
        userAgent: 'Mozilla/5.0',
      });

      await service.log(baseDto);

      expect(auditRepo.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          old_value: { name: 'ContextOld' },
          ip_address: '192.168.1.5',
          user_agent: 'Mozilla/5.0',
        }),
      );
    });

    it('swallows errors when actorResolver or auditRepo fails', async () => {
      actorResolver.resolve.mockRejectedValueOnce(new Error('DB down'));

      await expect(service.log(baseDto)).resolves.toBeUndefined();

      auditRepo.insert.mockRejectedValueOnce(new Error('Insert failed'));
      await expect(service.log(baseDto)).resolves.toBeUndefined();
    });
  });

  describe('logBatch', () => {
    it('logs every entry and settles even if one rejects', async () => {
      actorResolver.resolve
        .mockRejectedValueOnce(new Error('fail first'))
        .mockResolvedValueOnce({ name: 'Bob', email: 'bob@brello.io' });

      await expect(
        service.logBatch([
          { actor_id: 'u-1', action: 'CREATE' } as unknown as CreateAuditLogDto,
          { actor_id: 'u-2', action: 'DELETE' } as unknown as CreateAuditLogDto,
        ]),
      ).resolves.toBeUndefined();

      expect(auditRepo.insert).toHaveBeenCalledTimes(1);
      expect(auditRepo.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_id: 'u-2',
          actor_name: 'Bob',
          actor_email: 'bob@brello.io',
        }),
      );
    });
  });

  describe('query methods', () => {
    it('findByOrg returns items and calculated pagination with defaults', async () => {
      const items = [{ id: 'log-1' }];
      auditRepo.findByOrg.mockResolvedValueOnce({ items, total: 45 });

      const res = await service.findByOrg('org-1', {} as AuditLogQueryDto);

      expect(auditRepo.findByOrg).toHaveBeenCalledWith('org-1', {});
      expect(res).toEqual({
        items,
        pagination: { page: 1, limit: 20, total: 45, total_pages: 3 },
      });
    });

    it('findByPlatform returns items and custom pagination', async () => {
      const items = [{ id: 'log-2' }];
      auditRepo.findByPlatform.mockResolvedValueOnce({ items, total: 25 });
      const query = { page: 2, limit: 10 } as PlatformAuditLogQueryDto;

      const res = await service.findByPlatform(query);

      expect(auditRepo.findByPlatform).toHaveBeenCalledWith(query);
      expect(res).toEqual({
        items,
        pagination: { page: 2, limit: 10, total: 25, total_pages: 3 },
      });
    });

    it('delegates findEntityHistory, getStatsByOrg, getPlatformStats, and getFilterOptions', async () => {
      await service.findEntityHistory('org-1', 'client', 'c-1');
      expect(auditRepo.findEntityHistory).toHaveBeenCalledWith(
        'org-1',
        'client',
        'c-1',
      );

      await service.getStatsByOrg('org-1', '2026-01-01', '2026-01-31');
      expect(auditRepo.getStatsByOrg).toHaveBeenCalledWith(
        'org-1',
        '2026-01-01',
        '2026-01-31',
      );

      await service.getPlatformStats('2026-01-01', '2026-01-31');
      expect(auditRepo.getPlatformStats).toHaveBeenCalledWith(
        '2026-01-01',
        '2026-01-31',
      );

      await service.getFilterOptions('org-1');
      expect(auditRepo.getFilterOptions).toHaveBeenCalledWith('org-1');

      await service.getFilterOptions();
      expect(auditRepo.getFilterOptions).toHaveBeenCalledWith(undefined);
    });
  });
});
