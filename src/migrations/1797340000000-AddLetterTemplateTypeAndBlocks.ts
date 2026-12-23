import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Letter templates get:
 *  - `template_type` — what the template is for (OFFER, EXPERIENCE, …), so the
 *    offer wizard no longer guesses from the free-text category name.
 *    Backfilled from the category name, then the template name, using the same
 *    keyword rules as inferTemplateType() in template-type.enum.ts.
 *  - `blocks` — one ordered list of paragraph/bullet blocks. Backfilled as all
 *    paragraphs followed by all bullets, which is exactly how existing letters
 *    print today, so nothing changes visually.
 * Issued letters get a nullable `blocks_snapshot` (old rows stay null and keep
 * their paragraphs/bullets snapshots).
 *
 * Idempotent: columns use IF NOT EXISTS and backfills only touch rows that
 * have not been filled yet. Skips silently when a table does not exist.
 */
export class AddLetterTemplateTypeAndBlocks1797340000000 implements MigrationInterface {
  name = 'AddLetterTemplateTypeAndBlocks1797340000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE IF EXISTS "letter_templates"
        ADD COLUMN IF NOT EXISTS "template_type" varchar(30) NOT NULL DEFAULT 'OTHER',
        ADD COLUMN IF NOT EXISTS "blocks" jsonb NULL;
    `);

    await queryRunner.query(`
      ALTER TABLE IF EXISTS "issued_letters"
        ADD COLUMN IF NOT EXISTS "blocks_snapshot" jsonb NULL;
    `);

    await queryRunner.query(`
      DO $$
      BEGIN
        IF to_regclass('letter_templates') IS NULL THEN
          RETURN;
        END IF;

        -- Type: first matching keyword in the category name, then the template name.
        UPDATE "letter_templates" t
        SET "template_type" = COALESCE(
          (
            SELECT CASE
              WHEN src ~* '(offer|appointment)' THEN 'OFFER'
              WHEN src ~* 'experience' THEN 'EXPERIENCE'
              WHEN src ~* 'reliev' THEN 'RELIEVING'
              WHEN src ~* 'confirm' THEN 'CONFIRMATION'
              WHEN src ~* 'promot' THEN 'PROMOTION'
              WHEN src ~* '(increment|salary|revision|appraisal)' THEN 'SALARY_REVISION'
              WHEN src ~* 'transfer' THEN 'TRANSFER'
              WHEN src ~* 'probation' THEN 'PROBATION'
              WHEN src ~* '(proof of employment|employment proof|employment verification)' THEN 'EMPLOYMENT_PROOF'
            END
            FROM (
              SELECT c."name" AS src, 1 AS ord
              FROM "letter_categories" c
              WHERE c."id" = t."category_id"
              UNION ALL
              SELECT t."name", 2
            ) names
            WHERE src ~* '(offer|appointment|experience|reliev|confirm|promot|increment|salary|revision|appraisal|transfer|probation|proof of employment|employment proof|employment verification)'
            ORDER BY ord
            LIMIT 1
          ),
          'OTHER'
        )
        WHERE t."template_type" = 'OTHER';

        -- Blocks: paragraphs first, then bullets (today's print order).
        UPDATE "letter_templates" t
        SET "blocks" = COALESCE(
          (
            SELECT jsonb_agg(b.block ORDER BY b.grp, b.pos)
            FROM (
              SELECT 1 AS grp, p.pos, jsonb_build_object('type', 'paragraph', 'text', p.txt) AS block
              FROM jsonb_array_elements_text(COALESCE(t."paragraphs", '[]'::jsonb)) WITH ORDINALITY AS p(txt, pos)
              UNION ALL
              SELECT 2 AS grp, l.pos, jsonb_build_object('type', 'bullet', 'text', l.txt)
              FROM jsonb_array_elements_text(COALESCE(t."bullet_list", '[]'::jsonb)) WITH ORDINALITY AS l(txt, pos)
            ) b
          ),
          '[]'::jsonb
        )
        WHERE t."blocks" IS NULL;
      END
      $$;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE IF EXISTS "issued_letters" DROP COLUMN IF EXISTS "blocks_snapshot"`,
    );
    await queryRunner.query(
      `ALTER TABLE IF EXISTS "letter_templates" DROP COLUMN IF EXISTS "blocks"`,
    );
    await queryRunner.query(
      `ALTER TABLE IF EXISTS "letter_templates" DROP COLUMN IF EXISTS "template_type"`,
    );
  }
}
