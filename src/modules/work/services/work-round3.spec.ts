import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { WorkExtrasService } from './work-extras.service';
import { WorkRecurrenceService } from './work-recurrence.service';
import { WorkService } from './work.service';
import type { WorkTask } from '../entities/work-task.entity';
import type { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'u-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

const makeExtras = (filterRepo: Record<string, jest.Mock>) => {
  const args = Array.from({ length: 16 }, () => ({}));
  const extras = new WorkExtrasService(
    ...(args as unknown as ConstructorParameters<typeof WorkExtrasService>),
  );
  Object.assign(extras, { filterRepo });
  return extras;
};

describe('shared saved filters', () => {
  it('lists own filters plus shared ones', async () => {
    const find = jest.fn().mockResolvedValue([]);
    await makeExtras({ find }).listFilters(user, 'p-1');
    const where = find.mock.calls[0][0].where;
    expect(where).toEqual([
      expect.objectContaining({ project_id: 'p-1', owner_id: 'u-1' }),
      expect.objectContaining({ project_id: 'p-1', is_shared: true }),
    ]);
  });

  it('only lets the owner share or rename', async () => {
    const filter = { id: 'f-1', owner_id: 'someone-else', is_shared: false };
    const extras = makeExtras({
      findOne: jest.fn().mockResolvedValue(filter),
      save: jest.fn(async (x) => x),
    });
    await expect(
      extras.updateFilter(user, 'f-1', { is_shared: true }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    filter.owner_id = 'u-1';
    const saved = await extras.updateFilter(user, 'f-1', { is_shared: true });
    expect(saved.is_shared).toBe(true);
  });
});

describe('task repeat rule', () => {
  const service = Object.create(WorkService.prototype) as {
    applyRecurrence: (task: Partial<WorkTask>, input: unknown) => void;
  };

  it('stores the rule and the next occurrence after the due date', () => {
    const task: Partial<WorkTask> = {
      parent_task_id: null,
      due_date: '2099-01-05',
      start_date: null,
    };
    service.applyRecurrence(task, { frequency: 'DAILY', interval: 1 });
    expect(task.recurrence).toMatchObject({
      frequency: 'DAILY',
      anchor_date: '2099-01-05',
    });
    expect(task.recurrence_next_date).toBe('2099-01-06');
  });

  it('never schedules a copy in the past', () => {
    const task: Partial<WorkTask> = {
      parent_task_id: null,
      due_date: '2000-01-01',
      start_date: null,
    };
    service.applyRecurrence(task, { frequency: 'DAILY', interval: 1 });
    const today = new Date().toISOString().slice(0, 10);
    expect(task.recurrence_next_date! >= today).toBe(true);
  });

  it('clears the rule and refuses sub-items', () => {
    const task: Partial<WorkTask> = {
      parent_task_id: null,
      recurrence: {} as never,
      recurrence_next_date: '2099-01-01',
    };
    service.applyRecurrence(task, null);
    expect(task.recurrence).toBeNull();
    expect(task.recurrence_next_date).toBeNull();
    expect(() =>
      service.applyRecurrence(
        { parent_task_id: 'p' },
        { frequency: 'DAILY', interval: 1 },
      ),
    ).toThrow(BadRequestException);
  });
});

describe('WorkRecurrenceService', () => {
  const template = {
    id: 't-1',
    project_id: 'p-1',
    organization_id: 'org-1',
    enterprise_id: 'ent-1',
    reporter_id: 'u-1',
    title: 'Weekly report',
    description: 'notes',
    task_type: 'TASK',
    priority: 'HIGH',
    assignee_id: 'u-2',
    epic_id: null,
    story_points: 2,
    labels: ['ops'],
    custom_values: {},
    start_date: '2026-12-01',
    due_date: '2026-12-03',
    recurrence: {
      frequency: 'WEEKLY',
      interval: 1,
      weekdays: [4],
      anchor_date: '2026-12-03',
    },
    recurrence_next_date: '2026-12-10',
  } as unknown as WorkTask;

  const build = (affected: number) => {
    const execute = jest.fn().mockResolvedValue({ affected });
    const qb: Record<string, jest.Mock> = {};
    for (const m of ['update', 'set', 'where']) qb[m] = jest.fn(() => qb);
    qb.execute = execute;
    const taskRepo = {
      createQueryBuilder: jest.fn(() => qb),
      update: jest.fn(),
      find: jest.fn().mockResolvedValue([{ title: 'Draft', priority: 'LOW' }]),
    };
    const createTask = jest.fn(async (_u, _p, dto) => ({ id: 'copy', ...dto }));
    const svc = new WorkRecurrenceService(
      taskRepo as never,
      { createTask } as never,
    );
    return { svc, qb, createTask, taskRepo };
  };

  it('creates a copy with sub-items and advances the series', async () => {
    const { svc, qb, createTask, taskRepo } = build(1);
    const copy = await svc.createCopy(template, '2026-12-10');

    expect(qb.set).toHaveBeenCalledWith({ recurrence_next_date: '2026-12-17' });
    expect(createTask).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ userId: 'u-1', organizationId: 'org-1' }),
      'p-1',
      expect.objectContaining({
        title: 'Weekly report',
        assignee_id: 'u-2',
        labels: ['ops'],
        due_date: '2026-12-10',
        start_date: '2026-12-08',
      }),
    );
    expect(createTask).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      'p-1',
      expect.objectContaining({ title: 'Draft', parent_task_id: 'copy' }),
    );
    expect(taskRepo.update).toHaveBeenCalledWith('copy', {
      recurrence_source_id: 't-1',
    });
    expect(copy?.id).toBe('copy');
  });

  it('skips missed days instead of back-filling them', async () => {
    const { svc, qb } = build(1);
    await svc.createCopy(template, '2026-12-30');
    expect(qb.set).toHaveBeenCalledWith({ recurrence_next_date: '2026-12-31' });
  });

  it('does nothing when another run already claimed the copy', async () => {
    const { svc, createTask } = build(0);
    expect(await svc.createCopy(template, '2026-12-10')).toBeNull();
    expect(createTask).not.toHaveBeenCalled();
  });
});
