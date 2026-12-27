import {
  ExecutionContext,
  ForbiddenException,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';

import { PayrollController } from './controllers/payroll.controller';
import { PayrollRunController } from './controllers/payroll-run.controller';
import { PayrollPayslipController } from './controllers/payroll-payslip.controller';

import { PayrollService } from './services/payroll.service';
import { ComponentMasterService } from './services/component-master.service';
import { PfConfigService } from './services/pf-config.service';
import { SalaryTemplateEngine } from './services/salary-template.service';
import { EmployeeSalaryEngine } from './services/employee-salary.service';
import { DryRunEngine } from './services/dry-run.service';
import { ChangePropagationService } from './services/change-propagation.service';
import { PayrollRunService } from './services/payroll-run.service';
import { PayrollPreparationService } from './services/payroll-preparation.service';
import { PayrollProcessingService } from './services/payroll-processing.service';
import { PayrollAdjustmentService } from './services/payroll-adjustment.service';
import { PayrollCalculationEngine } from './services/payroll-calculation.service';
import { PayslipService } from './services/payslip.service';
import { PayslipPdfService } from './services/payslip-pdf.service';

import { PayrollSetting } from './entities/payroll-setting.entity';
import { PayrollComponent } from './entities/payroll-component.entity';
import { SalaryTemplate } from './entities/salary-template.entity';
import { SalaryTemplateComponent } from './entities/salary-template-component.entity';
import { PfConfig } from './entities/pf-config.entity';

import { EmployeeSalaryRepository } from './repositories/employee-salary.repository';
import { PayrollRunRepository } from './repositories/payroll-run.repository';
import { PayrollRunItemRepository } from './repositories/payroll-run-item.repository';
import { PayrollAdjustmentRepository } from './repositories/payroll-adjustment.repository';
import { PayrollReimbursementRepository } from './repositories/payroll-reimbursement.repository';
import { PayrollSourceRepository } from './repositories/payroll-source.repository';
import { PayrollCalculateService } from './services/payroll-calculate.service';

import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { AccessGuard } from '../../core/guards/access.guard';
import { AuditContextService } from '../audit/services/audit-context.service';
import { NotificationService } from '../notification/services/notification.service';
import { StorageService } from '../document/services/storage.service';
import { HttpExceptionFilter } from '../../common/filters/http-exception.filter';
import { TransformInterceptor } from '../../common/interceptors/transform.interceptor';
import {
  AdjustmentType,
  AttendanceCutoffType,
  FinancialMonth,
  PayrollFrequency,
  PayrollItemStatus,
  PayrollRunStatus,
  PayoutStatus,
  PayoutType,
} from './enums/payroll.enum';

describe('Payroll Lifecycle & Config (Integration)', () => {
  let app: INestApplication;

  const ORG_ID = '11111111-1111-4111-8111-111111111111';
  const ENT_ID = '22222222-2222-4222-8222-222222222222';
  const ADMIN_ID = '33333333-3333-4333-8333-333333333333';
  const EMP_ID = '44444444-4444-4444-8444-444444444444';

  let idSeq = 1;
  const nextUuid = () =>
    `99999999-9999-4999-8999-${String(idSeq++).padStart(12, '0')}`;

  let settings: any[];
  let components: any[];
  let templates: any[];
  let pfConfigs: any[];
  let salaries: any[];
  let runs: any[];
  let runItems: any[];
  let adjustments: any[];
  let storedFiles: Record<string, Buffer>;
  let sentNotifications: any[];

  beforeEach(async () => {
    idSeq = 1;
    settings = [];
    components = [];
    templates = [];
    pfConfigs = [];
    salaries = [];
    runs = [];
    runItems = [];
    adjustments = [];
    storedFiles = {};
    sentNotifications = [];

    const moduleRef = await Test.createTestingModule({
      controllers: [
        PayrollController,
        PayrollRunController,
        PayrollPayslipController,
      ],
      providers: [
        PayrollService,
        ComponentMasterService,
        PfConfigService,
        SalaryTemplateEngine,
        EmployeeSalaryEngine,
        DryRunEngine,
        ChangePropagationService,
        PayrollRunService,
        PayrollPreparationService,
        PayrollProcessingService,
        PayrollCalculateService,
        PayrollAdjustmentService,
        PayrollCalculationEngine,
        PayslipService,
        PayslipPdfService,
        {
          provide: getRepositoryToken(PayrollSetting),
          useValue: {
            findOne: jest.fn(
              async ({ where }: any) =>
                settings.find(
                  (s) =>
                    s.enterprise_id === where.enterprise_id &&
                    s.organization_id === where.organization_id,
                ) ?? null,
            ),
            create: jest.fn((d: any) => ({ id: nextUuid(), ...d })),
            merge: jest.fn((t: any, p: any) => Object.assign(t, p)),
            save: jest.fn(async (s: any) => {
              if (!settings.includes(s)) settings.push(s);
              return s;
            }),
          },
        },
        {
          provide: getRepositoryToken(PayrollComponent),
          useValue: {
            findOne: jest.fn(
              async ({ where }: any) =>
                components.find((c) =>
                  Object.entries(where).every(([k, v]) => c[k] === v),
                ) ?? null,
            ),
            find: jest.fn(async ({ where }: any) =>
              components.filter((c) =>
                Object.entries(where).every(([k, v]) => c[k] === v),
              ),
            ),
            create: jest.fn((d: any) => ({
              id: nextUuid(),
              is_active: true,
              ...d,
            })),
            merge: jest.fn((t: any, p: any) => Object.assign(t, p)),
            save: jest.fn(async (c: any) => {
              if (!components.includes(c)) components.push(c);
              return c;
            }),
            update: jest.fn(async (id: string, patch: any) => {
              const target = components.find((c) => c.id === id);
              if (target) Object.assign(target, patch);
            }),
            remove: jest.fn(async (c: any) => {
              components = components.filter((x) => x.id !== c.id);
            }),
          },
        },
        {
          provide: getRepositoryToken(SalaryTemplate),
          useValue: {
            findOne: jest.fn(async ({ where }: any) => {
              const tpl = templates.find((t) => t.id === where.id);
              if (!tpl) return null;
              return {
                ...tpl,
                components: (tpl.components ?? []).map((tc: any) => {
                  const comp = components.find((c) => c.id === tc.component_id);
                  const baseComp = comp?.calculate_from
                    ? components.find((b) => b.id === comp.calculate_from)
                    : undefined;
                  return {
                    ...tc,
                    component: comp
                      ? { ...comp, base_component: baseComp }
                      : undefined,
                  };
                }),
              };
            }),
            find: jest.fn(async ({ where }: any) =>
              templates.filter(
                (t) =>
                  t.enterprise_id === where.enterprise_id &&
                  t.organization_id === where.organization_id,
              ),
            ),
            create: jest.fn((d: any) => ({ id: nextUuid(), ...d })),
            save: jest.fn(async (t: any) => {
              if (!templates.includes(t)) templates.push(t);
              return t;
            }),
            remove: jest.fn(async (t: any) => {
              templates = templates.filter((x) => x.id !== t.id);
            }),
          },
        },
        {
          provide: getRepositoryToken(SalaryTemplateComponent),
          useValue: {
            findOne: jest.fn(async () => null),
            find: jest.fn(async () => []),
            delete: jest.fn(async () => undefined),
            create: jest.fn((d: any) => ({ id: nextUuid(), ...d })),
          },
        },
        {
          provide: getRepositoryToken(PfConfig),
          useValue: {
            findOne: jest.fn(
              async ({ where }: any) =>
                pfConfigs.find(
                  (p) =>
                    p.enterprise_id === where.enterprise_id &&
                    p.organization_id === where.organization_id &&
                    p.effective_to === null,
                ) ?? null,
            ),
            create: jest.fn((d: any) => ({
              id: nextUuid(),
              effective_to: null,
              ...d,
            })),
            save: jest.fn(async (p: any) => {
              if (!pfConfigs.includes(p)) pfConfigs.push(p);
              return p;
            }),
            find: jest.fn(async ({ where }: any) =>
              pfConfigs.filter(
                (p) =>
                  p.enterprise_id === where.enterprise_id &&
                  p.organization_id === where.organization_id,
              ),
            ),
          },
        },
        {
          provide: EmployeeSalaryRepository,
          useValue: {
            createNewVersion: jest.fn(async (input: any) => {
              salaries
                .filter((s) => s.user_id === input.user_id)
                .forEach((s) => (s.is_active = false));
              const version =
                salaries.filter((s) => s.user_id === input.user_id).length + 1;
              const rec = {
                id: nextUuid(),
                ...input,
                version_number: version,
                is_active: true,
              };
              salaries.push(rec);
              return rec;
            }),
            findActiveSalary: jest.fn(
              async (userId: string) =>
                salaries.find((s) => s.user_id === userId && s.is_active) ??
                null,
            ),
            findSalaryWithComponents: jest.fn(
              async (salaryId: string) =>
                salaries.find((s) => s.id === salaryId) ?? null,
            ),
            findActiveStatutoryOverride: jest.fn(async () => null),
            findSalaryHistory: jest.fn(async (userId: string) =>
              salaries.filter((s) => s.user_id === userId),
            ),
            queryEmployeesList: jest.fn(async () => [
              [
                {
                  id: EMP_ID,
                  fullName: 'Asha Rao',
                  user_profile: { employee_id: 'EMP-001' },
                },
              ],
              1,
            ]),
            findUserWithProfile: jest.fn(async (id: string) =>
              id === EMP_ID
                ? {
                    id: EMP_ID,
                    organization_id: ORG_ID,
                    fullName: 'Asha Rao',
                    user_profile: { employee_id: 'EMP-001' },
                  }
                : null,
            ),
            findComponentsByOrgForPropagation: jest.fn(
              async (_ent: string, _org: string, name: string) =>
                salaries
                  .filter(
                    (s) =>
                      s.is_active &&
                      s.components.some((c: any) => c.component_name === name),
                  )
                  .map((s) => ({ employee_salary: s })),
            ),
          },
        },
        {
          provide: PayrollRunRepository,
          useValue: {
            findByPeriod: jest.fn(
              async (orgId: string, year: number, month: FinancialMonth) =>
                runs.find(
                  (r) =>
                    r.organization_id === orgId &&
                    r.year === year &&
                    r.month === month,
                ) ?? null,
            ),
            findById: jest.fn(
              async (orgId: string, id: string) =>
                runs.find((r) => r.organization_id === orgId && r.id === id) ??
                null,
            ),
            list: jest.fn(async (_ent: string, orgId: string, filter: any) =>
              runs.filter(
                (r) =>
                  r.organization_id === orgId &&
                  (!filter.status || r.run_status === filter.status) &&
                  (!filter.year || r.year === filter.year),
              ),
            ),
            create: jest.fn(async (d: any) => {
              const rec = {
                id: nextUuid(),
                run_status: PayrollRunStatus.DRAFT,
                total_employees: 0,
                total_gross: 0,
                total_deductions: 0,
                total_net: 0,
                total_reimbursement: 0,
                total_employer_contribution: 0,
                is_disbursed: false,
                ...d,
              };
              runs.push(rec);
              return rec;
            }),
            save: jest.fn(async (r: any) => r),
            remove: jest.fn(async (r: any) => {
              runs = runs.filter((x) => x.id !== r.id);
            }),
          },
        },
        {
          provide: PayrollRunItemRepository,
          useValue: {
            findByRunAndUser: jest.fn(
              async (runId: string, userId: string) =>
                runItems.find(
                  (i) => i.payroll_run_id === runId && i.user_id === userId,
                ) ?? null,
            ),
            findById: jest.fn(
              async (orgId: string, runId: string, itemId: string) =>
                runItems.find(
                  (i) =>
                    i.organization_id === orgId &&
                    i.payroll_run_id === runId &&
                    i.id === itemId,
                ) ?? null,
            ),
            list: jest.fn(async (runId: string) => {
              const data = runItems.filter((i) => i.payroll_run_id === runId);
              return { data, total: data.length };
            }),
            findAllByRun: jest.fn(async (runId: string) =>
              runItems.filter((i) => i.payroll_run_id === runId),
            ),
            findLockedForUser: jest.fn(async (orgId: string, userId: string) =>
              runItems
                .filter((i) => {
                  const r = runs.find((run) => run.id === i.payroll_run_id);
                  return (
                    i.organization_id === orgId &&
                    i.user_id === userId &&
                    i.item_status === PayrollItemStatus.PROCESSED &&
                    r?.run_status === PayrollRunStatus.LOCKED
                  );
                })
                .map((i) => ({
                  ...i,
                  payroll_run: runs.find((run) => run.id === i.payroll_run_id),
                })),
            ),
            findLockedItemForUser: jest.fn(
              async (orgId: string, userId: string, itemId: string) => {
                const found = runItems.find(
                  (i) =>
                    i.id === itemId &&
                    i.organization_id === orgId &&
                    i.user_id === userId,
                );
                if (!found) return null;
                const r = runs.find((run) => run.id === found.payroll_run_id);
                if (
                  !r ||
                  r.run_status !== PayrollRunStatus.LOCKED ||
                  found.item_status !== PayrollItemStatus.PROCESSED
                ) {
                  return null;
                }
                return { ...found, payroll_run: r };
              },
            ),
            countByStatus: jest.fn(async (runId: string) => {
              const list = runItems.filter((i) => i.payroll_run_id === runId);
              return {
                [PayrollItemStatus.PENDING]: list.filter(
                  (i) => i.item_status === PayrollItemStatus.PENDING,
                ).length,
                [PayrollItemStatus.PROCESSED]: list.filter(
                  (i) => i.item_status === PayrollItemStatus.PROCESSED,
                ).length,
                [PayrollItemStatus.ERROR]: list.filter(
                  (i) => i.item_status === PayrollItemStatus.ERROR,
                ).length,
              };
            }),
            create: jest.fn((d: any) => ({
              id: nextUuid(),
              payout_status: PayoutStatus.PENDING,
              user: { first_name: 'Asha', last_name: 'Rao' },
              ...d,
            })),
            save: jest.fn(async (i: any) => {
              if (!runItems.includes(i)) runItems.push(i);
              return i;
            }),
            saveMany: jest.fn(async (items: any[]) => {
              for (const i of items)
                if (!runItems.includes(i)) runItems.push(i);
              return items;
            }),
            findByRunKeyedByUser: jest.fn(
              async (runId: string) =>
                new Map(
                  runItems
                    .filter((i) => i.payroll_run_id === runId)
                    .map((i) => [i.user_id, i]),
                ),
            ),
          },
        },
        {
          provide: PayrollAdjustmentRepository,
          useValue: {
            create: jest.fn((d: any) => ({ id: nextUuid(), ...d })),
            save: jest.fn(async (a: any) => {
              adjustments.push(a);
              return a;
            }),
            findById: jest.fn(
              async (orgId: string, runId: string, adjId: string) =>
                adjustments.find(
                  (a) =>
                    a.organization_id === orgId &&
                    a.payroll_run_id === runId &&
                    a.id === adjId,
                ) ?? null,
            ),
            listForUser: jest.fn(async (runId: string, userId: string) =>
              adjustments.filter(
                (a) => a.payroll_run_id === runId && a.user_id === userId,
              ),
            ),
            listAllByRun: jest.fn(async (runId: string) =>
              adjustments.filter((a) => a.payroll_run_id === runId),
            ),
            sumForUser: jest.fn(async (runId: string, userId: string) => {
              const rows = adjustments.filter(
                (a) => a.payroll_run_id === runId && a.user_id === userId,
              );
              return {
                bonus: rows
                  .filter((r) => r.adjustment_type === AdjustmentType.BONUS)
                  .reduce((s, r) => s + Number(r.amount), 0),
                deduction: rows
                  .filter((r) => r.adjustment_type === AdjustmentType.DEDUCTION)
                  .reduce((s, r) => s + Number(r.amount), 0),
              };
            }),
            remove: jest.fn(async (a: any) => {
              adjustments = adjustments.filter((x) => x.id !== a.id);
            }),
          },
        },
        {
          provide: PayrollReimbursementRepository,
          useValue: {
            findIncludable: jest.fn(async () => []),
            stampProcessed: jest.fn(async () => undefined),
            releaseForUser: jest.fn(async () => undefined),
            markPaidForRun: jest.fn(async () => undefined),
          },
        },
        {
          provide: PayrollSourceRepository,
          useValue: {
            findEligibleEmployees: jest.fn(async () => [{ user_id: EMP_ID }]),
            getAttendanceSummary: jest.fn(async () => ({
              no_data: false,
              working_days: 30,
              present_days: 30,
              absent_days: 0,
            })),
            getLeaveSummary: jest.fn(async () => ({
              paid_leave_days: 0,
              unpaid_leave_days: 0,
            })),
            findEmployeesWithPendingAttendance: jest.fn(async () => []),
            findEmployeesWithPendingCorrections: jest.fn(async () => []),
          },
        },
        {
          provide: AuditContextService,
          useValue: { setPreValue: jest.fn() },
        },
        {
          provide: NotificationService,
          useValue: {
            broadcastAllChannels: jest.fn(async (dto: any) => {
              sentNotifications.push(dto);
            }),
            getFrontendUrl: jest.fn(() => 'http://localhost:5173'),
          },
        },
        {
          provide: StorageService,
          useValue: {
            uploadFile: jest.fn(async (buf: Buffer, key: string) => {
              storedFiles[key] = buf;
              return key;
            }),
            generatePresignedDownloadUrl: jest.fn(
              async (key: string) => `https://s3.local/${key}`,
            ),
          },
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: ExecutionContext) => {
          const req = ctx.switchToHttp().getRequest();
          const role = req.headers['x-role'] ?? 'admin';
          req.user = {
            userId: role === 'employee' ? EMP_ID : ADMIN_ID,
            enterpriseId: ENT_ID,
            organizationId: ORG_ID,
            appId: 'app-1',
            isPlatformAdmin: false,
          };
          return true;
        },
      })
      .overrideGuard(AccessGuard)
      .useValue({
        canActivate: (ctx: ExecutionContext) => {
          const req = ctx.switchToHttp().getRequest();
          if (req.headers['x-deny'] === 'true') {
            throw new ForbiddenException('Missing PAYROLL_OVERVIEW permission');
          }
          return true;
        },
      })
      .compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true }),
    );
    app.useGlobalFilters(new HttpExceptionFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('completes config, template creation, salary assignment, payroll run lifecycle, payslip PDF, and employee self-service', async () => {
    // 1. Settings & PF config
    await request(app.getHttpServer())
      .put('/api/v1/payroll/configurations')
      .send({
        financial_start_month: FinancialMonth.APR,
        payroll_frequency: PayrollFrequency.MONTHLY,
        payout_type: PayoutType.LAST_WORKING_DAY,
        attendance_cutoff_type: AttendanceCutoffType.DAYS_BEFORE_MONTH_END,
        attendance_cutoff_value: 5,
      })
      .expect(200);

    await request(app.getHttpServer())
      .put('/api/v1/payroll/statutory-pf-config')
      .send({
        employee_contribution: 12,
        employer_contribution: 12,
        minimum_salary_threshold: 15000,
        restrict_to_ceiling: true,
        is_enabled: true,
        effective_from: '2026-04-01',
      })
      .expect(200);

    // 2. Fetch default components & create Salary Template
    const compsRes = await request(app.getHttpServer())
      .get('/api/v1/payroll/component-master')
      .expect(200);
    const basicComp = compsRes.body.data.find(
      (c: any) => c.name === 'Basic Salary',
    );
    expect(basicComp).toBeDefined();

    const tplRes = await request(app.getHttpServer())
      .post('/api/v1/payroll/salary-templates')
      .send({
        name: 'Standard Monthly',
        components: [{ component_id: basicComp.id, sort_order: 1 }],
      })
      .expect(201);
    const templateId = tplRes.body.data.id;

    // 3. Dry run simulation
    const dryRes = await request(app.getHttpServer())
      .post('/api/v1/payroll/simulations/dry-run')
      .send({ template_id: templateId, ctc: 60000, lwp_days: 0 })
      .expect(200);
    expect(dryRes.body.data.gross).toBe(60000);

    // 4. Assign salary to employee
    await request(app.getHttpServer())
      .post('/api/v1/payroll/employee-salary-assignments')
      .send({
        user_id: EMP_ID,
        template_id: templateId,
        ctc: 60000,
        effective_from: '2026-04-01',
      })
      .expect(201);

    // 5. Create -> Prepare -> Validate -> Process Payroll Run
    const runRes = await request(app.getHttpServer())
      .post('/api/v1/payroll/runs')
      .send({ month: FinancialMonth.JUN, year: 2026 })
      .expect(201);
    const runId = runRes.body.data.id;

    const prepRes = await request(app.getHttpServer())
      .post(`/api/v1/payroll/runs/${runId}/prepare`)
      .expect(200);
    expect(prepRes.body.data.pending).toBe(1);

    const valRes = await request(app.getHttpServer())
      .get(`/api/v1/payroll/runs/${runId}/validation`)
      .expect(200);
    expect(valRes.body.data.can_process).toBe(true);

    const procRes = await request(app.getHttpServer())
      .post(`/api/v1/payroll/runs/${runId}/process`)
      .expect(200);
    expect(procRes.body.data.processed).toBe(1);

    // One-step calculate on an already calculated run just re-processes it.
    const calcRes = await request(app.getHttpServer())
      .post(`/api/v1/payroll/runs/${runId}/calculate`)
      .expect(200);
    expect(calcRes.body.data.processed).toBe(1);
    expect(calcRes.body.data.prepared).toBeNull();

    const itemsRes = await request(app.getHttpServer())
      .get(`/api/v1/payroll/runs/${runId}/items`)
      .expect(200);
    const itemId = itemsRes.body.data.data[0].id;

    // 6. Add bonus adjustment & reprocess single item
    await request(app.getHttpServer())
      .post(`/api/v1/payroll/runs/${runId}/items/${itemId}/adjustments`)
      .send({
        adjustment_type: AdjustmentType.BONUS,
        amount: 2500,
        reason: 'Performance spot bonus',
      })
      .expect(201);

    const reprocRes = await request(app.getHttpServer())
      .post(`/api/v1/payroll/runs/${runId}/items/${itemId}/reprocess`)
      .expect(200);
    expect(reprocRes.body.data.bonus_total).toBe(2500);

    // 7. Lock (generates payslip PDF + notifies employee) & Disburse
    await request(app.getHttpServer())
      .post(`/api/v1/payroll/runs/${runId}/lock`)
      .expect(200);
    expect(Object.keys(storedFiles)).toHaveLength(1);
    expect(sentNotifications.some((n) => n.user_id === EMP_ID)).toBe(true);

    const disbRes = await request(app.getHttpServer())
      .post(`/api/v1/payroll/runs/${runId}/disburse`)
      .send({ reference: 'UTR-JUN-2026' })
      .expect(200);
    expect(disbRes.body.data.is_disbursed).toBe(true);

    // 8. Admin report & payslip PDF download
    const repRes = await request(app.getHttpServer())
      .get(`/api/v1/payroll/runs/${runId}/report`)
      .expect(200);
    expect(repRes.body.data.rows).toHaveLength(1);

    const adminPdfRes = await request(app.getHttpServer())
      .get(`/api/v1/payroll/runs/${runId}/payslips/${itemId}/pdf`)
      .expect(200);
    expect(adminPdfRes.body.data.url).toMatch(
      /https:\/\/s3\.local\/payslips\//,
    );

    // 9. Employee self-service payslips list, detail & PDF download
    const myRes = await request(app.getHttpServer())
      .get('/api/v1/payroll/me/payslips')
      .set('x-role', 'employee')
      .expect(200);
    expect(myRes.body.data).toHaveLength(1);

    const myDetailRes = await request(app.getHttpServer())
      .get(`/api/v1/payroll/me/payslips/${itemId}`)
      .set('x-role', 'employee')
      .expect(200);
    expect(myDetailRes.body.data.summary.bonus_total).toBe(2500);

    const myPdfRes = await request(app.getHttpServer())
      .get(`/api/v1/payroll/me/payslips/${itemId}/pdf`)
      .set('x-role', 'employee')
      .expect(200);
    expect(myPdfRes.body.data.url).toMatch(/https:\/\/s3\.local\/payslips\//);

    // 10. RBAC & DTO validation checks
    await request(app.getHttpServer())
      .post('/api/v1/payroll/runs')
      .set('x-deny', 'true')
      .send({ month: FinancialMonth.JUL, year: 2026 })
      .expect(403);

    await request(app.getHttpServer())
      .post('/api/v1/payroll/runs')
      .send({ month: 'invalid', year: 2026 })
      .expect(400);
  });
});
