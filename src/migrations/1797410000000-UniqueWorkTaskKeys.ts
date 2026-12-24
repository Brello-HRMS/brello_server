import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Task keys (WEB-12) must point at one task per organisation.
 * - work_projects.previous_key_prefixes: prefixes a project had before a
 *   rename, so old keys keep opening the task.
 * - Active projects that share a prefix inside one organisation are made
 *   unique: the oldest keeps it, the others get WEB2, WEB3… and their task
 *   keys are renamed to match (the old prefix is remembered).
 * - A unique index then stops two active projects taking the same prefix.
 * - An index on (organization_id, task_key) for lookups by key.
 */
export class UniqueWorkTaskKeys1797410000000 implements MigrationInterface {
  name = 'UniqueWorkTaskKeys1797410000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "work_projects"
        ADD COLUMN IF NOT EXISTS "previous_key_prefixes" jsonb NOT NULL DEFAULT '[]';
    `);
    await queryRunner.query(
      `UPDATE "work_projects" SET "key_prefix" = upper("key_prefix") WHERE "key_prefix" <> upper("key_prefix")`,
    );

    const projects = (await queryRunner.query(`
      SELECT "id", "organization_id", "key_prefix"
        FROM "work_projects"
       WHERE "status" = 'ACTIVE'
       ORDER BY "organization_id", "created_at", "id"
    `)) as Array<{ id: string; organization_id: string; key_prefix: string }>;

    const takenByOrg = new Map<string, Set<string>>();
    for (const p of projects) {
      const set = takenByOrg.get(p.organization_id) ?? new Set<string>();
      set.add(p.key_prefix);
      takenByOrg.set(p.organization_id, set);
    }
    const keptByOrg = new Map<string, Set<string>>();
    for (const p of projects) {
      const kept = keptByOrg.get(p.organization_id) ?? new Set<string>();
      keptByOrg.set(p.organization_id, kept);
      if (!kept.has(p.key_prefix)) {
        kept.add(p.key_prefix);
        continue;
      }
      const taken = takenByOrg.get(p.organization_id) as Set<string>;
      let next = p.key_prefix;
      for (let n = 2; n < 1000; n++) {
        const suffix = String(n);
        next = `${p.key_prefix.slice(0, 10 - suffix.length)}${suffix}`;
        if (!taken.has(next)) break;
      }
      taken.add(next);
      kept.add(next);
      await queryRunner.query(
        `UPDATE "work_tasks"
            SET "task_key" = $1 || substr("task_key", length($2) + 1)
          WHERE "project_id" = $3 AND "task_key" LIKE $4`,
        [next, p.key_prefix, p.id, `${p.key_prefix}-%`],
      );
      await queryRunner.query(
        `UPDATE "work_projects"
            SET "key_prefix" = $1,
                "previous_key_prefixes" = "previous_key_prefixes" || to_jsonb($2::text)
          WHERE "id" = $3`,
        [next, p.key_prefix, p.id],
      );
    }

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_work_projects_org_key_prefix"
        ON "work_projects" ("organization_id", "key_prefix")
        WHERE "status" = 'ACTIVE';
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_work_tasks_org_task_key"
        ON "work_tasks" ("organization_id", "task_key");
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Renamed keys are kept: reverting them could clash again
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_work_tasks_org_task_key"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_work_projects_org_key_prefix"`,
    );
    await queryRunner.query(
      `ALTER TABLE "work_projects" DROP COLUMN IF EXISTS "previous_key_prefixes"`,
    );
  }
}
