import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ActiveSubscriptionGuard } from './active-subscription.guard';
import { SubscriptionStatus } from '../../plan/entities/organization-subscription.entity';

describe('ActiveSubscriptionGuard (Read-Only on Expiry)', () => {
  let reflector: any;
  let subRepo: any;
  let jwtService: any;
  let config: any;
  let guard: ActiveSubscriptionGuard;

  const makeCtx = (req: {
    method: string;
    originalUrl: string;
    headers?: Record<string, string>;
    user?: any;
  }): ExecutionContext =>
    ({
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => req,
      }),
    }) as unknown as ExecutionContext;

  beforeEach(() => {
    reflector = { getAllAndOverride: jest.fn(() => false) };
    subRepo = { findLatestStatusByOrganization: jest.fn() };
    jwtService = {
      verifyAsync: jest.fn(async () => ({
        userId: 'u-1',
        organizationId: 'org-1',
        isPlatformAdmin: false,
      })),
    };
    config = { get: jest.fn(() => 'secret') };
    guard = new ActiveSubscriptionGuard(
      reflector as Reflector,
      subRepo,
      jwtService,
      config,
    );
  });

  it('allows GET/HEAD/OPTIONS read requests even when subscription is EXPIRED', async () => {
    subRepo.findLatestStatusByOrganization.mockResolvedValue({
      sub_status: SubscriptionStatus.EXPIRED,
    });

    const allowed = await guard.canActivate(
      makeCtx({
        method: 'GET',
        originalUrl: '/api/v1/employees',
        headers: { authorization: 'Bearer tok' },
      }),
    );
    expect(allowed).toBe(true);
  });

  it('blocks POST/PUT/PATCH/DELETE mutating requests with 403 SUBSCRIPTION_EXPIRED when expired', async () => {
    subRepo.findLatestStatusByOrganization.mockResolvedValue({
      sub_status: SubscriptionStatus.EXPIRED,
    });

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      await expect(
        guard.canActivate(
          makeCtx({
            method,
            originalUrl: '/api/v1/employees',
            headers: { authorization: 'Bearer tok' },
          }),
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
  });

  it('blocks writes when GRACE period has also passed', async () => {
    subRepo.findLatestStatusByOrganization.mockResolvedValue({
      sub_status: SubscriptionStatus.GRACE,
      grace_period_ends_at: new Date(Date.now() - 3600_000),
    });

    await expect(
      guard.canActivate(
        makeCtx({
          method: 'POST',
          originalUrl: '/api/v1/leave-requests',
          headers: { authorization: 'Bearer tok' },
        }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('allows billing and auth mutations even when subscription is EXPIRED', async () => {
    subRepo.findLatestStatusByOrganization.mockResolvedValue({
      sub_status: SubscriptionStatus.EXPIRED,
    });

    await expect(
      guard.canActivate(
        makeCtx({
          method: 'POST',
          originalUrl: '/api/v1/billing/payments/initiate',
          headers: { authorization: 'Bearer tok' },
        }),
      ),
    ).resolves.toBe(true);

    await expect(
      guard.canActivate(
        makeCtx({
          method: 'POST',
          originalUrl: '/api/v1/auth/logout',
          headers: { authorization: 'Bearer tok' },
        }),
      ),
    ).resolves.toBe(true);
  });

  it('allows writes when subscription is ACTIVE or user is platform admin', async () => {
    subRepo.findLatestStatusByOrganization.mockResolvedValue({
      sub_status: SubscriptionStatus.ACTIVE,
    });

    await expect(
      guard.canActivate(
        makeCtx({
          method: 'POST',
          originalUrl: '/api/v1/employees',
          headers: { authorization: 'Bearer tok' },
        }),
      ),
    ).resolves.toBe(true);

    subRepo.findLatestStatusByOrganization.mockResolvedValue({
      sub_status: SubscriptionStatus.EXPIRED,
    });
    jwtService.verifyAsync.mockResolvedValue({
      userId: 'pa-1',
      organizationId: 'org-1',
      isPlatformAdmin: true,
    });

    await expect(
      guard.canActivate(
        makeCtx({
          method: 'POST',
          originalUrl: '/api/v1/employees',
          headers: { authorization: 'Bearer tok' },
        }),
      ),
    ).resolves.toBe(true);
  });
});
