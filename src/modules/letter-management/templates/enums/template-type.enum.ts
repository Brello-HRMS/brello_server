/**
 * What a letter template is FOR — independent of the free-text category name
 * an admin may rename at any time. The offer wizard lists only OFFER
 * templates; everything else is issued to existing employees.
 */
export enum LetterTemplateType {
  OFFER = 'OFFER',
  CONFIRMATION = 'CONFIRMATION',
  PROMOTION = 'PROMOTION',
  SALARY_REVISION = 'SALARY_REVISION',
  TRANSFER = 'TRANSFER',
  PROBATION = 'PROBATION',
  EXPERIENCE = 'EXPERIENCE',
  RELIEVING = 'RELIEVING',
  EMPLOYMENT_PROOF = 'EMPLOYMENT_PROOF',
  OTHER = 'OTHER',
}

/**
 * Ordered keyword rules used to infer a type from a category/template name.
 * Mirrored by the SQL CASE in the 1797340000000 backfill migration — keep the
 * two in step.
 */
const TYPE_RULES: Array<[RegExp, LetterTemplateType]> = [
  [/offer|appointment/i, LetterTemplateType.OFFER],
  [/experience/i, LetterTemplateType.EXPERIENCE],
  [/reliev/i, LetterTemplateType.RELIEVING],
  [/confirm/i, LetterTemplateType.CONFIRMATION],
  [/promot/i, LetterTemplateType.PROMOTION],
  [/increment|salary|revision|appraisal/i, LetterTemplateType.SALARY_REVISION],
  [/transfer/i, LetterTemplateType.TRANSFER],
  [/probation/i, LetterTemplateType.PROBATION],
  [
    /proof of employment|employment proof|employment verification/i,
    LetterTemplateType.EMPLOYMENT_PROOF,
  ],
];

export function inferTemplateType(
  ...names: Array<string | null | undefined>
): LetterTemplateType {
  for (const name of names) {
    if (!name) continue;
    for (const [pattern, type] of TYPE_RULES) {
      if (pattern.test(name)) return type;
    }
  }
  return LetterTemplateType.OTHER;
}
