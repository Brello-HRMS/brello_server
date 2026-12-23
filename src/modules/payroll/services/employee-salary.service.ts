import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { NotificationService } from '../../notification/services/notification.service';
import { NotificationEventType } from '../../../common/enums/notification-event-type.enum';
import { EmployeeSalary } from '../entities/employee-salary.entity';
import { EmployeeSalaryComponent } from '../entities/employee-salary-component.entity';
import {
  AssignEmployeeSalaryDto,
  BulkAssignEmployeeSalaryDto,
  UpdateEmployeeSalaryDto,
} from '../dto/employee-salary.dto';
import { EmployeeQueryDto } from '../dto/employee-listing.dto';
import { SalaryTemplateEngine } from './salary-template.service';
import { SalaryStructureBuilder } from '../utils/salary-structure-builder.util';
import {
  EmployeeSalaryRepository,
  SalaryComponentSnapshot,
} from '../repositories/employee-salary.repository';
import { ComponentType } from '../enums/payroll.enum';
import { AuditContextService } from '../../audit/services/audit-context.service';

export interface AssignAdHocSalaryParams {
  user_id: string;
  ctc: number;
  effective_from: Date;
  components: SalaryComponentSnapshot[];
}

@Injectable()
export class EmployeeSalaryEngine {
  constructor(
    private readonly employeeSalaryRepository: EmployeeSalaryRepository,
    private readonly templateEngine: SalaryTemplateEngine,
    private readonly auditContext: AuditContextService,
    @Optional()
    private readonly notificationService?: NotificationService,
  ) {}

  private async assertEmployeeInOrg(
    userId: string,
    organizationId?: string,
  ): Promise<void> {
    if (
      !organizationId ||
      typeof this.employeeSalaryRepository.findUserWithProfile !== 'function'
    ) {
      return;
    }
    const targetUser = await this.employeeSalaryRepository.findUserWithProfile(
      userId,
      organizationId,
    );
    if (!targetUser || targetUser.organization_id !== organizationId) {
      throw new NotFoundException('Employee not found.');
    }
  }

  async assignSalary(
    enterpriseId: string,
    organizationId: string,
    dto: AssignEmployeeSalaryDto,
  ): Promise<EmployeeSalary> {
    await this.assertEmployeeInOrg(dto.user_id, organizationId);
    const template = await this.templateEngine.getTemplateById(
      dto.template_id,
      organizationId,
    );
    const effectiveFrom = new Date(dto.effective_from);
    const snapshot = SalaryStructureBuilder.build(
      template,
      dto.ctc,
      dto.component_ids,
      dto.overrides,
    );

    const saved = await this.employeeSalaryRepository.createNewVersion({
      user_id: dto.user_id,
      template_id: template.id,
      ctc: dto.ctc,
      effective_from: effectiveFrom,
      enterprise_id: enterpriseId,
      organization_id: organizationId,
      components: snapshot,
    });

    void this.notifySalaryRevised({
      userId: dto.user_id,
      organizationId,
      ctc: dto.ctc,
      effectiveFrom,
      isUpdate: false,
    });

    return saved;
  }

  /**
   * Assigns a salary built from an explicit component list rather than a SalaryTemplate —
   * for callers (e.g. offer-management sync) that have a component snapshot but no template_id.
   * Keeps EmployeeSalaryRepository access internal to the payroll module.
   */
  async assignAdHocSalary(
    enterpriseId: string,
    organizationId: string,
    params: AssignAdHocSalaryParams,
  ): Promise<EmployeeSalary> {
    return this.employeeSalaryRepository.createNewVersion({
      user_id: params.user_id,
      template_id: null,
      ctc: params.ctc,
      effective_from: params.effective_from,
      enterprise_id: enterpriseId,
      organization_id: organizationId,
      components: params.components,
    });
  }

  async bulkAssignSalary(
    enterpriseId: string,
    organizationId: string,
    dto: BulkAssignEmployeeSalaryDto,
  ): Promise<{ assigned: number; failed: string[] }> {
    const template = await this.templateEngine.getTemplateById(
      dto.template_id,
      organizationId,
    );
    const effectiveFrom = new Date(dto.effective_from);
    const snapshot = SalaryStructureBuilder.build(template, dto.ctc);

    let assigned = 0;
    const failed: string[] = [];

    for (const userId of dto.user_ids) {
      try {
        await this.assertEmployeeInOrg(userId, organizationId);
        await this.employeeSalaryRepository.createNewVersion({
          user_id: userId,
          template_id: template.id,
          ctc: dto.ctc,
          effective_from: effectiveFrom,
          enterprise_id: enterpriseId,
          organization_id: organizationId,
          components: snapshot,
        });
        assigned++;
        void this.notifySalaryRevised({
          userId,
          organizationId,
          ctc: dto.ctc,
          effectiveFrom,
          isUpdate: false,
        });
      } catch {
        failed.push(userId);
      }
    }

    return { assigned, failed };
  }

  async getEmployeeSalary(userId: string): Promise<EmployeeSalary> {
    const salary = await this.employeeSalaryRepository.findActiveSalary(userId);
    if (!salary)
      throw new NotFoundException('Employee salary structure not found.');
    return salary;
  }

  async getEmployeeSalaryHistory(
    userId: string,
    organizationId?: string,
  ): Promise<EmployeeSalary[]> {
    await this.assertEmployeeInOrg(userId, organizationId);
    const history =
      await this.employeeSalaryRepository.findSalaryHistory(userId);
    return organizationId
      ? history.filter(
          (s) => !s.organization_id || s.organization_id === organizationId,
        )
      : history;
  }

  async getEmployeesList(
    enterpriseId: string,
    orgId: string,
    query: EmployeeQueryDto,
  ) {
    const [users, total] =
      await this.employeeSalaryRepository.queryEmployeesList(
        enterpriseId,
        orgId,
        query,
      );

    const data = await Promise.all(
      users.map(async (u: any) => {
        const base = {
          id: u.id,
          name: u.fullName,
          employee_code: u.user_profile?.employee_id || null,
          department: u.department?.name || null,
        };

        const salary = await this.employeeSalaryRepository.findActiveSalary(
          u.id,
        );
        if (!salary) {
          return {
            ...base,
            annual_ctc: null,
            monthly_ctc: null,
            gross: null,
            deductions: null,
            take_home: null,
          };
        }

        const withComponents =
          await this.employeeSalaryRepository.findSalaryWithComponents(
            salary.id,
          );

        const components = withComponents?.components ?? [];
        const monthlyEarnings = components
          .filter((c) => c.component_type === ComponentType.EARNING)
          .reduce((s, c) => s + Number(c.value), 0);
        const monthlyDeductions = components
          .filter((c) => c.component_type === ComponentType.DEDUCTION)
          .reduce((s, c) => s + Number(c.value), 0);

        return {
          ...base,
          annual_ctc: Number(salary.ctc),
          monthly_ctc: Math.round(Number(salary.ctc) / 12),
          gross: Math.round(monthlyEarnings),
          deductions: Math.round(monthlyDeductions),
          take_home: Math.round(monthlyEarnings - monthlyDeductions),
        };
      }),
    );

    return { data, total, page: query.page || 1, limit: query.limit || 10 };
  }

  async getEmployeeSalaryStructure(userId: string, organizationId?: string) {
    const user = await this.employeeSalaryRepository.findUserWithProfile(
      userId,
      organizationId,
    );
    if (!user || (organizationId && user.organization_id !== organizationId)) {
      throw new NotFoundException('Employee not found.');
    }

    const salary = await this.employeeSalaryRepository.findActiveSalary(userId);

    if (!salary) {
      return {
        employee: {
          name: user.fullName,
          employee_code: user.user_profile?.employee_id || null,
          department: (user as any).department?.name || null,
        },
        ctc: 0,
        version: null,
        template_id: null,
        template_name: null,
        components: [],
      };
    }

    const salaryWithComponents =
      await this.employeeSalaryRepository.findSalaryWithComponents(salary.id);

    if (!salaryWithComponents)
      throw new NotFoundException('Salary record not found.');

    const templateId = salaryWithComponents.template_id ?? null;
    const templateName = templateId
      ? await this.resolveTemplateName(templateId, organizationId)
      : null;

    return {
      employee: {
        name: user.fullName,
        employee_code: user.user_profile?.employee_id || null,
        department: (user as any).department?.name || null,
      },
      ctc: salaryWithComponents.ctc,
      version: salaryWithComponents.version_number,
      effective_from: salaryWithComponents.effective_from,
      template_id: templateId,
      template_name: templateName,
      components: (salaryWithComponents.components ?? []).map(
        (c: EmployeeSalaryComponent) => ({
          component_name: c.component_name,
          component_type: c.component_type,
          value: c.value,
          calculation_type: c.calculation_type,
          is_residual: c.is_residual,
          calculation_priority: c.calculation_priority,
        }),
      ),
    };
  }

  async updateEmployeeSalaryStructure(
    enterpriseId: string,
    organizationId: string,
    userId: string,
    dto: UpdateEmployeeSalaryDto,
  ) {
    await this.assertEmployeeInOrg(userId, organizationId);
    const salary = await this.employeeSalaryRepository.findActiveSalary(userId);
    if (
      !salary ||
      (salary.organization_id && salary.organization_id !== organizationId)
    ) {
      throw new NotFoundException('Employee salary structure not found.');
    }

    const existing =
      await this.employeeSalaryRepository.findSalaryWithComponents(salary.id);
    if (!existing) throw new NotFoundException('Salary record not found.');

    this.auditContext.setPreValue(
      existing as unknown as Record<string, unknown>,
    );

    const updatesMap = new Map(
      dto.components.map((u) => [u.component_name, u.value]),
    );

    const updatedComponents = (existing.components ?? []).map(
      (c: EmployeeSalaryComponent) => ({
        component_name: c.component_name,
        component_type: c.component_type,
        calculation_type: c.calculation_type,
        calculate_from: c.calculate_from,
        is_residual: c.is_residual,
        calculation_priority: c.calculation_priority,
        value: updatesMap.has(c.component_name)
          ? updatesMap.get(c.component_name)!
          : Number(c.value),
      }),
    );

    // Recalculate residual
    const totalEarnings = updatedComponents
      .filter(
        (c) => c.component_type === ComponentType.EARNING && !c.is_residual,
      )
      .reduce((sum: number, c) => sum + c.value, 0);

    for (const c of updatedComponents) {
      if (c.is_residual) {
        c.value = Math.max(0, Number(existing.ctc) - totalEarnings);
      }
    }

    const effectiveFrom = new Date(dto.effective_from);
    await this.employeeSalaryRepository.createNewVersion({
      user_id: userId,
      ctc: Number(existing.ctc),
      effective_from: effectiveFrom,
      enterprise_id: enterpriseId,
      organization_id: organizationId,
      components: updatedComponents,
    });

    void this.notifySalaryRevised({
      userId,
      organizationId,
      ctc: Number(existing.ctc),
      effectiveFrom,
      isUpdate: true,
    });

    return { message: 'Salary updated successfully.' };
  }

  /** Name of the template, or null if it no longer exists. */
  private async resolveTemplateName(
    templateId: string,
    organizationId?: string,
  ): Promise<string | null> {
    if (!organizationId) return null;
    try {
      const template = await this.templateEngine.getTemplateById(
        templateId,
        organizationId,
      );
      return template.name ?? null;
    } catch {
      return null;
    }
  }

  private async notifySalaryRevised(args: {
    userId: string;
    organizationId: string;
    ctc: number;
    effectiveFrom: Date;
    isUpdate: boolean;
  }): Promise<void> {
    if (!this.notificationService) return;
    try {
      const ctcLabel = `₹${Number(args.ctc).toLocaleString('en-IN')}`;
      const effectiveLabel = args.effectiveFrom.toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });
      await this.notificationService.broadcastAllChannels({
        user_id: args.userId,
        organization_id: args.organizationId,
        event_type: NotificationEventType.PAYROLL_SALARY_REVISED,
        title: args.isUpdate
          ? 'Your salary structure has been revised'
          : 'Your salary structure has been assigned',
        message: `Your compensation structure (Annual CTC: ${ctcLabel}) is effective from ${effectiveLabel}.`,
        metadata: {
          category: 'Compensation',
          details: [
            { label: 'Annual CTC', value: ctcLabel },
            { label: 'Effective From', value: effectiveLabel },
          ],
          ctaLabel: 'View Salary & Payslips',
          ctaUrl: `${this.notificationService.getFrontendUrl()}/payroll/payslips`,
        },
      });
    } catch {
      // Non-fatal
    }
  }
}
