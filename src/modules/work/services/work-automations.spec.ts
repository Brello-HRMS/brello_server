import {
  WorkExtrasService,
  type AutomationContext,
} from './work-extras.service';
import { WorkService } from './work.service';
import type { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

/**
 * Automation runner tests: an in-memory store stands in for the repositories,
 * and `where` filters are matched field by field (enough for these queries).
 */
type Row = Record<string, unknown> & { id: string };

const matches = (row: Row, where: Record<string, unknown> = {}) =>
  Object.entries(where).every(([k, v]) => row[k] === v);

const makeRepo = (rows: Row[]) => ({
  rows,
  find: jest.fn(async ({ where }: { where?: Record<string, unknown> } = {}) =>
    rows.filter((r) => matches(r, where)).map((r) => ({ ...r })),
  ),
  findOne: jest.fn(
    async ({ where }: { where?: Record<string, unknown> } = {}) => {
      const hit = rows.find((r) => matches(r, where));
      return hit ? { ...hit } : null;
    },
  ),
  create: jest.fn((x: Record<string, unknown>) => ({ ...x })),
  save: jest.fn(async (x: Row | Row[]) => {
    for (const item of Array.isArray(x) ? x : [x]) {
      const i = rows.findIndex((r) => r.id === item.id);
      if (i >= 0) rows[i] = { ...rows[i], ...item };
    }
    return x;
  }),
});

const ctx: AutomationContext = {
  organizationId: 'org-1',
  enterpriseId: 'ent-1',
  actorId: 'u-1',
};

const STATUSES: Row[] = [
  {
    id: 'st-todo',
    category: 'TODO',
    project_id: 'p-1',
    organization_id: 'org-1',
    status: 'ACTIVE',
  },
  {
    id: 'st-doing',
    category: 'IN_PROGRESS',
    project_id: 'p-1',
    organization_id: 'org-1',
    status: 'ACTIVE',
  },
  {
    id: 'st-review',
    category: 'IN_PROGRESS',
    project_id: 'p-1',
    organization_id: 'org-1',
    status: 'ACTIVE',
  },
  {
    id: 'st-done',
    category: 'DONE',
    project_id: 'p-1',
    organization_id: 'org-1',
    status: 'ACTIVE',
  },
];

const rule = (
  id: string,
  trigger: string,
  actions: Record<string, unknown>,
  extra: Partial<Row> = {},
): Row => ({
  id,
  name: `Rule ${id}`,
  trigger_type: trigger,
  actions,
  is_enabled: true,
  project_id: 'p-1',
  organization_id: 'org-1',
  status: 'ACTIVE',
  ...extra,
});

const task = (id: string, extra: Partial<Row> = {}): Row => ({
  id,
  project_id: 'p-1',
  organization_id: 'org-1',
  status: 'ACTIVE',
  status_id: 'st-todo',
  is_flagged: false,
  parent_task_id: null,
  ...extra,
});

const build = (rules: Row[], tasks: Row[]) => {
  const ruleRepo = makeRepo(rules);
  const taskRepo = makeRepo(tasks);
  const statusRepo = makeRepo(STATUSES.map((s) => ({ ...s })));
  const activityRepo = makeRepo([]);
  const svc = new WorkExtrasService(
    {} as never,
    {} as never,
    ruleRepo as never,
    {} as never,
    {} as never,
    taskRepo as never,
    statusRepo as never,
    {} as never,
    {} as never,
    {} as never,
    activityRepo as never,
  );
  return { svc, ruleRepo, taskRepo, activityRepo };
};

describe('Work automations', () => {
  it('runs ON_TASK_CREATED rules and records each change with the rule name', async () => {
    const t = task('t-1');
    const { svc, activityRepo } = build(
      [
        rule('r-1', 'ON_TASK_CREATED', {
          set_status_id: 'st-doing',
          flag_task: true,
        }),
      ],
      [t],
    );

    await svc.runTaskCreatedAutomations(ctx, t as never);

    expect(t.status_id).toBe('st-doing');
    expect(t.is_flagged).toBe(true);
    expect(activityRepo.save).toHaveBeenCalledWith([
      expect.objectContaining({
        action: 'AUTOMATION_STATUS_CHANGED',
        old_value: 'st-todo',
        new_value: 'st-doing',
        description: 'Rule r-1',
        actor_id: 'u-1',
      }),
      expect.objectContaining({
        action: 'AUTOMATION_FLAGGED',
        description: 'Rule r-1',
      }),
    ]);
  });

  it('ignores disabled rules and rules for other triggers', async () => {
    const t = task('t-1');
    const { svc, taskRepo } = build(
      [
        rule(
          'r-off',
          'ON_TASK_CREATED',
          { flag_task: true },
          { is_enabled: false },
        ),
        rule('r-other', 'ON_STATUS_CHANGE', { flag_task: true }),
      ],
      [t],
    );
    await svc.runTaskCreatedAutomations(ctx, t as never);
    expect(t.is_flagged).toBe(false);
    expect(taskRepo.save).not.toHaveBeenCalled();
  });

  it('skips a rule whose target status was deleted', async () => {
    const t = task('t-1', { status_id: 'st-doing' });
    const { svc, taskRepo } = build(
      [rule('r-1', 'ON_STATUS_CHANGE', { set_status_id: 'st-gone' })],
      [t],
    );
    await svc.runStatusChangedAutomations(ctx, t as never, 'st-todo');
    expect(t.status_id).toBe('st-doing');
    expect(taskRepo.save).not.toHaveBeenCalled();
  });

  it("runs the parent's ON_ALL_SUBITEMS_DONE rules when the last sub-item is finished", async () => {
    const parent = task('parent');
    const a = task('a', { parent_task_id: 'parent', status_id: 'st-done' });
    const b = task('b', { parent_task_id: 'parent', status_id: 'st-done' }); // just moved to Done
    const { svc, taskRepo } = build(
      [rule('r-1', 'ON_ALL_SUBITEMS_DONE', { set_status_id: 'st-review' })],
      [parent, a, { ...b, status_id: 'st-doing' }], // DB still has b's old status
    );

    await svc.runStatusChangedAutomations(ctx, b as never, 'st-doing');

    expect(taskRepo.rows.find((r) => r.id === 'parent')?.status_id).toBe(
      'st-review',
    );
  });

  it('does not run ON_ALL_SUBITEMS_DONE while another sub-item is still open', async () => {
    const parent = task('parent');
    const a = task('a', { parent_task_id: 'parent', status_id: 'st-doing' });
    const b = task('b', { parent_task_id: 'parent', status_id: 'st-done' });
    const { svc, taskRepo } = build(
      [rule('r-1', 'ON_ALL_SUBITEMS_DONE', { flag_task: true })],
      [parent, a, b],
    );
    await svc.runStatusChangedAutomations(ctx, b as never, 'st-doing');
    expect(taskRepo.rows.find((r) => r.id === 'parent')?.is_flagged).toBe(
      false,
    );
  });

  it('does not re-run ON_ALL_SUBITEMS_DONE when a sub-item moves between Done statuses', async () => {
    const parent = task('parent');
    const b = task('b', { parent_task_id: 'parent', status_id: 'st-done' });
    const { svc, taskRepo } = build(
      [rule('r-1', 'ON_ALL_SUBITEMS_DONE', { flag_task: true })],
      [parent, b],
    );
    await svc.runStatusChangedAutomations(ctx, b as never, 'st-done');
    expect(taskRepo.rows.find((r) => r.id === 'parent')?.is_flagged).toBe(
      false,
    );
  });

  it('lets a status set by ON_STATUS_CHANGE finish the parent, without re-firing ON_STATUS_CHANGE', async () => {
    const parent = task('parent');
    const b = task('b', { parent_task_id: 'parent', status_id: 'st-review' });
    const { svc, taskRepo, ruleRepo } = build(
      [
        rule('r-close', 'ON_STATUS_CHANGE', { set_status_id: 'st-done' }),
        rule('r-parent', 'ON_ALL_SUBITEMS_DONE', { flag_task: true }),
      ],
      [parent, { ...b }],
    );
    await svc.runStatusChangedAutomations(ctx, b as never, 'st-doing');

    expect(b.status_id).toBe('st-done');
    expect(taskRepo.rows.find((r) => r.id === 'parent')?.is_flagged).toBe(true);
    const statusChangeLookups = ruleRepo.find.mock.calls.filter(
      ([q]) =>
        (q as { where: { trigger_type: string } }).where.trigger_type ===
        'ON_STATUS_CHANGE',
    );
    expect(statusChangeLookups).toHaveLength(1);
  });

  it('swallows rule errors so the triggering change still succeeds', async () => {
    const t = task('t-1');
    const { svc, ruleRepo } = build([], [t]);
    ruleRepo.find.mockRejectedValueOnce(new Error('db down'));
    await expect(
      svc.runTaskCreatedAutomations(ctx, t as never),
    ).resolves.toBeUndefined();
  });
});

describe('WorkService automation hooks', () => {
  const user: LoggedInUser = {
    userId: 'u-1',
    enterpriseId: 'ent-1',
    organizationId: 'org-1',
    appId: 'app-1',
    isPlatformAdmin: false,
  };

  const makeService = (currentStatusId: string) => {
    const taskRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 't-1',
        project_id: 'p-1',
        status_id: currentStatusId,
        custom_values: {},
      }),
      save: jest.fn(async (x) => x),
    };
    const statusRepo = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest
        .fn()
        .mockResolvedValue({ id: 'st', allowed_next_status_ids: null }),
    };
    const activityRepo = { create: jest.fn((x) => x), save: jest.fn() };
    const extras = {
      runStatusChangedAutomations: jest.fn(),
      runTaskCreatedAutomations: jest.fn(),
    };
    const service = new WorkService(
      {} as never,
      {} as never,
      statusRepo as never,
      {} as never,
      taskRepo as never,
      activityRepo as never,
      {} as never,
      extras as never,
    );
    return { service, extras };
  };

  it('runs status-change rules only when the status actually changes', async () => {
    const same = makeService('st-todo');
    await same.service.updateTask(user, 't-1', {
      status_id: 'st-todo',
      title: 'x',
    });
    expect(same.extras.runStatusChangedAutomations).not.toHaveBeenCalled();

    const moved = makeService('st-todo');
    await moved.service.updateTask(user, 't-1', { status_id: 'st-done' });
    expect(moved.extras.runStatusChangedAutomations).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: 'u-1', organizationId: 'org-1' }),
      expect.objectContaining({ id: 't-1', status_id: 'st-done' }),
      'st-todo',
    );
  });
});
