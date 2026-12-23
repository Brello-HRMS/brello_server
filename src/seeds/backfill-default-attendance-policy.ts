/**
 * Backfills the default attendance policy (see
 * ../modules/attendance/seed/default-attendance-policy.ts) into every
 * organization that has no attendance rule today: a "General" 09:00–18:00
 * shift, "Saturday & Sunday off", and a rule combining them marked as the org
 * default (is_default = true), so everyone without an explicit assignment —
 * including future joiners — is covered.
 *
 * organization.service.ts seeds this automatically for new orgs — this script
 * only catches up orgs created before that.
 *
 * Requires migration 1797351000000-AddAttendanceRuleIsDefault.
 *
 * Safe to re-run: an org is only touched if it currently has zero non-deleted
 * attendance_rules; a shift / weekly off with the default name is reused.
 *
 * Usage:
 *   npx ts-node src/seeds/backfill-default-attendance-policy.ts
 *   DB_SCHEMA=brello_dev npx ts-node src/seeds/backfill-default-attendance-policy.ts
 *   DRY_RUN=1 npx ts-node src/seeds/backfill-default-attendance-policy.ts
 */
import { createClient, getSchema } from './_db';
import {
  DEFAULT_RULE,
  DEFAULT_SHIFT,
  DEFAULT_WEEKLY_OFF,
} from '../modules/attendance/seed/default-attendance-policy';

const SCHEMA = getSchema();
const DRY_RUN = process.env.DRY_RUN === '1';

async function main(): Promise<void> {
  const client = createClient();
  await client.connect();
  await client.query(`SET search_path TO ${SCHEMA}, public`);

  try {
    const { rows: orgs } = await client.query<{
      organization_id: string;
      enterprise_id: string | null;
    }>(
      `SELECT o.id AS organization_id, o.enterprise_id
         FROM organizations o
        WHERE NOT EXISTS (
          SELECT 1 FROM attendance_rules ar
           WHERE ar.organization_id = o.id AND ar.is_deleted = false
        )`,
    );

    if (!orgs.length) {
      console.log('Every organization already has an attendance rule.');
      return;
    }

    console.log(
      `→ ${DRY_RUN ? '[dry run] would seed' : 'Seeding'} the default attendance policy for ${orgs.length} organization(s)...`,
    );
    if (DRY_RUN) {
      for (const org of orgs) console.log(`  - ${org.organization_id}`);
      return;
    }

    let done = 0;
    for (const { organization_id: orgId, enterprise_id: entId } of orgs) {
      await client.query('BEGIN');
      try {
        const shiftId = await findOrInsert(
          client,
          `SELECT id FROM shifts
            WHERE organization_id = $1 AND name = $2 AND is_deleted = false
            LIMIT 1`,
          [orgId, DEFAULT_SHIFT.name],
          `INSERT INTO shifts (id, name, start_time, end_time, late_grace_minutes,
                               full_day_hours, half_day_hours,
                               organization_id, enterprise_id, status, created_at, updated_at)
           VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, 'ACTIVE', now(), now())
           RETURNING id`,
          [
            DEFAULT_SHIFT.name,
            DEFAULT_SHIFT.start_time,
            DEFAULT_SHIFT.end_time,
            DEFAULT_SHIFT.late_grace_minutes,
            DEFAULT_SHIFT.full_day_hours,
            DEFAULT_SHIFT.half_day_hours,
            orgId,
            entId,
          ],
        );

        const weeklyOffId = await findOrInsert(
          client,
          `SELECT id FROM weekly_offs
            WHERE organization_id = $1 AND name = $2 AND is_deleted = false
            LIMIT 1`,
          [orgId, DEFAULT_WEEKLY_OFF.name],
          `INSERT INTO weekly_offs (id, name, days, saturday_rule,
                                    organization_id, enterprise_id, status, created_at, updated_at)
           VALUES (gen_random_uuid(), $1, $2::weekly_offs_days_enum[], $3, $4, $5, 'ACTIVE', now(), now())
           RETURNING id`,
          [
            DEFAULT_WEEKLY_OFF.name,
            DEFAULT_WEEKLY_OFF.days,
            DEFAULT_WEEKLY_OFF.saturday_rule,
            orgId,
            entId,
          ],
        );

        await client.query(
          `INSERT INTO attendance_rules (id, name, shift_id, weekly_off_id,
                                         full_day_hours, half_day_hours, overtime_after_hours,
                                         is_default, organization_id, enterprise_id,
                                         status, created_at, updated_at)
           VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, true, $7, $8, 'ACTIVE', now(), now())`,
          [
            DEFAULT_RULE.name,
            shiftId,
            weeklyOffId,
            DEFAULT_RULE.full_day_hours,
            DEFAULT_RULE.half_day_hours,
            DEFAULT_RULE.overtime_after_hours,
            orgId,
            entId,
          ],
        );

        await client.query('COMMIT');
        done += 1;
        console.log(`  ✓ ${orgId}`);
      } catch (err) {
        await client.query('ROLLBACK');
        console.error(`  ✗ ${orgId}: ${(err as Error).message}`);
      }
    }
    console.log(`Done — seeded ${done}/${orgs.length} organization(s).`);
  } finally {
    await client.end();
  }
}

async function findOrInsert(
  client: ReturnType<typeof createClient>,
  selectSql: string,
  selectParams: unknown[],
  insertSql: string,
  insertParams: unknown[],
): Promise<string> {
  const found = await client.query<{ id: string }>(selectSql, selectParams);
  if (found.rows[0]) return found.rows[0].id;
  const inserted = await client.query<{ id: string }>(insertSql, insertParams);
  return inserted.rows[0].id;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
