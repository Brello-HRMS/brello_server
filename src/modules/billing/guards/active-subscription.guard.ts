import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { OrganizationSubscriptionRepository } from '../../plan/repositories/organization-subscription.repository';
import { SubscriptionStatus } from '../../plan/entities/organization-subscription.entity';
import { IS_PUBLIC_KEY } from '../../../common/decorators/public.decorator';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const ALWAYS_ALLOWED_PATH_SEGMENTS = [
  '/auth/',
  '/billing/',
  '/leads/',
  '/offer/portal/',
  '/platform-admin',
];

// Enforces read-only mode when an organization's subscription is EXPIRED:
// all read operations (GET/HEAD/OPTIONS) remain available, while mutating
// operations (POST/PUT/PATCH/DELETE) outside auth & billing are blocked.
@Injectable()
export class ActiveSubscriptionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly subRepo: OrganizationSubscriptionRepository,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<{
      method?: string;
      originalUrl?: string;
      url?: string;
      headers?: Record<string, string | string[] | undefined>;
      user?: Partial<JwtPayload>;
    }>();

    const method = (req.method ?? 'GET').toUpperCase();
    if (READ_METHODS.has(method)) return true;

    const reqPath = (req.originalUrl ?? req.url ?? '').toLowerCase();
    if (ALWAYS_ALLOWED_PATH_SEGMENTS.some((seg) => reqPath.includes(seg))) {
      return true;
    }

    const user = await this.resolveUser(req);
    if (!user?.organizationId || user.isPlatformAdmin) return true;

    const sub = await this.subRepo.findLatestStatusByOrganization(
      user.organizationId,
    );
    if (!sub) return true;

    const now = new Date();
    const isExpired =
      sub.sub_status === SubscriptionStatus.EXPIRED ||
      (sub.sub_status === SubscriptionStatus.GRACE &&
        !!sub.grace_period_ends_at &&
        new Date(sub.grace_period_ends_at) < now);

    if (isExpired) {
      throw new ForbiddenException({
        errorCode: 'SUBSCRIPTION_EXPIRED',
        message:
          'Your Brello subscription has expired. Only read access is available — renew your plan to create or modify records.',
        renew_url: '/billing/plan',
      });
    }
    return true;
  }

  private async resolveUser(req: {
    headers?: Record<string, string | string[] | undefined>;
    user?: Partial<JwtPayload>;
  }): Promise<Partial<JwtPayload> | null> {
    if (req.user?.organizationId) return req.user;

    const authHeader = req.headers?.authorization;
    const raw = Array.isArray(authHeader) ? authHeader[0] : authHeader;
    if (!raw || !raw.startsWith('Bearer ')) return null;

    const token = raw.slice(7).trim();
    if (!token) return null;

    try {
      const secret =
        this.config.get<string>('auth.JWT_SECRET') || 'default-secret';
      return await this.jwtService.verifyAsync<JwtPayload>(token, { secret });
    } catch {
      return null;
    }
  }
}
