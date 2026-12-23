import { inferTemplateType, LetterTemplateType } from './template-type.enum';
import { STARTER_LETTER_CATEGORIES } from '../../shared/seed/starter-letter-content';

describe('inferTemplateType', () => {
  it('maps every starter category to a specific type', () => {
    const types = STARTER_LETTER_CATEGORIES.map((c) =>
      inferTemplateType(c.name),
    );
    expect(types).toEqual([
      LetterTemplateType.OFFER,
      LetterTemplateType.CONFIRMATION,
      LetterTemplateType.TRANSFER,
      LetterTemplateType.PROBATION,
      LetterTemplateType.PROMOTION,
      LetterTemplateType.SALARY_REVISION,
      LetterTemplateType.EXPERIENCE,
      LetterTemplateType.RELIEVING,
      LetterTemplateType.EMPLOYMENT_PROOF,
    ]);
  });

  it('falls through to later names and finally OTHER', () => {
    expect(inferTemplateType('Onboarding', 'Appointment letter')).toBe(
      LetterTemplateType.OFFER,
    );
    expect(inferTemplateType(null, 'Welcome note')).toBe(
      LetterTemplateType.OTHER,
    );
  });
});
