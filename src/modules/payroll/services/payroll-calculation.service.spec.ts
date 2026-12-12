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
        deductions: [
          { name: 'Professional Tax', type: 'deduction', value: 200 },
        ],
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
      {
        earnings: [{ name: 'Basic', type: 'earning', value: 25000 }],
        deductions: [],
      },
      {},
    );
    expect(fullBasic.deductions_total).toBe(3000); // 12% of 25,000
    expect(fullBasic.employer_contribution).toBe(3000);

    const overridden = await engine.calculate(
      'ent-1',
      'org-1',
      {
        earnings: [{ name: 'Basic', type: 'earning', value: 25000 }],
        deductions: [],
      },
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
      {
        earnings: [{ name: 'Basic', type: 'earning', value: 20000 }],
        deductions: [],
      },
      {},
    );
    expect(missing.warnings[0]).toMatch(/missing/i);
    expect(missing.deductions_total).toBe(0);

    pfConfigService.getConfig.mockResolvedValue({ is_enabled: false });
    const disabled = await engine.calculate(
      'ent-1',
      'org-1',
      {
        earnings: [{ name: 'Basic', type: 'earning', value: 20000 }],
        deductions: [],
      },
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
      {
        earnings: [{ name: 'Basic', type: 'earning', value: 20000 }],
        deductions: [],
      },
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
      {
        earnings: [{ name: 'Allowance', type: 'earning', value: 10000 }],
        deductions: [],
      },
      {},
    );

    expect(result.warnings[0]).toMatch(/No "Basic" component/i);
    expect(result.net).toBe(10000);
  });

  it('adds Overtime Pay from attendance overtime_minutes & multiplier and clamps negative LOP factor to 0', async () => {
    pfConfigService.getConfig.mockResolvedValue({
      is_enabled: true,
      employee_contribution: 12,
      employer_contribution: 12,
      minimum_salary_threshold: 15000,
      restrict_to_ceiling: true,
    });

    // 48000 / (30 * 8) = 200/hr * 1.5x * 4h = 1200 OT pay
    const withOt = await engine.calculate(
      'ent-1',
      'org-1',
      {
        earnings: [
          { name: 'Basic Salary', type: 'earning', value: 30000 },
          { name: 'HRA', type: 'earning', value: 18000 },
        ],
        deductions: [],
      },
      {
        lwp_days: 0,
        total_working_days: 30,
        overtime_minutes: 240,
        overtime_multiplier: 1.5,
        full_day_hours: 8,
      },
    );
    expect(withOt.overtime_pay).toBe(1200);
    expect(withOt.gross).toBe(49200);
    expect(withOt.deductions_total).toBe(1800); // PF remains capped on Basic ceiling
    expect(
      withOt.earnings.find((e) => e.name === 'Overtime Pay')?.calculated_value,
    ).toBe(1200);

    // LOP > working_days must clamp fixed earnings to 0 instead of negative, and skip deductions
    const clamped = await engine.calculate(
      'ent-1',
      'org-1',
      {
        earnings: [{ name: 'Basic Salary', type: 'earning', value: 30000 }],
        deductions: [
          { name: 'Professional Tax', type: 'deduction', value: 2000 },
          { name: 'PF Employee', type: 'deduction', value: 276000 },
        ],
      },
      { lwp_days: 35, total_working_days: 30, loan_emi: 1000 },
      { pf_applicable: true, pf_override_salary: 15000 },
    );
    expect(clamped.gross).toBe(0);
    expect(clamped.deductions_total).toBe(0);
    expect(clamped.net).toBe(0);
    expect(clamped.employer_contribution).toBe(0);
    expect(clamped.lop_deduction).toBe(30000);
    expect(clamped.warnings[0]).toMatch(/negative net pay/i);

    // Partial attendance where gross > 0 but deductions exceed earned gross: cap deductions at gross
    const capped = await engine.calculate(
      'ent-1',
      'org-1',
      {
        earnings: [{ name: 'Basic Salary', type: 'earning', value: 30000 }],
        deductions: [
          { name: 'Professional Tax', type: 'deduction', value: 2000 },
        ],
      },
      { lwp_days: 29, total_working_days: 30 },
    );
    expect(capped.gross).toBe(1000);
    expect(capped.deductions_total).toBe(1000);
    expect(capped.net).toBe(0);

    // Negative and NaN inputs are clamped to zero rather than corrupting gross/deductions/net
    const sanitized = await engine.calculate(
      'ent-1',
      'org-1',
      {
        earnings: [{ name: 'Basic', type: 'earning', value: 10000 }],
        deductions: [{ name: 'NegativeTax', type: 'deduction', value: -500 }],
      },
      {
        bonus: -200,
        loan_emi: -100,
        lwp_days: -5,
        total_working_days: 30,
        overtime_minutes: -60,
      },
      { pf_applicable: true, pf_override_salary: -2000 },
    );
    expect(sanitized.gross).toBe(10000);
    expect(sanitized.deductions_total).toBe(0);
    expect(sanitized.net).toBe(10000);
    expect(sanitized.employer_contribution).toBe(0);
  });
});
