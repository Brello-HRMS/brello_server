import { WorkBurndownService } from './work-burndown.service';
import type { WorkSprint } from '../entities/work-sprint.entity';

type Row = Record<string, unknown>;

const matches = (row: Row, where: Row = {}) =>
  Object.entries(where).every(([k, v]) =>
    // IsNull() and other operators: treat as "is null"
    v !== null && typeof v === 'object' ? row[k] == null : row[k] === v,
  );

const makeRepo = (rows: Row[]) => ({
  rows,
  find: jest.fn(async ({ where }: { where?: Row } = {}) =>
    rows.filter((r) => matches(r, where)).map((r) => ({ ...r })),
  ),
  findOne: jest.fn(async ({ where }: { where?: Row } = {}) => {
    const hit = rows.find((r) => matches(r, where));
    return hit ? { ...hit } : null;
  }),
  create: jest.fn((x: Row) => ({ ...x })),
  save: jest.fn(async (x: Row) => {
    const i = rows.findIndex(
      (r) => r.sprint_id === x.sprint_id && r.snapshot_date === x.snapshot_date,
    );
    if (i >= 0) rows[i] = { ...x };
    else rows.push({ ...x });
    return x;
  }),
});

const base = { organization_id: 'org-1', status: 'ACTIVE' };

const sprint = (over: Partial<WorkSprint> = {}) =>
  ({
    id: 'sp-1',
    project_id: 'p-1',
    name: 'Sprint 4',
    start_date: '2026-12-01',
    end_date: '2026-12-05',
    sprint_status: 'ACTIVE',
    updated_at: new Date('2026-12-01'),
    ...base,
    ...over,
  }) as WorkSprint;

const snapshot = (date: string, total: number, remaining: number) => ({
  sprint_id: 'sp-1',
  snapshot_date: date,
  total_points: total,
  remaining_points: remaining,
  total_tasks: 0,
  remaining_tasks: 0,
  ...base,
});

const makeService = (snapshots: Row[], tasks: Row[] = []) => {
  const snapshotRepo = makeRepo(snapshots);
  const statusRepo = makeRepo([
    { id: 'st-todo', category: 'TODO', project_id: 'p-1', ...base },
    { id: 'st-done', category: 'DONE', project_id: 'p-1', ...base },
  ]);
  const taskRepo = makeRepo(tasks);
  const sprintRepo = makeRepo([]);
  const service = new WorkBurndownService(
    snapshotRepo as never,
    sprintRepo as never,
    taskRepo as never,
    statusRepo as never,
  );
  return { service, snapshotRepo, sprintRepo };
};

const task = (id: string, status: string, points: number | null) => ({
  id,
  sprint_id: 'sp-1',
  status_id: status,
  story_points: points,
  parent_task_id: null,
  ...base,
});

describe('WorkBurndownService', () => {
  it('measures scope: unpointed tasks count as 1, sub-items are ignored', async () => {
    const { service } = makeService(
      [],
      [
        task('a', 'st-todo', 5),
        task('b', 'st-done', 3),
        task('c', 'st-todo', null),
        { ...task('d', 'st-todo', 8), parent_task_id: 'a' },
      ],
    );
    await expect(service.measureSprint(sprint())).resolves.toEqual({
      total_points: 9,
      remaining_points: 6,
      total_tasks: 3,
      remaining_tasks: 2,
    });
  });

  it('overwrites the same day instead of adding a second row', async () => {
    const { service, snapshotRepo } = makeService(
      [],
      [task('a', 'st-todo', 5)],
    );
    await service.recordSnapshot(sprint(), '2026-12-02');
    await service.recordSnapshot(sprint(), '2026-12-02');
    expect(snapshotRepo.rows).toHaveLength(1);
    expect(snapshotRepo.rows[0]).toMatchObject({ remaining_points: 5 });
  });

  it('builds the chart from snapshots, a live today, and no future values', async () => {
    const { service } = makeService(
      [snapshot('2026-12-01', 10, 10), snapshot('2026-12-02', 10, 7)],
      [task('a', 'st-todo', 4), task('b', 'st-done', 6)],
    );
    const res = await service.getBurndown('org-1', [sprint()], '2026-12-04');

    expect(res.tracked_since).toBe('2026-12-01');
    expect(res.points.map((p) => [p.date, p.ideal, p.actual])).toEqual([
      ['2026-12-01', 10, 10],
      ['2026-12-02', 7.5, 7],
      ['2026-12-03', 5, 7], // no snapshot: last value carried forward
      ['2026-12-04', 2.5, 4], // today, measured live
      ['2026-12-05', 0, null], // future
    ]);
  });

  it('leaves days before tracking began empty', async () => {
    const { service } = makeService([snapshot('2026-12-03', 8, 6)]);
    const res = await service.getBurndown(
      'org-1',
      [sprint({ sprint_status: 'COMPLETED' })],
      '2026-12-20',
    );
    expect(res.points.map((p) => p.actual)).toEqual([null, null, 6, 6, 6]);
    // Ideal starts from the first recorded scope when day one is missing
    expect(res.points[0].ideal).toBe(8);
  });

  it('keeps the line going past the end date of an overdue sprint', async () => {
    const { service } = makeService(
      [snapshot('2026-12-01', 4, 4)],
      [task('a', 'st-todo', 2)],
    );
    const res = await service.getBurndown('org-1', [sprint()], '2026-12-07');
    expect(res.points).toHaveLength(7);
    expect(res.points[4].ideal).toBe(0);
    expect(res.points[6]).toMatchObject({ ideal: 0, actual: 2 });
  });

  it('returns nothing when the project has no active or completed sprint', async () => {
    const { service } = makeService([]);
    const res = await service.getBurndown('org-1', [
      sprint({ sprint_status: 'PLANNED' }),
    ]);
    expect(res).toEqual({ sprint: null, tracked_since: null, points: [] });
  });

  it('nightly job records every active sprint and survives one failing', async () => {
    const { service, sprintRepo } = makeService([]);
    sprintRepo.find.mockResolvedValue([
      sprint(),
      sprint({ id: 'sp-2' }),
    ] as never);
    const spy = jest
      .spyOn(service, 'recordSnapshot')
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({} as never);
    await service.snapshotActiveSprints();
    expect(spy).toHaveBeenCalledTimes(2);
  });
});
