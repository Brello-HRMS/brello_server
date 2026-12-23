import { EmployeeSalaryEngine } from './employee-salary.service';
import { EmployeeSalaryRepository } from '../repositories/employee-salary.repository';
import { CalculationType, ComponentType } from '../enums/payroll.enum';

const template = {
  id: 'tpl-1',
  name: 'Standard',
  organization_id: 'org-1',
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
};

describe('salary template_id', () => {
  describe('EmployeeSalaryRepository.createNewVersion', () => {
    const build = (existing: any) => {
      const salaryRepo = {
        findOne: jest.fn().mockResolvedValue(existing),
        save: jest.fn(async (s: any) => ({ id: 'new', ...s })),
        create: jest.fn((d: any) => d),
      };
      const componentRepo = {
        create: jest.fn((d: any) => d),
        save: jest.fn(async (d: any) => d),
      };
      const repo = new EmployeeSalaryRepository(
        salaryRepo as any,
        componentRepo as any,
        {} as any,
        {} as any,
      );
      return { repo, salaryRepo };
    };
    const base = {
      user_id: 'u-1',
      ctc: 600000,
      effective_from: new Date('2026-07-01'),
      enterprise_id: 'ent-1',
      organization_id: 'org-1',
      components: [],
    };

    it('stores the template the version was built from', async () => {
      const { repo, salaryRepo } = build(null);
      await repo.createNewVersion({ ...base, template_id: 'tpl-1' });
      expect(salaryRepo.create.mock.calls[0][0].template_id).toBe('tpl-1');
    });

    it('carries the previous template over when none is given (component edits)', async () => {
      const { repo, salaryRepo } = build({
        id: 'old',
        version_number: 1,
        is_active: true,
        template_id: 'tpl-old',
      });
      await repo.createNewVersion({ ...base });
      expect(salaryRepo.create.mock.calls[0][0].template_id).toBe('tpl-old');
      expect(salaryRepo.create.mock.calls[0][0].version_number).toBe(2);
    });

    it('clears the template for an ad-hoc salary', async () => {
      const { repo, salaryRepo } = build({
        id: 'old',
        version_number: 1,
        is_active: true,
        template_id: 'tpl-old',
      });
      await repo.createNewVersion({ ...base, template_id: null });
      expect(salaryRepo.create.mock.calls[0][0].template_id).toBeNull();
    });
  });

  describe('EmployeeSalaryEngine', () => {
    const makeEngine = (salary: any) => {
      const repo: any = {
        findUserWithProfile: jest.fn().mockResolvedValue({
          id: 'u-1',
          organization_id: 'org-1',
          fullName: 'Asha Rao',
          user_profile: { employee_id: 'E1' },
        }),
        findActiveSalary: jest.fn().mockResolvedValue(salary),
        findSalaryWithComponents: jest.fn().mockResolvedValue(salary),
        createNewVersion: jest.fn().mockResolvedValue({ id: 's-new' }),
      };
      const tplEngine: any = {
        getTemplateById: jest.fn().mockResolvedValue(template),
      };
      const engine = new EmployeeSalaryEngine(repo, tplEngine, {
        setPreValue: jest.fn(),
      } as any);
      return { engine, repo, tplEngine };
    };

    it('assignSalary records the template id', async () => {
      const { engine, repo } = makeEngine(null);
      await engine.assignSalary('ent-1', 'org-1', {
        user_id: 'u-1',
        template_id: 'tpl-1',
        ctc: 600000,
        effective_from: '2026-07-01',
      });
      expect(repo.createNewVersion.mock.calls[0][0].template_id).toBe('tpl-1');
    });

    it('salary structure response includes template_id and template_name', async () => {
      const { engine } = makeEngine({
        id: 's-1',
        ctc: 600000,
        version_number: 3,
        effective_from: '2026-07-01',
        template_id: 'tpl-1',
        components: [],
      });
      const res = await engine.getEmployeeSalaryStructure('u-1', 'org-1');
      expect(res).toMatchObject({
        template_id: 'tpl-1',
        template_name: 'Standard',
      });
    });

    it('returns template_id null for a legacy salary without one', async () => {
      const { engine, tplEngine } = makeEngine({
        id: 's-1',
        ctc: 600000,
        version_number: 1,
        effective_from: '2026-07-01',
        template_id: null,
        components: [],
      });
      const res = await engine.getEmployeeSalaryStructure('u-1', 'org-1');
      expect(res).toMatchObject({ template_id: null, template_name: null });
      expect(tplEngine.getTemplateById).not.toHaveBeenCalled();
    });
  });
});
