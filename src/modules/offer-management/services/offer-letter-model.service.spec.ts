import {
  buildOfferLetterVariables,
  OfferLetterModelService,
} from './offer-letter-model.service';
import { RenderModelBuilderService } from '../../letter-management/shared/services/render-model-builder.service';
import { STARTER_LETTER_CATEGORIES } from '../../letter-management/shared/seed/starter-letter-content';
import { VARIABLE_REGISTRY } from '../../letter-management/shared/registry/variable-registry';
import { Department } from '../../departments/entities/department.entity';
import { Designation } from '../../designations/entities/designation.entity';

describe('buildOfferLetterVariables', () => {
  const facts = {
    candidateName: 'Asha Rao',
    offerNumber: 'OFF-2026-0007',
    position: 'Backend Engineer',
    designationTitle: 'Software Engineer II',
    departmentName: 'Engineering',
    joiningDate: '2026-02-01',
    ctcAnnual: '1200000.00',
    organizationName: 'Acme Pvt Ltd',
    organizationAddress: 'Bengaluru, KA',
    signatory: { name: 'Sarah Thomas', designation: 'HR Head' },
    probationDays: 90,
    noticePeriodDays: 60,
    dateFormat: 'DD MMM YYYY',
    today: new Date(2026, 0, 10),
  };

  it('fills every Variable Registry key', () => {
    const values = buildOfferLetterVariables(facts);
    for (const def of VARIABLE_REGISTRY) {
      expect(values).toHaveProperty(def.key);
    }
  });

  it('formats CTC as currency, dates with the org pattern, and uses names not ids', () => {
    const values = buildOfferLetterVariables(facts);
    expect(values.ctc).toBe('₹12,00,000');
    expect(values.doj).toBe('01 Feb 2026');
    expect(values.joining_date).toBe('01 Feb 2026');
    expect(values.today_date).toBe('10 Jan 2026');
    expect(values.department).toBe('Engineering');
    expect(values.designation).toBe('Software Engineer II');
    expect(values.position).toBe('Backend Engineer');
    expect(values.employee_name).toBe('Asha Rao');
    expect(values.candidate_name).toBe('Asha Rao');
    expect(values.organization_name).toBe('Acme Pvt Ltd');
    expect(values.letter_number).toBe('OFF-2026-0007');
    expect(values.signatory_name).toBe('Sarah Thomas');
    expect(values.probation_period).toBe('90 days');
  });

  it('honours the configured date format', () => {
    const values = buildOfferLetterVariables({
      ...facts,
      dateFormat: 'MMMM D, YYYY',
    });
    expect(values.doj).toBe('February 1, 2026');
  });

  it('falls back between position and designation title', () => {
    expect(
      buildOfferLetterVariables({ ...facts, designationTitle: null })
        .designation,
    ).toBe('Backend Engineer');
    expect(
      buildOfferLetterVariables({ ...facts, position: null }).position,
    ).toBe('Software Engineer II');
  });

  it('leaves no placeholder of the seeded Offer Letter template blank', () => {
    const values = buildOfferLetterVariables(facts);
    const offer = STARTER_LETTER_CATEGORIES.find(
      (c) => c.name === 'Offer Letter',
    )!.template;
    const builder = new RenderModelBuilderService();
    const model = builder.build(
      { ...offer, heading: offer.heading },
      values,
      null,
      null,
    );
    const text = [model.heading, ...model.blocks.map((b) => b.text)].join('\n');
    expect(text).toContain('Dear Asha Rao,');
    expect(text).toContain(
      'position of Software Engineer II in the Engineering department at Acme Pvt Ltd',
    );
    expect(text).toContain('Your date of joining will be 01 Feb 2026');
    expect(text).toContain('will be ₹12,00,000');
    expect(text).not.toMatch(/\{\{|\s,| {2}/);
  });
});

describe('OfferLetterModelService.render', () => {
  const template = {
    id: 'tpl-1',
    heading: 'Offer for {{employee_name}}',
    blocks: [
      { type: 'paragraph', text: 'Dept: {{department}}' },
      { type: 'bullet', text: 'CTC {{ctc}}' },
      { type: 'paragraph', text: 'Code: {{employee_code}}' },
    ],
    paragraphs: [],
    bullet_list: [],
    include_salary_table: true,
    signatory_id: null,
  };

  function makeService() {
    const deptRepo = {
      findOne: jest.fn().mockResolvedValue({ id: 'dep-1', name: 'Design' }),
    };
    const desigRepo = {
      findOne: jest
        .fn()
        .mockResolvedValue({ id: 'des-1', title: 'Designer', org_id: 'org-1' }),
    };
    const dataSource = {
      getRepository: jest.fn((entity: unknown) =>
        entity === Department
          ? deptRepo
          : entity === Designation
            ? desigRepo
            : { findOne: jest.fn().mockResolvedValue(null) },
      ),
    };
    const service = new OfferLetterModelService(
      { findOneByOrg: jest.fn().mockResolvedValue(template) } as any,
      {
        findOneByOrg: jest
          .fn()
          .mockResolvedValue({ first_name: 'Asha', last_name: 'Rao' }),
      } as any,
      {
        findOneByOrg: jest.fn().mockResolvedValue(null),
        findDefaultForOrg: jest
          .fn()
          .mockResolvedValue({ name: 'Sarah', designation: 'HR' }),
      } as any,
      {
        findByOrg: jest.fn().mockResolvedValue({ date_format: 'YYYY-MM-DD' }),
      } as any,
      {
        findByOrganizationId: jest
          .fn()
          .mockResolvedValue({ name: 'Acme', address: 'MG Road' }),
      } as any,
      new RenderModelBuilderService(),
      dataSource as any,
    );
    return { service, deptRepo };
  }

  it('resolves department name, keeps block order, builds salary table and reports blank placeholders', async () => {
    const { service, deptRepo } = makeService();
    const result = await service.render({
      organization_id: 'org-1',
      candidate_id: 'cand-1',
      template_id: 'tpl-1',
      department_id: 'dep-1',
      designation_id: 'des-1',
      ctc_annual: 600000,
      salary_components: [{ name: 'Basic', amount: 25000 }],
    });

    expect(deptRepo.findOne).toHaveBeenCalledWith({
      where: { id: 'dep-1', organization_id: 'org-1' },
    });
    expect(result!.model.heading).toBe('Offer for Asha Rao');
    expect(result!.model.blocks).toEqual([
      { type: 'paragraph', text: 'Dept: Design' },
      { type: 'bullet', text: 'CTC ₹6,00,000' },
      { type: 'paragraph', text: 'Code: ' },
    ]);
    expect(result!.model.salaryTable).toEqual({
      components: [{ component_name: 'Basic', amount: 25000 }],
      total: 600000,
    });
    expect(result!.model.signatory).toEqual({
      name: 'Sarah',
      designation: 'HR',
    });
    expect(result!.missing).toEqual(['employee_code']);
  });

  it('returns null without a template', async () => {
    const { service } = makeService();
    await expect(
      service.render({
        organization_id: 'org-1',
        candidate_id: 'cand-1',
        template_id: null,
      }),
    ).resolves.toBeNull();
  });
});
