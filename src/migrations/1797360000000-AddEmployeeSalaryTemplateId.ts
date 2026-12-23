import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Remembers which salary template an employee's salary version was built
 * from, so editing a salary can pre-fill the same template. Nullable: older
 * versions and ad-hoc salaries (e.g. synced from an offer) have no template.
 * No foreign key on purpose — deleting a template must not touch salary
 * history.
 */
export class AddEmployeeSalaryTemplateId1797360000000 implements MigrationInterface {
  name = 'AddEmployeeSalaryTemplateId1797360000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "employee_salary"
        ADD COLUMN IF NOT EXISTS "template_id" uuid NULL;
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_employee_salary_template_id"
        ON "employee_salary" ("template_id");
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_employee_salary_template_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_salary" DROP COLUMN IF EXISTS "template_id"`,
    );
  }
}
