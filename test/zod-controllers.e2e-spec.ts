import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AccessGuard } from '../src/core/guards/access.guard';
import { JwtAuthGuard } from '../src/core/guards/jwt-auth.guard';
import { AuditController } from '../src/modules/audit/controllers/audit.controller';
import { AuditService } from '../src/modules/audit/services/audit.service';
import { SessionRepository } from '../src/modules/auth/repositories/session.repository';
import { JwtStrategy } from '../src/modules/auth/strategies/jwt.strategy';
import { HolidayCalendarController } from '../src/modules/holiday/controllers/holiday-calendar.controller';
import { HolidayCalendarService } from '../src/modules/holiday/services/holiday-calendar.service';
import { PermissionResolverService } from '../src/modules/rbac/services/permission-resolver.service';
import { TimesheetController } from '../src/modules/timesheet/controllers/timesheet.controller';
import { TimesheetService } from '../src/modules/timesheet/services/timesheet.service';
import { initHttpE2eApp } from './helpers/create-e2e-app';

const JWT_SECRET = 'e2e-zod-secret';
const VALID_UUID = '550e8400-e29b-41d4-a716-446655440000';

describe('ZodValidationPipe on Critical Backend Controllers (e2e)', () => {
  let app: INestApplication<App>;
  let jwtService: JwtService;
  let calendarService: { clone: jest.Mock };
  let timesheetService: { submitEntries: jest.Mock; rejectEntry: jest.Mock };
  let auditService: { getStatsByOrg: jest.Mock };

  beforeEach(async () => {
    calendarService = {
      clone: jest.fn().mockResolvedValue({ id: VALID_UUID, name: '2027' }),
    };
    timesheetService = {
      submitEntries: jest.fn().mockResolvedValue({ submitted_count: 1 }),
      rejectEntry: jest.fn().mockResolvedValue({ success: true }),
    };
    auditService = {
      getStatsByOrg: jest.fn().mockResolvedValue({ total: 0 }),
    };

    const moduleFixture = await Test.createTestingModule({
      imports: [
        PassportModule.register({ defaultStrategy: 'jwt' }),
        JwtModule.register({ secret: JWT_SECRET }),
      ],
      controllers: [
        HolidayCalendarController,
        TimesheetController,
        AuditController,
      ],
      providers: [
        JwtStrategy,
        JwtAuthGuard,
        AccessGuard,
        {
          provide: ConfigService,
          useValue: new ConfigService({ auth: { JWT_SECRET } }),
        },
        {
          provide: SessionRepository,
          useValue: {
            findById: jest.fn().mockResolvedValue({
              id: 'sess-1',
              logout_time: null,
              expires_at: new Date(Date.now() + 60_000),
            }),
          },
        },
        {
          provide: PermissionResolverService,
          useValue: { hasPermission: jest.fn().mockResolvedValue(true) },
        },
        { provide: HolidayCalendarService, useValue: calendarService },
        { provide: TimesheetService, useValue: timesheetService },
        { provide: AuditService, useValue: auditService },
      ],
    }).compile();

    jwtService = moduleFixture.get(JwtService);
    app = await initHttpE2eApp(moduleFixture);
  });

  afterEach(async () => {
    await app.close();
  });

  const authHeader = () =>
    `Bearer ${jwtService.sign({
      userId: 'usr-1',
      sessionId: 'sess-1',
      enterpriseId: 'ent-1',
      organizationId: 'org-1',
      appId: VALID_UUID,
      isPlatformAdmin: false,
    })}`;

  it('rejects whitespace/out-of-range holiday calendar clone payloads via ZodValidationPipe', async () => {
    await request(app.getHttpServer())
      .post(`/api/v1/holidays/calendars/${VALID_UUID}/clone`)
      .set('Authorization', authHeader())
      .send({ name: '   ', year: 1800 })
      .expect(400);

    expect(calendarService.clone).not.toHaveBeenCalled();

    await request(app.getHttpServer())
      .post(`/api/v1/holidays/calendars/${VALID_UUID}/clone`)
      .set('Authorization', authHeader())
      .send({ name: '  HQ 2027  ', year: '2027', set_active: true })
      .expect(201);

    expect(calendarService.clone).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'org-1' }),
      VALID_UUID,
      { name: 'HQ 2027', year: 2027, set_active: true },
    );
  });

  it('rejects invalid timesheet submit ranges & non-UUIDs via ZodValidationPipe', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/timesheet/submit')
      .set('Authorization', authHeader())
      .send({ from_date: '2026-06-20', to_date: '2026-06-10' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/v1/timesheet/submit')
      .set('Authorization', authHeader())
      .send({ ids: ['not-a-uuid'] })
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/v1/timesheet/submit')
      .set('Authorization', authHeader())
      .send({ ids: [VALID_UUID] })
      .expect(200);

    expect(timesheetService.submitEntries).toHaveBeenCalledTimes(1);
  });

  it('rejects inverted audit stats date ranges via ZodValidationPipe', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/audit-logs/stats?date_from=2026-08-10&date_to=2026-08-01')
      .set('Authorization', authHeader())
      .expect(400);

    await request(app.getHttpServer())
      .get('/api/v1/audit-logs/stats?date_from=2026-08-01&date_to=2026-08-10')
      .set('Authorization', authHeader())
      .expect(200);

    expect(auditService.getStatsByOrg).toHaveBeenCalledWith(
      'org-1',
      '2026-08-01',
      '2026-08-10',
    );
  });
});
