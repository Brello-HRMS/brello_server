import { WorkNotificationService } from './work-notification.service';
import { WorkService } from './work.service';
import {
  extractMentionedUserIds,
  mentionsToPlainText,
} from '../utils/work-mentions';
import type { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import type { WorkTask } from '../entities/work-task.entity';

const ALICE = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const CARA = '33333333-3333-4333-8333-333333333333';

const flush = () => new Promise((resolve) => setImmediate(resolve));

const task = (over: Partial<WorkTask> = {}) =>
  ({
    id: 't-1',
    project_id: 'p-1',
    task_key: 'BRL-7',
    title: 'Fix login',
    status_id: 'st-todo',
    assignee_id: BOB,
    reporter_id: CARA,
    organization_id: 'org-1',
    ...over,
  }) as WorkTask;

const makeNotifier = () => {
  const notificationService = {
    getFrontendUrl: jest.fn(() => 'https://app.example'),
    broadcastAllChannels: jest.fn().mockResolvedValue(undefined),
    send: jest.fn().mockResolvedValue(undefined),
  };
  const userRepo = {
    findOne: jest
      .fn()
      .mockResolvedValue({ id: ALICE, first_name: 'Alice', last_name: 'Ng' }),
    find: jest.fn(async ({ where }: { where: { id: { value: string[] } } }) =>
      // Only Bob and Cara belong to the organisation
      where.id.value
        .filter((id) => id === BOB || id === CARA)
        .map((id) => ({ id })),
    ),
  };
  const statusRepo = {
    find: jest.fn().mockResolvedValue([
      { id: 'st-todo', name: 'Todo' },
      { id: 'st-done', name: 'Done' },
    ]),
  };
  const service = new WorkNotificationService(
    userRepo as never,
    statusRepo as never,
    notificationService as never,
  );
  return { service, notificationService, userRepo };
};

const actor = { organizationId: 'org-1', actorId: ALICE };

describe('work mentions', () => {
  it('extracts unique ids from mention tokens', () => {
    const body = `Hey @[Bob Li](user:${BOB}) and @[Cara](user:${CARA}), cc @[Bob Li](user:${BOB}). Not @bob.`;
    expect(extractMentionedUserIds(body)).toEqual([BOB, CARA]);
    expect(extractMentionedUserIds('')).toEqual([]);
    expect(mentionsToPlainText(body)).toBe(
      'Hey @Bob Li and @Cara, cc @Bob Li. Not @bob.',
    );
  });
});

describe('WorkNotificationService', () => {
  it('tells the new assignee, with a link to the task', async () => {
    const { service, notificationService } = makeNotifier();
    await service.taskAssigned(actor, task());

    expect(notificationService.broadcastAllChannels).toHaveBeenCalledTimes(1);
    const sent = notificationService.broadcastAllChannels.mock.calls[0][0];
    expect(sent).toMatchObject({
      user_id: BOB,
      title: 'BRL-7 was assigned to you',
      message: 'Alice Ng assigned you "Fix login".',
      event_type: 'work.task_assigned',
    });
    expect(sent.metadata.ctaUrl).toBe(
      'https://app.example/work/p-1/board?task=t-1',
    );
  });

  it('does not notify people about their own changes', async () => {
    const { service, notificationService } = makeNotifier();
    await service.taskAssigned(actor, task({ assignee_id: ALICE }));
    await service.taskAssigned(actor, task({ assignee_id: null }));
    await service.statusChanged(
      actor,
      task({ assignee_id: ALICE, reporter_id: ALICE, status_id: 'st-done' }),
      'st-todo',
    );
    expect(notificationService.broadcastAllChannels).not.toHaveBeenCalled();
    expect(notificationService.send).not.toHaveBeenCalled();
  });

  it('notifies mentioned org members only, minus the author', async () => {
    const { service, notificationService } = makeNotifier();
    const outsider = '44444444-4444-4444-8444-444444444444';
    await service.mentioned(actor, task(), `@[Bob](user:${BOB}) please look`, [
      BOB,
      ALICE,
      outsider,
    ]);
    const recipients = notificationService.broadcastAllChannels.mock.calls.map(
      (c) => c[0].user_id,
    );
    expect(recipients).toEqual([BOB]);
    expect(
      notificationService.broadcastAllChannels.mock.calls[0][0],
    ).toMatchObject({
      title: 'Alice Ng mentioned you on BRL-7',
      message: '@Bob please look',
      event_type: 'work.mentioned',
    });
  });

  it('emails status changes to the assignee and reporter', async () => {
    const { service, notificationService } = makeNotifier();
    await service.statusChanged(
      { ...actor, ruleName: 'Close reviewed' },
      task({ status_id: 'st-done' }),
      'st-todo',
    );
    const calls = notificationService.broadcastAllChannels.mock.calls.map(
      (c) => c[0],
    );
    expect(calls.map((c) => c.user_id).sort()).toEqual([BOB, CARA].sort());
    expect(calls[0]).toMatchObject({
      title: 'BRL-7 moved to Done',
      message:
        'Automation "Close reviewed" moved "Fix login" from Todo to Done.',
      event_type: 'work.status_changed',
    });
  });

  it('uses the status the task had when called, not a later one', async () => {
    const { service, notificationService } = makeNotifier();
    const live = task({ status_id: 'st-done' });
    const pending = service.statusChanged(actor, live, 'st-todo');
    live.status_id = 'st-todo'; // e.g. an automation runs right after
    await pending;
    expect(
      notificationService.broadcastAllChannels.mock.calls[0][0].title,
    ).toBe('BRL-7 moved to Done');
  });

  it('never throws when sending fails', async () => {
    const { service, userRepo } = makeNotifier();
    userRepo.findOne.mockRejectedValue(new Error('db down'));
    await expect(service.taskAssigned(actor, task())).resolves.toBeUndefined();
  });
});

describe('WorkService notification hooks', () => {
  const user: LoggedInUser = {
    userId: ALICE,
    enterpriseId: 'ent-1',
    organizationId: 'org-1',
    appId: 'app-1',
    isPlatformAdmin: false,
  };

  const makeWorkService = (stored: Partial<WorkTask> = {}) => {
    const current = task({ assignee_id: null, ...stored });
    const taskRepo = {
      findOne: jest.fn().mockResolvedValue({ ...current }),
      save: jest.fn(async (x) => x),
    };
    const statusRepo = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue({
        id: 'st-todo',
        allowed_next_status_ids: null,
        require_resolution: false,
      }),
    };
    const repo = () => ({
      create: jest.fn((x) => x),
      save: jest.fn(async (x) => x),
      findOne: jest.fn(),
      find: jest.fn().mockResolvedValue([]),
    });
    const commentRepo = repo();
    const notifier = {
      taskAssigned: jest.fn().mockResolvedValue(undefined),
      statusChanged: jest.fn().mockResolvedValue(undefined),
      mentioned: jest.fn().mockResolvedValue(undefined),
      taskUpdated: jest.fn().mockResolvedValue(undefined),
      commentAdded: jest.fn().mockResolvedValue(undefined),
      tasksDeleted: jest.fn().mockResolvedValue(undefined),
    };
    const service = new WorkService(
      repo() as never,
      repo() as never,
      statusRepo as never,
      repo() as never,
      taskRepo as never,
      repo() as never,
      commentRepo as never,
      undefined,
      notifier as never,
    );
    return { service, notifier, commentRepo };
  };

  it('notifies on a real assignee or status change only', async () => {
    const { service, notifier } = makeWorkService();
    await service.updateTask(user, 't-1', { assignee_id: BOB });
    await service.updateTask(user, 't-1', { status_id: 'st-done' });
    await service.updateTask(user, 't-1', { title: 'Renamed' });
    await flush();

    expect(notifier.taskAssigned).toHaveBeenCalledTimes(1);
    expect(notifier.taskAssigned.mock.calls[0][2]).toBeNull();
    expect(notifier.statusChanged).toHaveBeenCalledTimes(1);
    expect(notifier.statusChanged.mock.calls[0][2]).toBe('st-todo');
    expect(notifier.taskUpdated).toHaveBeenCalledTimes(1);
    expect(notifier.taskUpdated.mock.calls[0][2]).toEqual({
      title: { from: 'Fix login', to: 'Renamed' },
    });
  });

  it('on comment edit, notifies only people newly mentioned', async () => {
    const { service, notifier, commentRepo } = makeWorkService();
    commentRepo.findOne.mockResolvedValue({
      id: 'c-1',
      task_id: 't-1',
      author_id: ALICE,
      body: `@[Bob](user:${BOB}) hi`,
    });
    await service.updateComment(user, 'c-1', {
      body: `@[Bob](user:${BOB}) hi @[Cara](user:${CARA})`,
    });
    await flush();

    expect(notifier.mentioned).toHaveBeenCalledTimes(1);
    expect(notifier.mentioned.mock.calls[0][3]).toEqual([CARA]);
  });
});
