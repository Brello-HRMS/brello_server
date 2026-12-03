import { AuditContextService } from './audit-context.service';

describe('AuditContextService', () => {
  let service: AuditContextService;

  beforeEach(() => {
    service = new AuditContextService();
  });

  it('returns undefined when accessed outside an active run context', () => {
    expect(service.getContext()).toBeUndefined();
  });

  it('provides context inside run() and cleans up afterward', () => {
    const ctx = {
      actorId: 'user-1',
      isPlatformAdmin: false,
      enterpriseId: 'ent-1',
      organizationId: 'org-1',
      ip: '127.0.0.1',
      userAgent: 'Jest',
    };

    let captured: ReturnType<AuditContextService['getContext']>;
    service.run(ctx, () => {
      captured = service.getContext();
    });

    expect(captured).toEqual(ctx);
    expect(service.getContext()).toBeUndefined();
  });

  it('mutates preValue and bulkEntities only when inside an active context', () => {
    expect(() => service.setPreValue({ name: 'ignored' })).not.toThrow();
    expect(() =>
      service.setBulkEntities([{ id: '1', displayName: 'One' }]),
    ).not.toThrow();

    const ctx = {
      actorId: 'user-1',
      isPlatformAdmin: false,
      enterpriseId: 'ent-1',
      organizationId: 'org-1',
    };

    service.run(ctx, () => {
      service.setPreValue({ status: 'ACTIVE' });
      service.setBulkEntities([
        { id: 'e-1', displayName: 'Alice' },
        { id: 'e-2' },
      ]);

      expect(service.getContext()?.preValue).toEqual({ status: 'ACTIVE' });
      expect(service.getContext()?.bulkEntities).toEqual([
        { id: 'e-1', displayName: 'Alice' },
        { id: 'e-2' },
      ]);
    });
  });

  it('isolates context across async boundaries and concurrent runs', async () => {
    const results: Array<string | undefined> = [];

    await Promise.all([
      new Promise<void>((resolve) => {
        service.run(
          {
            actorId: 'actor-A',
            isPlatformAdmin: false,
            enterpriseId: 'ent-1',
            organizationId: 'org-A',
          },
          () => {
            void Promise.resolve().then(() => {
              service.setPreValue({ who: 'A' });
              results.push(service.getContext()?.actorId);
              expect(service.getContext()?.preValue).toEqual({ who: 'A' });
              resolve();
            });
          },
        );
      }),
      new Promise<void>((resolve) => {
        service.run(
          {
            actorId: 'actor-B',
            isPlatformAdmin: true,
            enterpriseId: 'ent-2',
            organizationId: 'org-B',
          },
          () => {
            void Promise.resolve().then(() => {
              service.setPreValue({ who: 'B' });
              results.push(service.getContext()?.actorId);
              expect(service.getContext()?.preValue).toEqual({ who: 'B' });
              resolve();
            });
          },
        );
      }),
    ]);

    expect(results.sort()).toEqual(['actor-A', 'actor-B']);
    expect(service.getContext()).toBeUndefined();
  });
});
