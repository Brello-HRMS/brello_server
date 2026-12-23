import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Org-wide defaults the offer wizard pre-fills for probation and notice
 * period (instead of copying whatever the last offer used). Nullable: no
 * default means the wizard leaves the fields empty.
 */
export class AddOfferSettingsProbationNoticeDefaults1797340100000 implements MigrationInterface {
  name = 'AddOfferSettingsProbationNoticeDefaults1797340100000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE IF EXISTS "offer_settings"
        ADD COLUMN IF NOT EXISTS "default_probation_days" integer NULL,
        ADD COLUMN IF NOT EXISTS "default_notice_period_days" integer NULL;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE IF EXISTS "offer_settings"
        DROP COLUMN IF EXISTS "default_notice_period_days",
        DROP COLUMN IF EXISTS "default_probation_days";
    `);
  }
}
