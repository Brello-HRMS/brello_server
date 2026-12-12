import { BadRequestException, NotFoundException } from '@nestjs/common';
import { PayrollService } from './payroll.service';
import { PfConfigService } from './pf-config.service';
import { ComponentMasterService } from './component-master.service';
import { SalaryTemplateEngine } from './salary-template.service';
import { EmployeeSalaryEngine } from './employee-salary.service';
import { ChangePropagationService } from './change-propagation.service';
import { DryRunEngine } from './dry-run.service';
import { PayslipService } from './payslip.service';
import { SalaryStructureBuilder } from '../utils/salary-structure-builder.util';
import {
  CalculationType,
  ComponentCategory,
  ComponentType,
  FinancialMonth,
  PayrollItemStatus,
  PayrollRunStatus,
  PropagationScope,
} from '../enums/payroll.enum';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const loggedInUser: LoggedInUser = {
  userId: 'admin-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

describe('Payroll Config, Salary Setup, Propagation, DryRun & Payslip Services', () => {
  describe('PayrollService', () => {
    it('creates settings and derives financial_end_month and financial_year_label', async () => {
      const repo: any = {
        findOne: jest.fn().mockResolvedValue(null),
        create: jest.fn((d) => ({ id: 'set-1', ...d })),
        merge: jest.fn((s, p) => ({ ...s, ...p })),
        save: jest.fn(async (s) => s),
      };
      const service = new PayrollService(repo, {
        setPreValue: jest.fn(),
      } as any);

      const created = await service.createOrUpdateSetting('ent-1', 'org-1', {
        financial_start_month: FinancialMonth.APR,
        payroll_frequency: 'monthly',
      } as any);

      expect(created.financial_end_month).toBe(FinancialMonth.MAR);
      expect(created.financial_year_label).toMatch(/^\d{4}-\d{2}$/);
    });
  });

  describe('PfConfigService', () => {
    it('closes existing active config and rejects earlier effective_from dates', async () => {
      const current: any = {
        id: 'pf-1',
        effective_from: new Date('2026-04-01'),
        effective_to: null,
      };
      const repo: any = {
        findOne: jest.fn().mockResolvedValue(current),
        create: jest.fn((d) => ({ id: 'pf-2', ...d })),
        save: jest.fn(async (d) => d),
        find: jest.fn(),
      };
      const auditContext: any = { setPreValue: jest.fn() };
      const service = new PfConfigService(repo, auditContext);

      await expect(
        service.upsertConfig('ent-1', 'org-1', {
          employee_contribution: 12,
          employer_contribution: 12,
          minimum_salary_threshold: 15000,
          effective_from: '2026-04-01',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      const saved = await service.upsertConfig('ent-1', 'org-1', {
        employee_contribution: 12,
        employer_contribution: 12,
        minimum_salary_threshold: 15000,
        effective_from: '2026-05-01',
      });

      expect(auditContext.setPreValue).toHaveBeenCalledWith(current);
      expect(current.effective_to).toBeInstanceOf(Date);
      expect(saved.effective_from.toISOString().slice(0, 10)).toBe(
        '2026-05-01',
      );
    });
  });

  describe('ComponentMasterService', () => {
    it('enforces single residual component and blocks deleting default or in-use components', async () => {
      const compRepo: any = {
        findOne: jest.fn(),
        find: jest.fn().mockResolvedValue([]),
        create: jest.fn((d) => d),
        save: jest.fn(async (d) => ({
          id: d.code === 'CTC' ? 'ctc-id' : 'comp-1',
          ...d,
        })),
        update: jest.fn(),
        remove: jest.fn(),
      };
      const tplCompRepo: any = { findOne: jest.fn() };
      const service = new ComponentMasterService(compRepo, tplCompRepo, {
        setPreValue: jest.fn(),
      } as any);

      compRepo.findOne.mockResolvedValueOnce({
        id: 'res-1',
        is_residual: true,
      });
      await expect(
        service.createComponent('ent-1', 'org-1', {
          name: 'Another Residual',
          component_type: ComponentType.EARNING,
          category: ComponentCategory.FIXED,
          calculation_type: CalculationType.RESIDUAL,
          is_residual: true,
        } as any),
      ).rejects.toBeInstanceOf(BadRequestException);

      compRepo.findOne.mockResolvedValueOnce({ id: 'def-1', is_default: true });
      await expect(service.deleteComponent('def-1')).rejects.toBeInstanceOf(
        BadRequestException,
      );

      compRepo.findOne.mockResolvedValueOnce({
        id: 'custom-1',
        is_default: false,
      });
      tplCompRepo.findOne.mockResolvedValueOnce({ id: 'tc-1' });
      await expect(service.deleteComponent('custom-1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });

  describe('SalaryStructureBuilder & SalaryTemplateEngine', () => {
    const ctcComp = {
      id: 'ctc-1',
      name: 'CTC',
      component_type: ComponentType.EARNING,
      calculation_type: CalculationType.FIXED,
      calculation_priority: 0,
    };
    const basicComp = {
      id: 'basic-1',
      name: 'Basic Salary',
      component_type: ComponentType.EARNING,
      calculation_type: CalculationType.PERCENTAGE,
      calculate_from: 'ctc-1',
      base_component: ctcComp,
      value: 50,
      calculation_priority: 1,
    };
    const specialComp = {
      id: 'spec-1',
      name: 'Special Allowance',
      component_type: ComponentType.EARNING,
      calculation_type: CalculationType.RESIDUAL,
      is_residual: true,
      calculation_priority: 99,
    };

    it('builds salary breakdown from template, overrides, and detects over-CTC earnings', () => {
      const template = {
        components: [
          { component: ctcComp },
          { component: basicComp },
          { component: specialComp },
        ],
      };

      const built = SalaryStructureBuilder.build(template, 100000);
      expect(
        built.find((c) => c.component_name === 'Basic Salary')?.value,
      ).toBe(50000);
      expect(
        built.find((c) => c.component_name === 'Special Allowance')?.value,
      ).toBe(50000);

      expect(() =>
        SalaryStructureBuilder.build(
          {
            components: [
              { component: ctcComp },
              { component: basicComp },
              {
                component: {
                  id: 'fixed-1',
                  name: 'HRA',
                  component_type: ComponentType.EARNING,
                  calculation_type: CalculationType.FIXED,
                  value: 70000,
                  calculation_priority: 2,
                },
              },
            ],
          },
          100000,
        ),
      ).toThrow(BadRequestException);
    });

    it('rejects templates with invalid base dependency ordering', async () => {
      const badBasic = { ...basicComp, calculation_priority: 5 };
      const badHra = {
        id: 'hra-1',
        name: 'HRA',
        component_type: ComponentType.EARNING,
        calculation_type: CalculationType.PERCENTAGE,
        calculate_from: 'basic-1',
        value: 40,
        calculation_priority: 2,
      };
      const engine = new SalaryTemplateEngine(
        { create: jest.fn(), save: jest.fn() } as any,
        {} as any,
        {
          find: jest
            .fn()
            .mockResolvedValue([ctcComp, badBasic, specialComp, badHra]),
        } as any,
        { ensureDefaultComponents: jest.fn() } as any,
        { setPreValue: jest.fn() } as any,
      );

      await expect(
        engine.createTemplate('ent-1', 'org-1', {
          name: 'Broken Order',
          components: [
            { component_id: 'basic-1', sort_order: 5 },
            { component_id: 'hra-1', sort_order: 2 },
          ],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('EmployeeSalaryEngine, ChangePropagationService, DryRunEngine & PayslipService', () => {
    it('supports bulk assignment partial failure tracking and structure residual updates', async () => {
      const repo: any = {
        createNewVersion: jest
          .fn()
          .mockResolvedValueOnce({ id: 's-1', user_id: 'u-1' })
          .mockRejectedValueOnce(new Error('DB constraint')),
        findActiveSalary: jest
          .fn()
          .mockResolvedValue({ id: 's-1', ctc: 60000 }),
        findSalaryWithComponents: jest.fn().mockResolvedValue({
          id: 's-1',
          ctc: 60000,
          components: [
            {
              component_name: 'Basic Salary',
              component_type: ComponentType.EARNING,
              value: 30000,
              calculation_type: CalculationType.PERCENTAGE,
              is_residual: false,
              calculation_priority: 1,
            },
            {
              component_name: 'Special Allowance',
              component_type: ComponentType.EARNING,
              value: 30000,
              calculation_type: CalculationType.RESIDUAL,
              is_residual: true,
              calculation_priority: 99,
            },
          ],
        }),
      };
      const tplEngine: any = {
        getTemplateById: jest.fn().mockResolvedValue({
          components: [
            {
              component: {
                id: 'basic-1',
                name: 'Basic Salary',
                component_type: ComponentType.EARNING,
                calculation_type: CalculationType.FIXED,
                value: 30000,
                calculation_priority: 1,
              },
            },
          ],
        }),
      };
      const engine = new EmployeeSalaryEngine(repo, tplEngine, {
        setPreValue: jest.fn(),
      } as any);

      const bulk = await engine.bulkAssignSalary('ent-1', 'org-1', {
        template_id: 'tpl-1',
        ctc: 60000,
        effective_from: '2026-07-01',
        user_ids: ['u-1', 'u-2'],
      });
      expect(bulk).toEqual({ assigned: 1, failed: ['u-2'] });

      repo.createNewVersion.mockResolvedValueOnce({
        id: 's-2',
        version_number: 2,
      });
      await engine.updateEmployeeSalaryStructure('ent-1', 'org-1', 'u-1', {
        effective_from: '2026-07-01',
        components: [{ component_name: 'Basic Salary', value: 35000 }],
      });
      const updatedCall = repo.createNewVersion.mock.calls[2][0];
      expect(
        updatedCall.components.find(
          (c: any) => c.component_name === 'Special Allowance',
        ).value,
      ).toBe(25000);
    });

    it('previews propagation impact and skips past dates or FUTURE_ONLY scope', async () => {
      const compRepo: any = {
        findOne: jest.fn().mockResolvedValue({
          id: 'c-1',
          name: 'Medical',
          value: 2500,
        }),
      };
      const tplCompRepo: any = {
        find: jest.fn().mockResolvedValue([{ id: 'tc-1' }, { id: 'tc-2' }]),
      };
      const salRepo: any = {
        findComponentsByOrgForPropagation: jest
          .fn()
          .mockResolvedValue([
            { employee_salary: { id: 'sal-1', user_id: 'u-1' } },
          ]),
        findSalaryWithComponents: jest.fn().mockResolvedValue({
          id: 'sal-1',
          ctc: 50000,
          components: [
            {
              component_name: 'Medical',
              component_type: ComponentType.EARNING,
              value: 1500,
              calculation_type: CalculationType.FIXED,
              is_residual: false,
              calculation_priority: 2,
            },
            {
              component_name: 'Special Allowance',
              component_type: ComponentType.EARNING,
              value: 48500,
              calculation_type: CalculationType.RESIDUAL,
              is_residual: true,
              calculation_priority: 99,
            },
          ],
        }),
        createNewVersion: jest.fn().mockResolvedValue({ id: 'sal-2' }),
      };
      const propagation = new ChangePropagationService(
        compRepo,
        tplCompRepo,
        salRepo,
      );

      const impact = await propagation.previewImpact('ent-1', 'org-1', 'c-1');
      expect(impact).toEqual({ affected_templates: 2, affected_employees: 1 });

      await expect(
        propagation.applyPropagation('ent-1', 'org-1', {
          component_id: 'c-1',
          effective_from: '2020-01-01',
          scope: PropagationScope.SELECTED_EMPLOYEES,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      const noop = await propagation.applyPropagation('ent-1', 'org-1', {
        component_id: 'c-1',
        effective_from: '2099-01-01',
        scope: PropagationScope.FUTURE_ONLY,
      });
      expect(noop).toEqual({ updated: 0, skipped: 0 });

      const applied = await propagation.applyPropagation('ent-1', 'org-1', {
        component_id: 'c-1',
        effective_from: '2099-01-01',
        scope: PropagationScope.SELECTED_EMPLOYEES,
      });
      expect(applied).toEqual({ updated: 1, skipped: 0 });
    });

    it('simulates dry run with extra deductions and assembles payslips & reports', async () => {
      const calcEngine: any = {
        calculate: jest.fn().mockResolvedValue({
          gross: 50000,
          deductions_total: 1800,
          net: 48200,
          employer_contribution: 1800,
          earnings: [
            { name: 'Basic Salary', value: 50000, calculated_value: 50000 },
          ],
          deductions: [{ name: 'PF', value: 1800, calculated_value: 1800 }],
          warnings: [],
        }),
      };
      const dryRun = new DryRunEngine(calcEngine, {
        getTemplateById: jest.fn().mockResolvedValue({
          name: 'Standard',
          components: [
            {
              component: {
                id: 'b-1',
                name: 'Basic Salary',
                component_type: ComponentType.EARNING,
                calculation_type: CalculationType.FIXED,
                value: 50000,
                calculation_priority: 1,
              },
            },
          ],
        }),
      } as any);

      const sim = await dryRun.simulate('ent-1', 'org-1', {
        template_id: 'tpl-1',
        ctc: 50000,
        other_deductions: 500,
      } as any);
      expect(sim.net).toBe(47700);
      expect(sim.metadata.currency).toBe('INR');

      const payslipService = new PayslipService(
        {
          findById: jest.fn().mockResolvedValue(null),
          list: jest.fn().mockResolvedValue({
            data: [
              {
                id: 'item-1',
                user_id: 'u-1',
                user: { first_name: 'Asha', last_name: 'Rao' },
                item_status: PayrollItemStatus.PROCESSED,
                total_working_days: 30,
                present_days: 28,
                paid_leave_days: 2,
                lop_days: 0,
                gross: 50000,
                deductions_total: 2000,
                reimbursement_total: 500,
                net: 48500,
                employer_contribution: 1800,
              },
            ],
          }),
          findLockedForUser: jest.fn().mockResolvedValue([
            {
              id: 'item-1',
              payroll_run_id: 'run-1',
              gross: 50000,
              deductions_total: 2000,
              net: 48500,
              payroll_run: { month: 'jun', year: 2026, locked_at: new Date() },
            },
          ]),
        } as any,
        { listForUser: jest.fn().mockResolvedValue([]) } as any,
        {
          getRun: jest.fn().mockResolvedValue({
            id: 'run-1',
            month: 'jun',
            year: 2026,
            run_status: PayrollRunStatus.LOCKED,
            total_employees: 1,
            total_gross: 50000,
            total_deductions: 2000,
            total_net: 48500,
            total_reimbursement: 500,
            total_employer_contribution: 1800,
          }),
        } as any,
      );

      await expect(
        payslipService.getPayslip(loggedInUser, 'run-1', 'missing'),
      ).rejects.toBeInstanceOf(NotFoundException);

      const report = await payslipService.getReport(loggedInUser, 'run-1');
      expect(report.rows[0].employee_name).toBe('Asha Rao');
      expect(report.totals.total_net).toBe(48500);

      const mine = await payslipService.getMyPayslips(loggedInUser);
      expect(mine).toHaveLength(1);
      expect(mine[0].net).toBe(48500);
    });

    it('blocks cross-tenant access in ComponentMasterService, SalaryTemplateEngine, and EmployeeSalaryEngine', async () => {
      const compRepo: any = {
        findOne: jest.fn().mockResolvedValue({
          id: 'comp-other',
          organization_id: 'org-other',
          is_default: false,
        }),
        remove: jest.fn(),
      };
      const compService = new ComponentMasterService(
        compRepo,
        {} as any,
        {
          setPreValue: jest.fn(),
        } as any,
      );
      await expect(
        compService.updateComponent(
          'comp-other',
          { name: 'Hijack' } as any,
          'org-1',
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        compService.deleteComponent('comp-other', 'org-1'),
      ).rejects.toBeInstanceOf(NotFoundException);

      const tplEngine = new SalaryTemplateEngine(
        {
          findOne: jest.fn().mockResolvedValue({
            id: 'tpl-other',
            organization_id: 'org-other',
          }),
        } as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );
      await expect(
        tplEngine.getTemplateById('tpl-other', 'org-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        tplEngine.deleteTemplate('tpl-other', 'org-1'),
      ).rejects.toBeInstanceOf(NotFoundException);

      const salaryRepo: any = {
        findUserWithProfile: jest.fn().mockResolvedValue({
          id: 'u-other',
          organization_id: 'org-other',
        }),
        findActiveSalary: jest.fn(),
        findSalaryHistory: jest.fn(),
      };
      const salaryEngine = new EmployeeSalaryEngine(salaryRepo, tplEngine, {
        setPreValue: jest.fn(),
      } as any);
      await expect(
        salaryEngine.getEmployeeSalaryStructure('u-other', 'org-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        salaryEngine.getEmployeeSalaryHistory('u-other', 'org-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
