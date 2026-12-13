import { MigrationInterface, QueryRunner } from 'typeorm';

export class DropLeadPasswordHash1797160000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF to_regclass('leads') IS NOT NULL THEN
          ALTER TABLE "leads" DROP COLUMN IF EXISTS "password_hash";
        END IF;
      END $$;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF to_regclass('leads') IS NOT NULL THEN
          ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "password_hash" character varying(255);
        END IF;
      END $$;
    `);
  }
}
