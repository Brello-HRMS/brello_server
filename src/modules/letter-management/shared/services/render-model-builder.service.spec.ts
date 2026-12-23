import { RenderModelBuilderService } from './render-model-builder.service';

describe('RenderModelBuilderService', () => {
  let service: RenderModelBuilderService;

  beforeEach(() => {
    service = new RenderModelBuilderService();
  });

  describe('substitute', () => {
    it('substitutes known placeholders and replaces missing keys with empty string', () => {
      const output = service.substitute(
        'Hello {{employee_name}}, welcome to {{organization_name}} ({{missing_key}}) - {{employee_name}}',
        {
          employee_name: 'Asha',
          organization_name: 'Acme Pvt Ltd',
        },
      );

      expect(output).toBe('Hello Asha, welcome to Acme Pvt Ltd () - Asha');
    });

    it('returns plain text untouched when there are no placeholders', () => {
      expect(service.substitute('Plain sentence.', {})).toBe('Plain sentence.');
    });
  });

  describe('build', () => {
    it('builds a full render model with substituted content, salary table, and signatory', () => {
      const salaryTable = {
        components: [{ component_name: 'Basic', amount: 30000 }],
        total: 360000,
      };
      const signatory = { name: 'Sarah Thomas', designation: 'HR Manager' };

      const result = service.build(
        {
          heading: 'Offer for {{employee_name}}',
          paragraphs: ['Role: {{designation}}', 'No: {{letter_number}}'],
          bullet_list: ['CTC: {{ctc}}'],
          include_salary_table: true,
        },
        {
          employee_name: 'Asha',
          designation: 'Engineer',
          letter_number: 'BRLO-2026-000001',
          ctc: '₹3,60,000',
        },
        salaryTable,
        signatory,
      );

      expect(result).toEqual({
        heading: 'Offer for Asha',
        blocks: [
          { type: 'paragraph', text: 'Role: Engineer' },
          { type: 'paragraph', text: 'No: BRLO-2026-000001' },
          { type: 'bullet', text: 'CTC: ₹3,60,000' },
        ],
        paragraphs: ['Role: Engineer', 'No: BRLO-2026-000001'],
        bulletList: ['CTC: ₹3,60,000'],
        salaryTable,
        signatory,
      });
    });

    it('sets empty heading when template heading is null and omits salaryTable when include_salary_table is false', () => {
      const result = service.build(
        {
          heading: null,
          paragraphs: ['Body {{employee_name}}'],
          bullet_list: [],
          include_salary_table: false,
        },
        { employee_name: 'Asha' },
        {
          components: [{ component_name: 'Basic', amount: 1000 }],
          total: 12000,
        },
        null,
      );

      expect(result).toEqual({
        heading: '',
        blocks: [{ type: 'paragraph', text: 'Body Asha' }],
        paragraphs: ['Body Asha'],
        bulletList: [],
        salaryTable: null,
        signatory: null,
      });
    });

    it('renders blocks in their stored order, mixing paragraphs and bullets', () => {
      const result = service.build(
        {
          heading: null,
          blocks: [
            { type: 'paragraph', text: 'Hi {{employee_name}}' },
            { type: 'bullet', text: 'Point one' },
            { type: 'paragraph', text: 'Closing' },
          ],
          paragraphs: ['ignored'],
          bullet_list: ['ignored'],
          include_salary_table: false,
        },
        { employee_name: 'Asha' },
        null,
        null,
      );

      expect(result.blocks).toEqual([
        { type: 'paragraph', text: 'Hi Asha' },
        { type: 'bullet', text: 'Point one' },
        { type: 'paragraph', text: 'Closing' },
      ]);
      expect(result.paragraphs).toEqual(['Hi Asha', 'Closing']);
      expect(result.bulletList).toEqual(['Point one']);
    });
  });
});
