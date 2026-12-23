import { ForbiddenException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { AccessGuard } from './access.guard';

describe('AccessGuard', () => {
  const user = {
    userId: 'u-1',
    organizationId: 'org-1',
    appId: 'app-1',
    isPlatformAdmin: false,
  };
  const ctx = {
    getHandler: () => undefined,
    getClass: () => undefined,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;

  const make = (actionName: string | string[], granted: string[]) => {
    const reflector = {
      getAllAndOverride: () => ({ moduleCode: 'WORK_BOARD', actionName }),
    } as unknown as Reflector;
    const resolver = {
      hasPermission: jest.fn(async (_u: unknown, _m: string, a: string) =>
        granted.includes(a),
      ),
    };
    return new AccessGuard(reflector, resolver as never);
  };

  it('allows when any of several listed actions is granted', async () => {
    await expect(
      make(['update', 'edit'], ['edit']).canActivate(ctx),
    ).resolves.toBe(true);
  });

  it('still accepts a single action name', async () => {
    await expect(make('view', ['view']).canActivate(ctx)).resolves.toBe(true);
  });

  it('denies when none of the listed actions is granted', async () => {
    await expect(
      make(['update', 'edit'], ['view']).canActivate(ctx),
    ).rejects.toThrow(ForbiddenException);
  });
});
