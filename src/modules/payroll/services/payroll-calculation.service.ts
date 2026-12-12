import { Injectable } from '@nestjs/common';
import { PfConfigService } from './pf-config.service';

const round2 = (n: number): number =>
  Math.round((n + Number.EPSILON) * 100) / 100;

const nonNeg = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

@Injectable()
export class PayrollCalculationEngine {
  constructor(private readonly pfConfigService: PfConfigService) {}

  async calculate(
    enterpriseId: string,
    organizationId: string,
    salaryStructure: { earnings: any[]; deductions: any[] },
    dynamicInputs: {
      bonus?: number;
      loan_emi?: number;
      lwp_days?: number;
      total_working_days?: number;
      overtime_minutes?: number;
      overtime_multiplier?: number;
      full_day_hours?: number;
    },
    /**
     * Optional per-employee statutory overrides (from EmployeeStatutoryOverride).
     * `pf_applicable=false` excludes the employee from PF (e.g. an above-ceiling
     * new joiner with no prior PF account). `pf_override_salary`, when set,
     * replaces the Basic component as the PF wage base.
     */
    employee?: {
      pf_applicable?: boolean;
      pf_override_salary?: number | null;
    },
  ) {
    const { earnings, deductions } = salaryStructure;
    let gross = 0;

    // LWP Calculation factor — clamped to [0, 1] so LOP exceeding working days
    // never yields negative salary earnings.
    let lwpFactor = 1;
    if (
      dynamicInputs.lwp_days &&
      dynamicInputs.lwp_days > 0 &&
      dynamicInputs.total_working_days &&
      dynamicInputs.total_working_days > 0
    ) {
      lwpFactor = Math.max(
        0,
        (dynamicInputs.total_working_days - dynamicInputs.lwp_days) /
          dynamicInputs.total_working_days,
      );
    }

    let monthlyFixedGross = 0;
    const calculatedEarnings = earnings.map((earningItem) => {
      const baseValue = nonNeg(earningItem.value);
      monthlyFixedGross += baseValue;
      const calculatedValue = baseValue * lwpFactor;
      gross += calculatedValue;
      return { ...earningItem, calculated_value: calculatedValue };
    });
    const lopDeduction = round2(Math.max(0, monthlyFixedGross - gross));

    // Attendance overtime payout based on hourly rate & rule multiplier
    let overtimePay = 0;
    const otMinutes = nonNeg(dynamicInputs.overtime_minutes);
    if (otMinutes > 0 && monthlyFixedGross > 0) {
      const workingDays = nonNeg(dynamicInputs.total_working_days) || 30;
      const fullDayHours = nonNeg(dynamicInputs.full_day_hours) || 8;
      const multiplier =
        dynamicInputs.overtime_multiplier != null &&
        Number.isFinite(Number(dynamicInputs.overtime_multiplier)) &&
        Number(dynamicInputs.overtime_multiplier) >= 0
          ? Number(dynamicInputs.overtime_multiplier)
          : 1;
      const hourlyRate = monthlyFixedGross / (workingDays * fullDayHours);
      overtimePay = round2((otMinutes / 60) * hourlyRate * multiplier);
      if (overtimePay > 0) {
        gross += overtimePay;
        calculatedEarnings.push({
          name: 'Overtime Pay',
          type: 'overtime',
          value: overtimePay,
          calculated_value: overtimePay,
        });
      }
    }

    const safeBonus = nonNeg(dynamicInputs.bonus);
    if (safeBonus > 0) {
      gross += safeBonus;
      calculatedEarnings.push({
        name: 'Bonus',
        type: 'dynamic',
        value: safeBonus,
        calculated_value: safeBonus,
      });
    }

    // Process Static Deductions & Loan EMI — when gross earnings are zero
    // (e.g. 0 payable days / 100% LOP), skip deductions and PF so net pay
    // never drops below zero.
    const warnings: string[] = [];
    let totalDeductions = 0;
    let employerContribution = 0;

    if (gross <= 0) {
      const zeroedDeductions = deductions.map((deductionItem) => ({
        ...deductionItem,
        calculated_value: 0,
      }));
      warnings.push(
        'No payable earnings in this period; deductions skipped to prevent negative net pay.',
      );
      return {
        gross: 0,
        deductions_total: 0,
        net: 0,
        employer_contribution: 0,
        lop_deduction: lopDeduction,
        overtime_pay: overtimePay,
        earnings: calculatedEarnings,
        deductions: zeroedDeductions,
        warnings,
      };
    }

    const calculatedDeductions = deductions.map((deductionItem) => {
      const val = nonNeg(deductionItem.value);
      totalDeductions += val;
      return { ...deductionItem, calculated_value: val };
    });

    const safeLoanEmi = nonNeg(dynamicInputs.loan_emi);
    if (safeLoanEmi > 0) {
      totalDeductions += safeLoanEmi;
      calculatedDeductions.push({
        name: 'Loan EMI',
        type: 'dynamic',
        value: safeLoanEmi,
        calculated_value: safeLoanEmi,
      });
    }

    // ── Statutory: Provident Fund (EPF) ──────────────────────────────────────
    // Government rule (EPFO): PF is computed on "PF wages" (Basic + DA) and the
    // statutory wage ceiling is ₹15,000/month. By default contributions are
    // restricted to that ceiling — PF base = min(basic, ceiling) — which is the
    // compliant minimum and the default in Zoho Payroll / greytHR / Keka. An
    // employer may instead contribute on the full basic ("PF on actual"), exposed
    // via PfConfig.restrict_to_ceiling = false (mirrors those platforms' toggle).
    //
    // NOTE: `minimum_salary_threshold` holds the EPF wage *ceiling* (15,000), not
    // a floor. (Column name kept for compatibility — renaming it to
    // `pf_wage_ceiling` is a recommended follow-up.)
    const pfConfig = await this.pfConfigService.getConfig(
      enterpriseId,
      organizationId,
    );

    const finalize = (extraWarnings?: string[]) => {
      const roundedGross = Math.max(0, round2(gross));
      const outWarnings = extraWarnings ? [...extraWarnings] : [...warnings];
      let cappedDeductions = Math.max(0, round2(totalDeductions));
      if (cappedDeductions > roundedGross) {
        outWarnings.push(
          'Total deductions exceeded gross earnings and were capped at gross pay.',
        );
        cappedDeductions = roundedGross;
      }
      return {
        gross: roundedGross,
        deductions_total: cappedDeductions,
        net: Math.max(0, round2(roundedGross - cappedDeductions)),
        employer_contribution: Math.max(0, round2(employerContribution)),
        lop_deduction: lopDeduction,
        overtime_pay: overtimePay,
        earnings: calculatedEarnings,
        deductions: calculatedDeductions,
        warnings: outWarnings,
      };
    };

    if (!pfConfig || !pfConfig.is_enabled) {
      return finalize([
        pfConfig
          ? 'PF is disabled for this organization. Skipping PF calculation.'
          : 'PF configuration missing. Skipping PF calculation.',
      ]);
    }

    // Per-employee statutory exclusion (e.g. above-ceiling new joiner, no prior
    // PF account) takes precedence over the org-level config.
    if (employee?.pf_applicable === false) {
      warnings.push(
        'PF not applicable for this employee (statutory override).',
      );
      return finalize();
    }

    // If the salary structure itself already carries explicit PF components
    // (e.g. a template with "PF Employee"/"PF Employer" components), computing
    // PF again here would double-count the deduction. Only auto-compute PF when
    // the structure doesn't already define it.
    const hasTemplatePf = calculatedDeductions.some((d) =>
      d.name?.toLowerCase().includes('pf employee'),
    );
    if (hasTemplatePf) {
      return finalize([
        'PF already present as an explicit salary component ("PF Employee") — skipped the separate statutory PF calculation to avoid double-counting.',
      ]);
    }

    const basicComp = calculatedEarnings.find(
      (earningComponent) =>
        earningComponent.name.toLowerCase() === 'basic' ||
        earningComponent.name.toLowerCase() === 'basic salary',
    );

    // PF wage base: an explicit per-employee override wins; otherwise the Basic
    // component. PF is mandatory for every enrolled employee at/below the ceiling.
    const overrideBasis =
      employee?.pf_override_salary != null
        ? nonNeg(employee.pf_override_salary)
        : undefined;
    const basicForPf = overrideBasis ?? basicComp?.calculated_value;

    if (basicForPf != null) {
      const ceiling = nonNeg(pfConfig.minimum_salary_threshold);
      const restrictToCeiling = pfConfig.restrict_to_ceiling ?? true;
      const pfBase =
        restrictToCeiling && ceiling > 0
          ? Math.min(nonNeg(basicForPf), ceiling)
          : nonNeg(basicForPf);

      const employeePf =
        (pfBase * nonNeg(pfConfig.employee_contribution)) / 100;
      const employerPf =
        (pfBase * nonNeg(pfConfig.employer_contribution)) / 100;

      calculatedDeductions.push({
        name: 'PF',
        type: 'statutory',
        value: employeePf,
        calculated_value: employeePf,
      });
      totalDeductions += employeePf;
      employerContribution = employerPf;
    } else {
      warnings.push(
        'No "Basic" component found in the salary structure. Skipping PF calculation.',
      );
    }

    return finalize();
  }
}
