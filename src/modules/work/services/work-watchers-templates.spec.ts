import { BadRequestException, NotFoundException } from '@nestjs/common';
import { WorkNotificationService } from './work-notification.service';
import { WorkService } from './work.service';
import { WorkTemplatesService } from './work-templates.service';
import type { WorkTask } from '../entities/work-task.entity';
import type { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const ALICE = '11111111-1111-4111-8111-111111111111'; // the actor
const BOB = '22222222-2222-4222-8222-222222222222'; // assignee
const CARA = '33333333-3333-4333-8333-333333333333'; // reporter
const DEV = '44444444-4444-4444-8444-444444444444'; // watcher
const GONE = '55555555-5555-4555-8555-555555555555'; // watcher who left

const user: LoggedInUser = {
  userId: ALICE,
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

const task = (over: Partial<WorkTask> = {}) =>
  ({
    id: 't-1',
    project_id: 'p-1',
    task_key: 'BRL-7',
    title: 'Fix login',
    status_id: 'st-todo',
    priority: 'MEDIUM',
    due_date: null,
    assignee_id: BOB,
    reporter_id: CARA,
    watcher_ids: [],
    organization_id: 'org-1',
    ...over,
  }) as WorkTask;

// ─── Watchers on WorkService ─────────────────────────────────────────────────

const makeWorkService = (current: WorkTask | null) => {
  const service = Object.create(WorkService.prototype) as WorkService;
  const taskRepo = {
    findOne: jest.fn().mockResolvedValue(current),
    update: jest.fn().mockResolvedValue(undefined),
  };
  const userRepo = {
    findOne: jest.fn(async ({ where }: { where: { id: string } }) =>
      where.id === GONE ? null : { id: where.id },
    ),
  };
  Object.assign(service, { taskRepo, userRepo });
  return { service, taskRepo };
};

describe('task watchers', () => {
  it('adds and removes yourself without duplicates', async () => {
    const t = task({ watcher_ids: [DEV] });
    const { service, taskRepo } = makeWorkService(t);

    const watched = await service.watchTask(user, 't-1');
    expect(watched.watcher_ids).toEqual([DEV, ALICE]);
    expect(taskRepo.update).toHaveBeenCalledWith('t-1', {
      watcher_ids: [DEV, ALICE],
    });

    t.watcher_ids = [DEV, ALICE];
    taskRepo.update.mockClear();
    expect((await service.watchTask(user, 't-1')).watcher_ids).toEqual([
      DEV,
      ALICE,
    ]);
    expect(taskRepo.update).not.toHaveBeenCalled();

    expect((await service.unwatchTask(user, 't-1')).watcher_ids).toEqual([DEV]);
  });

  it('only adds active members of the organisation as watchers', async () => {
    const { service } = makeWorkService(task());
    await expect(service.addWatcher(user, 't-1', GONE)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect((await service.addWatcher(user, 't-1', DEV)).watcher_ids).toEqual([
      DEV,
    ]);
  });

  it('reports a missing task', async () => {
    const { service } = makeWorkService(null);
    await expect(service.watchTask(user, 'nope')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

// ─── Watchers in notifications ───────────────────────────────────────────────

const makeNotifier = () => {
  const notificationService = {
    getFrontendUrl: jest.fn(() => 'https://app.example'),
    broadcastAllChannels: jest.fn().mockResolvedValue(undefined),
  };
  const userRepo = {
    findOne: jest
      .fn()
      .mockResolvedValue({ id: ALICE, first_name: 'Alice', last_name: 'Ng' }),
    // Everyone except GONE is still an active member
    find: jest.fn(async ({ where }: { where: { id: { value: string[] } } }) =>
      where.id.value.filter((id) => id !== GONE).map((id) => ({ id })),
    ),
  };
  const statusRepo = {
    find: jest.fn().mockResolvedValue([
      { id: 'st-todo', name: 'Todo' },
      { id: 'st-done', name: 'Done' },
    ]),
    findOne: jest.fn().mockResolvedValue(null),
  };
  const service = new WorkNotificationService(
    userRepo as never,
    statusRepo as never,
    notificationService as never,
  );
  const recipients = () =>
    notificationService.broadcastAllChannels.mock.calls.map(
      (c: [{ user_id: string }]) => c[0].user_id,
    );
  return { service, notificationService, recipients };
};

const actor = { organizationId: 'org-1', actorId: ALICE };

describe('watcher notifications', () => {
  it('tells active watchers about status changes, but not the actor', async () => {
    const { service, recipients } = makeNotifier();
    await service.statusChanged(
      actor,
      task({ status_id: 'st-done', watcher_ids: [DEV, GONE, ALICE] }),
      'st-todo',
    );
    expect(recipients().sort()).toEqual([BOB, CARA, DEV].sort());
  });

  it('tells watchers about comments, leaving out people mentioned', async () => {
    const { service, recipients } = makeNotifier();
    await service.commentAdded(
      actor,
      task({ watcher_ids: [DEV] }),
      'Looks good',
      [CARA],
    );
    expect(recipients().sort()).toEqual([BOB, DEV].sort());
  });

  it('tells watchers when a task is reassigned, not when it is created', async () => {
    const { service, notificationService } = makeNotifier();
    await service.taskAssigned(actor, task({ watcher_ids: [DEV] }));
    expect(
      notificationService.broadcastAllChannels.mock.calls.map(
        (c: [{ user_id: string }]) => c[0].user_id,
      ),
    ).toEqual([BOB]);

    notificationService.broadcastAllChannels.mockClear();
    await service.taskAssigned(
      actor,
      task({ assignee_id: CARA, watcher_ids: [DEV] }),
      BOB,
    );
    const calls = notificationService.broadcastAllChannels.mock.calls.map(
      (c: [{ user_id: string; title: string }]) => c[0],
    );
    expect(calls.map((c) => c.user_id).sort()).toEqual([BOB, CARA, DEV].sort());
    expect(calls.find((c) => c.user_id === DEV)?.title).toBe(
      'BRL-7 was reassigned',
    );
  });
});

// ─── Templates ───────────────────────────────────────────────────────────────

describe('task templates', () => {
  const makeTemplates = () => {
    const templateRepo = {
      create: jest.fn((x) => x),
      save: jest.fn(async (x) => ({ id: 'tpl-1', ...x })),
      findOne: jest.fn(),
      find: jest.fn().mockResolvedValue([]),
    };
    const projectRepo = { findOne: jest.fn().mockResolvedValue({ id: 'p-1' }) };
    const taskRepo = { findOne: jest.fn(), find: jest.fn() };
    const service = new WorkTemplatesService(
      templateRepo as never,
      projectRepo as never,
      taskRepo as never,
    );
    return { service, templateRepo, taskRepo };
  };

  it('saves a task and its sub-items as a template', async () => {
    const { service, taskRepo } = makeTemplates();
    taskRepo.findOne.mockResolvedValue(
      task({
        title: 'Release',
        description: 'Ship it',
        priority: 'HIGH',
        task_type: 'STORY',
        story_points: 5,
        labels: ['ops'],
      }),
    );
    taskRepo.find.mockResolvedValue([{ title: 'Tag' }, { title: 'Deploy' }]);

    const saved = await service.saveTaskAsTemplate(user, 't-1', {
      name: ' Release checklist ',
    });
    expect(saved).toMatchObject({
      project_id: 'p-1',
      owner_id: ALICE,
      name: 'Release checklist',
      title: 'Release',
      description: 'Ship it',
      priority: 'HIGH',
      task_type: 'STORY',
      story_points: 5,
      labels: ['ops'],
      sub_items: ['Tag', 'Deploy'],
    });
  });

  it('drops blank labels and sub-items', async () => {
    const { service } = makeTemplates();
    const saved = await service.createTemplate(user, 'p-1', {
      name: 'Bug',
      title: 'Bug: ',
      labels: [' bug ', ''],
      sub_items: ['Reproduce', '  ', 'Fix'],
    });
    expect(saved.labels).toEqual(['bug']);
    expect(saved.sub_items).toEqual(['Reproduce', 'Fix']);
  });

  it('creates a task from a template: fills unset fields and adds sub-items', async () => {
    const service = Object.create(WorkService.prototype) as WorkService;
    const created: Array<Record<string, unknown>> = [];
    let seq = 0;
    const queryBuilder = {
      update: () => queryBuilder,
      set: () => queryBuilder,
      where: () => queryBuilder,
      returning: () => queryBuilder,
      execute: async () => ({ raw: [{ task_seq: ++seq }] }),
    };
    Object.assign(service, {
      assertProject: jest
        .fn()
        .mockResolvedValue({ id: 'p-1', key_prefix: 'BRL' }),
      ensureDefaultStatuses: jest
        .fn()
        .mockResolvedValue([{ id: 'st-todo', is_default: true }]),
      logActivity: jest.fn(),
      fieldRepo: { find: jest.fn().mockResolvedValue([]) },
      projectRepo: { createQueryBuilder: () => queryBuilder },
      templateRepo: {
        findOne: jest.fn().mockResolvedValue({
          id: 'tpl-1',
          description: 'Steps',
          task_type: 'STORY',
          priority: 'HIGH',
          story_points: 3,
          labels: ['release'],
          sub_items: ['Tag', 'Deploy'],
        }),
      },
      taskRepo: {
        create: jest.fn((x) => x),
        save: jest.fn(async (x) => {
          const row = { id: `t-${created.length + 1}`, ...x };
          created.push(row);
          return row;
        }),
      },
    });

    await service.createTask(user, 'p-1', {
      title: 'Release 2.4',
      priority: 'URGENT', // set by the user, wins over the template
      template_id: 'tpl-1',
    });

    expect(created[0]).toMatchObject({
      title: 'Release 2.4',
      priority: 'URGENT',
      description: 'Steps',
      task_type: 'STORY',
      story_points: 3,
      labels: ['release'],
    });
    expect(created.slice(1).map((t) => [t.title, t.parent_task_id])).toEqual([
      ['Tag', 't-1'],
      ['Deploy', 't-1'],
    ]);
  });
});
