import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { RenderModelBuilderService } from '../../letter-management/shared/services/render-model-builder.service';
import { LetterTemplateRepository } from '../../letter-management/templates/repositories/letter-template.repository';
import { SignatoryRepository } from '../../letter-management/signatories/repositories/signatory.repository';
import { LetterSettingsRepository } from '../../letter-management/settings/repositories/letter-settings.repository';
import { OrganizationProfileService } from '../../organization/services/organization-profile.service';
import { Department } from '../../departments/entities/department.entity';
import { Designation } from '../../designations/entities/designation.entity';
import { User } from '../../user/entities/user.entity';
import { OfferCandidateRepository } from '../repositories/offer-candidate.repository';
import {
  formatCurrency,
  formatDate,
} from '../../letter-management/shared/utils/formatters';
import { extractVariableKeys } from '../../letter-management/shared/registry/variable-registry';
import { resolveBlocks } from '../../letter-management/shared/utils/blocks';
import type { LetterTemplate } from '../../letter-management/templates/entities/letter-template.entity';
import type {
  RenderModel,
  SalaryTableModel,
  SignatoryModel,
} from '../../letter-management/shared/interfaces/render-model.interface';

/** Everything a letter needs from an offer — a saved Offer or an unsaved wizard draft. */
export interface OfferLetterInput {
  organization_id: string;
  candidate_id: string;
  template_id: string | null;
  offer_number?: string | null;
  position?: string | null;
  department_id?: string | null;
  designation_id?: string | null;
  joining_date?: Date | string | null;
  reporting_manager_id?: string | null;
  work_location?: string | null;
  probation_days?: number | null;
  notice_period_days?: number | null;
  ctc_annual?: number | string | null;
  salary_components?: Array<{ name: string; amount: number }> | null;
}

/** Already-looked-up facts the variable map is built from. Pure input — no DB. */
export interface OfferLetterFacts {
  candidateName: string;
  offerNumber?: string | null;
  position?: string | null;
  designationTitle?: string | null;
  departmentName?: string | null;
  joiningDate?: Date | string | null;
  ctcAnnual?: number | string | null;
  organizationName?: string | null;
  organizationAddress?: string | null;
  reportingManagerName?: string | null;
  workLocation?: string | null;
  probationDays?: number | null;
  noticePeriodDays?: number | null;
  signatory?: SignatoryModel | null;
  dateFormat?: string | null;
  today?: Date;
}

/**
 * Builds the {{placeholder}} values for an offer letter. Covers every key in
 * the letter-management Variable Registry (the starter "Offer Letter"
 * template uses employee_name, designation, department, organization_name,
 * doj and ctc) plus the older offer-only aliases (candidate_name, position,
 * joining_date) so templates written against either set render fully.
 */
export function buildOfferLetterVariables(
  facts: OfferLetterFacts,
): Record<string, string> {
  const fmt = facts.dateFormat;
  const designation = facts.designationTitle || facts.position || '';
  const position = facts.position || facts.designationTitle || '';
  const doj = formatDate(facts.joiningDate ?? null, fmt);
  const days = (n: number | null | undefined) =>
    n === null || n === undefined ? '' : `${n} days`;

  return {
    // Registry keys
    employee_name: facts.candidateName,
    employee_code: '',
    doj,
    designation,
    department: facts.departmentName ?? '',
    ctc: formatCurrency(facts.ctcAnnual ?? null),
    organization_name: facts.organizationName ?? '',
    organization_address: facts.organizationAddress ?? '',
    today_date: formatDate(facts.today ?? new Date(), fmt),
    letter_number: facts.offerNumber ?? '',
    signatory_name: facts.signatory?.name ?? '',
    signatory_designation: facts.signatory?.designation ?? '',
    // Offer-specific aliases (older offer templates)
    candidate_name: facts.candidateName,
    position,
    joining_date: doj,
    offer_number: facts.offerNumber ?? '',
    reporting_manager: facts.reportingManagerName ?? '',
    work_location: facts.workLocation ?? '',
    probation_period: days(facts.probationDays),
    notice_period: days(facts.noticePeriodDays),
  };
}

export interface OfferLetterRender {
  model: RenderModel;
  values: Record<string, string>;
  /** Placeholder keys the template uses that came out empty for this offer. */
  missing: string[];
  template: LetterTemplate;
}

/**
 * The one place an offer is turned into a letter render model. Used by the
 * PDF generator and by the preview endpoints, so what HR previews is what the
 * candidate receives.
 */
@Injectable()
export class OfferLetterModelService {
  private readonly logger = new Logger(OfferLetterModelService.name);

  constructor(
    private readonly templateRepo: LetterTemplateRepository,
    private readonly candidateRepo: OfferCandidateRepository,
    private readonly signatoryRepo: SignatoryRepository,
    private readonly letterSettingsRepo: LetterSettingsRepository,
    private readonly organizationProfileService: OrganizationProfileService,
    private readonly renderModelBuilder: RenderModelBuilderService,
    private readonly dataSource: DataSource,
  ) {}

  async render(
    input: OfferLetterInput,
    defaultSignatoryId?: string | null,
  ): Promise<OfferLetterRender | null> {
    if (!input.template_id) return null;

    const template = await this.templateRepo.findOneByOrg(
      input.template_id,
      input.organization_id,
    );
    if (!template) return null;

    const candidate = await this.candidateRepo.findOneByOrg(
      input.candidate_id,
      input.organization_id,
    );
    if (!candidate) return null;

    const [
      signatory,
      departmentName,
      designationTitle,
      org,
      reportingManagerName,
      dateFormat,
    ] = await Promise.all([
      this.resolveSignatory(
        input.organization_id,
        template.signatory_id ?? defaultSignatoryId ?? null,
      ),
      this.lookupDepartmentName(input.department_id, input.organization_id),
      this.lookupDesignationTitle(input.designation_id, input.organization_id),
      this.lookupOrganization(input.organization_id),
      this.lookupUserName(input.reporting_manager_id, input.organization_id),
      this.lookupDateFormat(input.organization_id),
    ]);

    const values = buildOfferLetterVariables({
      candidateName: [candidate.first_name, candidate.last_name]
        .filter(Boolean)
        .join(' '),
      offerNumber: input.offer_number,
      position: input.position,
      designationTitle,
      departmentName,
      joiningDate: input.joining_date,
      ctcAnnual: input.ctc_annual,
      organizationName: org.name,
      organizationAddress: org.address,
      reportingManagerName,
      workLocation: input.work_location,
      probationDays: input.probation_days,
      noticePeriodDays: input.notice_period_days,
      signatory,
      dateFormat,
    });

    let salaryTable: SalaryTableModel | null = null;
    if (template.include_salary_table && input.salary_components?.length) {
      salaryTable = {
        components: input.salary_components.map((c) => ({
          component_name: c.name,
          amount: c.amount,
        })),
        total: input.ctc_annual ?? 0,
      };
    }

    const model = this.renderModelBuilder.build(
      template,
      values,
      salaryTable,
      signatory,
    );

    const used = extractVariableKeys([
      template.heading ?? '',
      ...resolveBlocks(template).map((b) => b.text),
    ]);
    const missing = used.filter((key) => !values[key]?.trim());

    return { model, values, missing, template };
  }

  private async resolveSignatory(
    organizationId: string,
    signatoryId: string | null,
  ): Promise<SignatoryModel | null> {
    let sig = signatoryId
      ? await this.signatoryRepo.findOneByOrg(signatoryId, organizationId)
      : null;
    if (!sig) sig = await this.signatoryRepo.findDefaultForOrg(organizationId);
    return sig ? { name: sig.name, designation: sig.designation } : null;
  }

  private async lookupDepartmentName(
    id: string | null | undefined,
    organizationId: string,
  ): Promise<string | null> {
    if (!id) return null;
    const dept = await this.dataSource
      .getRepository(Department)
      .findOne({ where: { id, organization_id: organizationId } });
    return dept?.name ?? null;
  }

  private async lookupDesignationTitle(
    id: string | null | undefined,
    organizationId: string,
  ): Promise<string | null> {
    if (!id) return null;
    const designation = await this.dataSource
      .getRepository(Designation)
      .findOne({ where: { id } });
    if (
      !designation ||
      (designation.org_id && designation.org_id !== organizationId)
    ) {
      return null;
    }
    return designation.title;
  }

  private async lookupUserName(
    id: string | null | undefined,
    organizationId: string,
  ): Promise<string | null> {
    if (!id) return null;
    const user = await this.dataSource
      .getRepository(User)
      .findOne({ where: { id, organization_id: organizationId } });
    if (!user) return null;
    return [user.first_name, user.last_name].filter(Boolean).join(' ') || null;
  }

  private async lookupOrganization(
    organizationId: string,
  ): Promise<{ name: string | null; address: string | null }> {
    try {
      const org =
        await this.organizationProfileService.findByOrganizationId(
          organizationId,
        );
      return {
        name: org?.name ?? null,
        address:
          [org?.address, org?.city, org?.state, org?.zip_code]
            .filter(Boolean)
            .join(', ') || null,
      };
    } catch (error) {
      this.logger.warn(
        `No organization profile for ${organizationId}: ${(error as Error).message}`,
      );
      return { name: null, address: null };
    }
  }

  private async lookupDateFormat(
    organizationId: string,
  ): Promise<string | null> {
    const settings = await this.letterSettingsRepo.findByOrg(organizationId);
    return settings?.date_format ?? null;
  }
}
