import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AccessGuard } from '../src/core/guards/access.guard';
import { JwtAuthGuard } from '../src/core/guards/jwt-auth.guard';
import { SessionRepository } from '../src/modules/auth/repositories/session.repository';
import { JwtStrategy } from '../src/modules/auth/strategies/jwt.strategy';
import { PermissionResolverService } from '../src/modules/rbac/services/permission-resolver.service';
import { RoleController } from '../src/modules/role/controllers/role.controller';
import { RoleService } from '../src/modules/role/services/role.service';
import { initHttpE2eApp } from './helpers/create-e2e-app';

const JWT_SECRET = 'e2e-test-jwt-secret';
const VALID_UUID = '550e8400-e29b-41d4-a716-446655440000';

describe('JWT Auth + RBAC AccessGuard + RoleController (e2e)', () => {
  let app: INestApplication<App>;
  let jwtService: JwtService;
  let sessionRepository: { findById: jest.Mock };
  let permissionResolver: { hasPermission: jest.Mock };
  let roleService: {
    findAll: jest.Mock;
    findOne: jest.Mock;
    create: jest.Mock;
  };

  beforeEach(async () => {
    sessionRepository = {
      findById: jest.fn().mockResolvedValue({
        id: 'sess-1',
        logout_time: null,
        expires_at: new Date(Date.now() + 60_000),
      }),
    };
    permissionResolver = {
      hasPermission: jest.fn().mockResolvedValue(true),
    };
    roleService = {
      findAll: jest.fn().mockResolvedValue({ data: [], meta: { total: 0 } }),
      findOne: jest
        .fn()
        .mockResolvedValue({ id: VALID_UUID, name: 'HR Admin' }),
      create: jest.fn().mockResolvedValue({ id: VALID_UUID, name: 'Reviewer' }),
    };

    const moduleFixture = await Test.createTestingModule({
      imports: [
        PassportModule.register({ defaultStrategy: 'jwt' }),
        JwtModule.register({ secret: JWT_SECRET }),
      ],
      controllers: [RoleController],
      providers: [
        JwtStrategy,
        JwtAuthGuard,
        AccessGuard,
        {
          provide: ConfigService,
          useValue: new ConfigService({ auth: { JWT_SECRET } }),
        },
        { provide: SessionRepository, useValue: sessionRepository },
        { provide: PermissionResolverService, useValue: permissionResolver },
        { provide: RoleService, useValue: roleService },
      ],
    }).compile();

    jwtService = moduleFixture.get(JwtService);
    app = await initHttpE2eApp(moduleFixture);
  });

  afterEach(async () => {
    await app.close();
  });

  const signToken = (overrides: Record<string, unknown> = {}) =>
    jwtService.sign({
      userId: 'usr-1',
      sessionId: 'sess-1',
      enterpriseId: 'ent-1',
      organizationId: 'org-1',
      appId: VALID_UUID,
      isPlatformAdmin: false,
      ...overrides,
    });

  it('returns 401 Unauthorized when Bearer token is missing or session is logged out', async () => {
    await request(app.getHttpServer()).get('/api/v1/roles').expect(401);

    sessionRepository.findById.mockResolvedValueOnce({
      id: 'sess-1',
      logout_time: new Date(),
      expires_at: new Date(Date.now() + 60_000),
    });

    await request(app.getHttpServer())
      .get('/api/v1/roles')
      .set('Authorization', `Bearer ${signToken()}`)
      .expect(401);
  });

  it('returns 403 Forbidden when AccessGuard denies permission and allows platform admin bypass', async () => {
    permissionResolver.hasPermission.mockResolvedValueOnce(false);

    const forbidden = await request(app.getHttpServer())
      .get('/api/v1/roles')
      .set('Authorization', `Bearer ${signToken()}`)
      .expect(403);

    expect(forbidden.body.message).toContain(
      'You do not have permission to perform [view]',
    );
    expect(roleService.findAll).not.toHaveBeenCalled();

    const adminRes = await request(app.getHttpServer())
      .get('/api/v1/roles')
      .set('Authorization', `Bearer ${signToken({ isPlatformAdmin: true })}`)
      .expect(200);

    expect(adminRes.body.success).toBe(true);
    expect(roleService.findAll).toHaveBeenCalledTimes(1);
  });

  it('validates DTOs and UUID params and passes decoded @LoggedInUser() on success', async () => {
    const token = signToken();

    await request(app.getHttpServer())
      .get('/api/v1/roles/not-a-uuid')
      .set('Authorization', `Bearer ${token}`)
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/v1/roles')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'X', app_id: 'invalid-uuid' })
      .expect(400);

    const created = await request(app.getHttpServer())
      .post('/api/v1/roles')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Payroll Reviewer', app_id: VALID_UUID })
      .expect(201);

    expect(created.body.success).toBe(true);
    expect(created.body.data.name).toBe('Reviewer');
    expect(roleService.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Payroll Reviewer', app_id: VALID_UUID }),
      expect.objectContaining({
        userId: 'usr-1',
        organizationId: 'org-1',
        enterpriseId: 'ent-1',
      }),
    );
  });
});
