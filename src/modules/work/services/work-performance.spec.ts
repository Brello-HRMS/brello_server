import { BadRequestException } from '@nestjs/common';
import { previewText, WorkService } from './work.service';
import { WorkExtrasService } from './work-extras.service';
import type { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'u-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

/** Query-builder stand-in: every chain method returns itself */
const queryBuilder = (result: {
  raw?: unknown[];
  one?: unknown;
  many?: unknown[];
}) => {
  const qb: Record<string, unknown> = {};
  for (const m of [
    'select',
    'addSelect',
    'leftJoin',
    'setParameter',
    'where',
    'andWhere',
    'groupBy',
    'addGroupBy',
  ]) {
    qb[m] = jest.fn(() => qb);
  }
  qb.getRawMany = jest.fn().mockResolvedValue(result.raw ?? []);
  qb.getRawOne = jest.fn().mockResolvedValue(result.one);
  qb.getMany = jest.fn().mockResolvedValue(result.many ?? []);
  return qb;
};

const repo = (over: Record<string, unknown> = {}) => ({
  find: jest.fn().mockResolvedValue([]),
  findOne: jest.fn(),
  create: jest.fn((x) => x),
  save: jest.fn(async (x) => x),
  update: jest.fn().mockResolvedValue({ affected: 0 }),
  ...over,
});

const makeWorkService = (taskRepo: ReturnType<typeof repo>) => {
  const projectRepo = repo({
    findOne: jest.fn().mockResolvedValue({ id: 'p-1', key_prefix: 'BRL' }),
  });
  const statusRepo = repo({
    find: jest.fn().mockResolvedValue([{ id: 'st-1', name: 'Todo' }]),
  });
  return new WorkService(
    projectRepo as never,
    repo() as never,
    statusRepo as never,
    repo() as never,
    taskRepo as never,
    repo() as never,
    repo() as never,
  );
};

describe('WORK performance paths', () => {
  it('counts tasks per project in the database', async () => {
    const taskRepo = repo({
      createQueryBuilder: jest.fn(() =>
        queryBuilder({
          raw: [{ project_id: 'p-1', count: '42', done: '40', overdue: '1' }],
        }),
      ),
    });
    const service = makeWorkService(taskRepo);
    (
      service as unknown as { projectRepo: ReturnType<typeof repo> }
    ).projectRepo.find = jest.fn().mockResolvedValue([
      { id: 'p-1', name: 'A' },
      { id: 'p-2', name: 'B' },
    ]);

    const projects = await service.listProjects(user);
    expect(projects.map((p) => p.task_count)).toEqual([42, 0]);
    expect(projects.map((p) => [p.done_count, p.overdue_count])).toEqual([
      [40, 1],
      [0, 0],
    ]);
    expect(taskRepo.find).not.toHaveBeenCalled();
  });

  it('sends a short preview instead of descriptions, and comment counts', async () => {
    const taskRepo = repo({
      find: jest.fn().mockResolvedValue([
        { id: 't-1', description: 'long markdown', is_triage: false },
        { id: 't-2', description: 'From: a@b.c\nbody', is_triage: true },
      ]),
    });
    const service = makeWorkService(taskRepo);
    (
      service as unknown as { commentRepo: Record<string, unknown> }
    ).commentRepo = repo({
      createQueryBuilder: jest.fn(() =>
        queryBuilder({ raw: [{ task_id: 't-1', count: '3' }] }),
      ),
    });
    const board = await service.getProjectBoard(user, 'p-1');
    expect(board.tasks[0]).not.toHaveProperty('description');
    expect(board.tasks[0]).toMatchObject({
      description_preview: 'long markdown',
      comment_count: 3,
    });
    expect(board.tasks[1]).toHaveProperty('description', 'From: a@b.c\nbody');
    expect(board.tasks[1]).toHaveProperty('comment_count', 0);
  });

  it('turns Markdown descriptions into short plain-text previews', () => {
    expect(
      previewText(
        '## Goal\n\n**Ship** the [new page](http://x) for @[Ana](user:1)',
      ),
    ).toBe('Goal Ship the new page for @Ana');
    expect(previewText(null)).toBe('');
    const long = previewText('word '.repeat(60));
    expect(long.length).toBeLessThanOrEqual(140);
    expect(long.endsWith('…')).toBe(true);
  });

  it('bulk update applies each task and reports the ones that fail', async () => {
    const taskRepo = repo({
      find: jest.fn().mockResolvedValue([{ id: 't-1' }, { id: 't-2' }]),
    });
    const service = makeWorkService(taskRepo);
    const update = jest
      .spyOn(service, 'updateTask')
      .mockResolvedValueOnce({ id: 't-1' } as never)
      .mockRejectedValueOnce(
        new BadRequestException('Transition not allowed.'),
      );

    const res = await service.bulkUpdateTasks(user, 'p-1', {
      task_ids: ['t-1', 't-2', 't-other'],
      patch: { priority: 'HIGH' },
    });

    expect(update).toHaveBeenCalledTimes(2);
    expect(res.updated.map((t) => t.id)).toEqual(['t-1']);
    expect(res.failed).toEqual([
      { id: 't-2', message: 'Transition not allowed.' },
      { id: 't-other', message: 'Task not found in this project.' },
    ]);
  });

  it('bulk delete is one statement scoped to the project', async () => {
    const taskRepo = repo({
      update: jest.fn().mockResolvedValue({ affected: 2 }),
    });
    const res = await makeWorkService(taskRepo).bulkDeleteTasks(user, 'p-1', {
      task_ids: ['t-1', 't-2'],
    });
    expect(res).toEqual({ deleted: 2 });
    expect(taskRepo.update).toHaveBeenCalledTimes(1);
    expect(taskRepo.update.mock.calls[0][0]).toMatchObject({
      project_id: 'p-1',
      organization_id: 'org-1',
    });
  });

  it('builds insights from aggregate rows', async () => {
    const statusRows = [
      { status_id: 'st-todo', count: '3', flagged: '1', triage: '0' },
      { status_id: 'st-done', count: '5', flagged: '0', triage: '2' },
    ];
    const epicRows = [
      { epic_id: 'e-1', status_id: 'st-todo', count: '1' },
      { epic_id: 'e-1', status_id: 'st-done', count: '3' },
    ];
    // Called in order: status counts, epics, epic roll-ups
    const results = [
      { raw: statusRows },
      { many: [{ id: 'e-1', task_key: 'BRL-1', title: 'Launch' }] },
      { raw: epicRows },
    ];
    const taskRepo = repo({
      createQueryBuilder: jest.fn(() => queryBuilder(results.shift()!)),
    });
    const timeRepo = repo({
      createQueryBuilder: jest.fn(() =>
        queryBuilder({ one: { total: '90', billable: '30' } }),
      ),
    });
    const statusRepo = repo({
      find: jest.fn().mockResolvedValue([
        { id: 'st-todo', name: 'Todo', category: 'TODO' },
        { id: 'st-done', name: 'Done', category: 'DONE' },
      ]),
    });
    const args = Array.from({ length: 11 }, () => repo());
    args[3] = statusRepo; // statusRepo position in WorkExtrasService
    const extras = new WorkExtrasService(
      ...(args as unknown as ConstructorParameters<typeof WorkExtrasService>),
    );
    Object.assign(extras, { taskRepo, timeRepo, statusRepo });

    const res = await extras.getProjectInsights(user, 'p-1');
    expect(res).toMatchObject({
      totalTasks: 8,
      completedTasks: 5,
      completionPct: 63,
      flaggedCount: 1,
      triageCount: 2,
      totalLoggedMinutes: 90,
      billableMinutes: 30,
      epicRollups: [{ epic_id: 'e-1', total: 4, done: 3, pct: 75 }],
    });
    expect(res.byStatus.map((s) => s.count)).toEqual([3, 5]);
  });
});
