import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { AuthController } from '../src/modules/auth/controllers/auth.controller';
import { AuthService } from '../src/modules/auth/services/auth.service';
import { CookieService } from '../src/modules/auth/services/cookie.service';
import { initHttpE2eApp } from './helpers/create-e2e-app';

describe('Auth HTTP Controller & Security Pipeline (e2e)', () => {
  let app: INestApplication<App>;
  let authService: {
    loginWithPassword: jest.Mock;
    loginSendOtp: jest.Mock;
  };

  beforeEach(async () => {
    authService = {
      loginWithPassword: jest.fn().mockResolvedValue({
        access_token: 'e2e-access-token',
        refresh_token: 'e2e-refresh-token',
        user: { id: 'usr-1', email: 'admin@acme.com' },
      }),
      loginSendOtp: jest.fn().mockResolvedValue(undefined),
    };

    const moduleFixture = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60000, limit: 100 }])],
      controllers: [AuthController],
      providers: [
        CookieService,
        { provide: AuthService, useValue: authService },
        {
          provide: ConfigService,
          useValue: new ConfigService({
            cookie: {
              refreshTokenName: 'refresh_token',
              httpOnly: true,
              secure: false,
              sameSite: 'strict',
              path: '/api/v1/auth',
              maxAgeDays: 7,
              domain: '',
            },
          }),
        },
      ],
    }).compile();

    app = await initHttpE2eApp(moduleFixture);
  });

  afterEach(async () => {
    await app.close();
  });

  it('rejects invalid email and non-whitelisted fields via global ValidationPipe', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'not-an-email', password: '', unexpected: true })
      .expect(400);

    expect(res.body.statusCode).toBe(400);
    expect(Array.isArray(res.body.message)).toBe(true);
    expect(authService.loginWithPassword).not.toHaveBeenCalled();
  });

  it('sets HttpOnly refresh cookie and returns TransformInterceptor envelope on valid login', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'admin@acme.com', password: 'Password@123' })
      .expect(200);

    expect(res.body.success).toBe(true);
    expect(res.body.data.access_token).toBe('e2e-access-token');
    expect(res.body.data.refresh_token).toBeUndefined();

    const setCookieHeader = res.headers['set-cookie'] as unknown as string[];
    expect(setCookieHeader?.[0]).toContain('refresh_token=e2e-refresh-token');
    expect(setCookieHeader?.[0]).toContain('HttpOnly');
  });

  it('enforces ThrottlerGuard rate limit after 5 OTP send requests', async () => {
    for (let i = 0; i < 5; i += 1) {
      await request(app.getHttpServer())
        .post('/api/v1/auth/login/send-otp')
        .send({ email: 'asha@acme.com' })
        .expect(204);
    }

    await request(app.getHttpServer())
      .post('/api/v1/auth/login/send-otp')
      .send({ email: 'asha@acme.com' })
      .expect(429);
  });
});
