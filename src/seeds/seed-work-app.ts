/**
 * Registers the WORK app & WORK_BOARD module and grants access to a user.
 *
 * Usage:
 *   WORK_USER_EMAIL=mohd.samir@brello.co.in npx ts-node src/seeds/seed-work-app.ts
 */
import { createClient, getSchema } from './_db';

const SCHEMA = getSchema();
const EMAIL = process.env.WORK_USER_EMAIL ?? 'mohd.samir@brello.co.in';

async function main(): Promise<void> {
  const c = createClient();
  await c.connect();
  await c.query(`SET search_path TO ${SCHEMA}, public`);

  try {
    const u = await c.query(
      `SELECT id, organization_id, enterprise_id FROM users WHERE email = $1`,
      [EMAIL],
    );
    if (!u.rowCount) throw new Error(`User ${EMAIL} not found`);
    const userId: string = u.rows[0].id;
    const orgId: string = u.rows[0].organization_id;
    const enterpriseId: string | null = u.rows[0].enterprise_id;

    const roles = await c.query(
      `SELECT urm.role_id, r.name AS role_name, a.name AS app_name
         FROM user_role_map urm
         JOIN role r ON r.id = urm.role_id
         LEFT JOIN app a ON a.id = r.app_id
        WHERE urm.user_id = $1 AND urm.organization_id = $2 AND r.status = 'ACTIVE'`,
      [userId, orgId],
    );
    if (!roles.rowCount) {
      throw new Error(`User ${EMAIL} has no active roles in org ${orgId}`);
    }

    const actions = await c.query(
      `SELECT id FROM actions WHERE status = 'ACTIVE'`,
    );
    const actionIds: string[] = actions.rows.map((r: { id: string }) => r.id);

    const plan = await c.query(
      `SELECT plan_id FROM organization_subscription
        WHERE organization_id = $1 AND sub_status = 'Active'
        ORDER BY start_date DESC LIMIT 1`,
      [orgId],
    );
    const planId: string | null = plan.rows[0]?.plan_id ?? null;

    await c.query('BEGIN');

    // 1. Ensure WORK app exists
    let workAppId: string;
    const existingApp = await c.query(
      `SELECT id FROM app WHERE name = 'WORK' LIMIT 1`,
    );
    if (existingApp.rowCount) {
      workAppId = existingApp.rows[0].id;
      await c.query(
        `UPDATE app SET status = 'ACTIVE', priority = 3, icon = COALESCE(icon, 'Kanban') WHERE id = $1`,
        [workAppId],
      );
    } else {
      const insApp = await c.query(
        `INSERT INTO app (id, name, description, icon, priority, status)
         VALUES (gen_random_uuid(), 'WORK', 'Work & Project Management', 'Kanban', 3, 'ACTIVE')
         RETURNING id`,
      );
      workAppId = insApp.rows[0].id;
      console.log(`+ created app WORK (${workAppId})`);
    }

    // 2. Ensure WORK_BOARD module exists under WORK app
    let workModuleId: string;
    const existingMod = await c.query(
      `SELECT id FROM modules WHERE app_id = $1 AND code = 'WORK_BOARD' LIMIT 1`,
      [workAppId],
    );
    if (existingMod.rowCount) {
      workModuleId = existingMod.rows[0].id;
    } else {
      const insMod = await c.query(
        `INSERT INTO modules (id, name, code, app_id, wbs_code, type, icon, path, status, modified_by)
         VALUES (gen_random_uuid(), 'Work & Tasks', 'WORK_BOARD', $1, '1', 'mod', 'Kanban', '/work', 'ACTIVE', $2)
         RETURNING id`,
        [workAppId, userId],
      );
      workModuleId = insMod.rows[0].id;
      console.log(`+ created module WORK_BOARD (${workModuleId})`);
    }

    // 3. Link WORK app in role_apps & grant WORK_BOARD module_access for user's roles
    let roleAppCount = 0;
    let grantRows = 0;
    for (const role of roles.rows) {
      const existsRoleApp = await c.query(
        `SELECT id FROM role_apps WHERE role_id = $1 AND app_id = $2 LIMIT 1`,
        [role.role_id, workAppId],
      );
      if (!existsRoleApp.rowCount) {
        await c.query(
          `INSERT INTO role_apps (id, role_id, app_id) VALUES (gen_random_uuid(), $1, $2)`,
          [role.role_id, workAppId],
        );
        roleAppCount++;
      }

      for (const actionId of actionIds) {
        await c.query(
          `INSERT INTO module_access (id, role_id, module_id, action_id, access_flag)
           VALUES (gen_random_uuid(), $1, $2, $3, true)
           ON CONFLICT (role_id, module_id, action_id) DO UPDATE SET access_flag = true`,
          [role.role_id, workModuleId, actionId],
        );
        grantRows++;
      }
    }

    // 4. Enable WORK_BOARD on the org's active subscription plan
    let planRows = 0;
    if (planId) {
      await c.query(
        `INSERT INTO plan_module (id, plan_id, module_id, enabled, status, organization_id, enterprise_id, modified_by)
         VALUES (gen_random_uuid(), $1, $2, true, 'ACTIVE', $3, $4, $5)
         ON CONFLICT (plan_id, module_id) DO UPDATE SET enabled = true`,
        [planId, workModuleId, orgId, enterpriseId, userId],
      );
      for (const actionId of actionIds) {
        await c.query(
          `INSERT INTO plan_module_action (id, plan_id, module_id, action_id, enabled, status, organization_id, enterprise_id, modified_by)
           VALUES (gen_random_uuid(), $1, $2, $3, true, 'ACTIVE', $4, $5, $6)
           ON CONFLICT (plan_id, module_id, action_id) DO UPDATE SET enabled = true`,
          [planId, workModuleId, actionId, orgId, enterpriseId, userId],
        );
        planRows++;
      }
    }

    await c.query('COMMIT');
    console.log(
      `Done for ${EMAIL}: role_apps=${roleAppCount}, module_access=${grantRows}, plan_module_action=${planRows}`,
    );
  } catch (err) {
    await c.query('ROLLBACK');
    throw err;
  } finally {
    await c.end();
  }
}

main().catch((err) => {
  console.error('Seed WORK app failed:', err);
  process.exit(1);
});
