import { PayrollCalculationEngine } from './payroll-calculation.service';

describe('PayrollCalculationEngine', () => {
  let pfConfigService: any;
  let engine: PayrollCalculationEngine;

  beforeEach(() => {
    pfConfigService = { getConfig: jest.fn() };
    engine = new PayrollCalculationEngine(pfConfigService);
  });

  it('calculates LOP proration, bonus, loan EMI, and PF capped at ceiling', async () => {
    pfConfigService.getConfig.mockResolvedValue({
      is_enabled: true,
      employee_contribution: 12,
      employer_contribution: 12,
      minimum_salary_threshold: 15000,
      restrict_to_ceiling: true,
    });

    const result = await engine.calculate(
      'ent-1',
      'org-1',
      {
        earnings: [
          { name: 'Basic Salary', type: 'earning', value: 30000 },
          { name: 'HRA', type: 'earning', value: 15000 },
        ],
        deductions: [{ name: 'Professional Tax', type: 'deduction', value: 200 }],
      },
      {
        bonus: 2000,
        loan_emi: 1000,
        lwp_days: 3,
        total_working_days: 30,
      },
    );

    // LOP factor = 27 / 30 = 0.9 -> Basic=27000, HRA=13500, Bonus=2000 => 42500
    expect(result.gross).toBeCloseTo(42500, 2);
    // PF base capped at 15000 => 12% = 1800, + PT 200 + Loan EMI 1000 = 3000
    expect(result.deductions_total).toBeCloseTo(3000, 2);
    expect(result.employer_contribution).toBeCloseTo(1800, 2);
    expect(result.net).toBeCloseTo(39500, 2);
    expect(result.warnings).toHaveLength(0);
  });

  it('computes PF on actual Basic when restrict_to_ceiling is false and honors pf_override_salary', async () => {
    pfConfigService.getConfig.mockResolvedValue({
      is_enabled: true,
      employee_contribution: 12,
      employer_contribution: 12,
      minimum_salary_threshold: 15000,
      restrict_to_ceiling: false,
    });

    const fullBasic = await engine.calculate(
      'ent-1',
      'org-1',
      { earnings: [{ name: 'Basic', type: 'earning', value: 25000 }], deductions: [] },
      {},
    );
    expect(fullBasic.deductions_total).toBe(3000); // 12% of 25,000
    expect(fullBasic.employer_contribution).toBe(3000);

    const overridden = await engine.calculate(
      'ent-1',
      'org-1',
      { earnings: [{ name: 'Basic', type: 'earning', value: 25000 }], deductions: [] },
      {},
      { pf_applicable: true, pf_override_salary: 10000 },
    );
    expect(overridden.deductions_total).toBe(1200); // 12% of 10,000
  });

  it('skips PF when disabled, missing, overridden false, or already explicit in template', async () => {
    pfConfigService.getConfig.mockResolvedValue(null);
    const missing = await engine.calculate(
      'ent-1',
      'org-1',
      { earnings: [{ name: 'Basic', type: 'earning', value: 20000 }], deductions: [] },
      {},
    );
    expect(missing.warnings[0]).toMatch(/missing/i);
    expect(missing.deductions_total).toBe(0);

    pfConfigService.getConfig.mockResolvedValue({ is_enabled: false });
    const disabled = await engine.calculate(
      'ent-1',
      'org-1',
      { earnings: [{ name: 'Basic', type: 'earning', value: 20000 }], deductions: [] },
      {},
    );
    expect(disabled.warnings[0]).toMatch(/disabled/i);

    pfConfigService.getConfig.mockResolvedValue({
      is_enabled: true,
      employee_contribution: 12,
      employer_contribution: 12,
      minimum_salary_threshold: 15000,
    });
    const optedOut = await engine.calculate(
      'ent-1',
      'org-1',
      { earnings: [{ name: 'Basic', type: 'earning', value: 20000 }], deductions: [] },
      {},
      { pf_applicable: false },
    );
    expect(optedOut.warnings[0]).toMatch(/not applicable/i);
    expect(optedOut.deductions_total).toBe(0);

    const explicitPf = await engine.calculate(
      'ent-1',
      'org-1',
      {
        earnings: [{ name: 'Basic Salary', type: 'earning', value: 20000 }],
        deductions: [{ name: 'PF Employee', type: 'deduction', value: 1800 }],
      },
      {},
    );
    expect(explicitPf.deductions_total).toBe(1800);
    expect(explicitPf.warnings[0]).toMatch(/already present/i);
  });

  it('adds a warning when no Basic component is present', async () => {
    pfConfigService.getConfig.mockResolvedValue({
      is_enabled: true,
      employee_contribution: 12,
      employer_contribution: 12,
      minimum_salary_threshold: 15000,
    });

    const result = await engine.calculate(
      'ent-1',
      'org-1',
      { earnings: [{ name: 'Allowance', type: 'earning', value: 10000 }], deductions: [] },
      {},
    );

    expect(result.warnings[0]).toMatch(/No "Basic" component/i);
    expect(result.net).toBe(10000);
  });
});
