import { WorkNotificationService } from './work-notification.service';
import { changedFields } from './work.service';
import {
  buildDueDigests,
  reminderToday,
  WorkDueReminderService,
} from './work-due-reminder.service';
import type { WorkTask } from '../entities/work-task.entity';
import type { WorkSprint } from '../entities/work-sprint.entity';
import type { WorkProject } from '../entities/work-project.entity';

const ALICE = 'alice';
const BOB = 'bob';
const CARA = 'cara';
const DAN = 'dan';

const task = (over: Partial<WorkTask> = {}) =>
  ({
    id: 't-1',
    project_id: 'p-1',
    task_key: 'BRL-7',
    title: 'Fix login',
    status_id: 'st-todo',
    priority: 'MEDIUM',
    due_date: '2026-12-24',
    assignee_id: BOB,
    reporter_id: CARA,
    organization_id: 'org-1',
    ...over,
  }) as WorkTask;

const names: Record<string, string> = {
  [ALICE]: 'Alice Ng',
  [BOB]: 'Bob Li',
  [DAN]: 'Dan Roy',
};

const makeNotifier = () => {
  const notificationService = {
    getFrontendUrl: jest.fn(() => 'https://app.example'),
    broadcastAllChannels: jest.fn().mockResolvedValue(undefined),
  };
  const userRepo = {
    findOne: jest.fn(async ({ where }: { where: { id: string } }) =>
      names[where.id]
        ? { id: where.id, first_name: names[where.id], last_name: '' }
        : null,
    ),
    find: jest.fn(),
  };
  const statusRepo = {
    find: jest.fn().mockResolvedValue([
      { id: 'st-todo', name: 'Todo' },
      { id: 'st-done', name: 'Done' },
    ]),
    findOne: jest.fn().mockResolvedValue({ id: 'st-todo', name: 'Todo' }),
  };
  const projectRepo = {
    findOne: jest.fn().mockResolvedValue({ id: 'p-1', name: 'Website' }),
  };
  const service = new WorkNotificationService(
    userRepo as never,
    statusRepo as never,
    notificationService as never,
    projectRepo as never,
  );
  const sent = () =>
    notificationService.broadcastAllChannels.mock.calls.map((c) => c[0]);
  return { service, sent, projectRepo };
};

const actor = { organizationId: 'org-1', actorId: ALICE };

describe('WORK email notifications', () => {
  it('assignment emails carry project, status, priority and due date', async () => {
    const { service, sent } = makeNotifier();
    await service.taskAssigned(actor, task());
    expect(sent()[0].metadata.details).toEqual([
      { label: 'Project', value: 'Website' },
      { label: 'Status', value: 'Todo' },
      { label: 'Priority', value: 'Medium' },
      { label: 'Due date', value: '24 Dec 2026' },
    ]);
  });

  it('still sends when the detail lookups fail', async () => {
    const { service, sent, projectRepo } = makeNotifier();
    projectRepo.findOne.mockRejectedValue(new Error('db down'));
    await service.taskAssigned(actor, task());
    expect(sent()).toHaveLength(1);
  });

  it('tells the previous assignee when a task is reassigned', async () => {
    const { service, sent } = makeNotifier();
    await service.taskAssigned(actor, task({ assignee_id: BOB }), DAN);
    expect(sent().map((s) => [s.user_id, s.event_type])).toEqual([
      [BOB, 'work.task_assigned'],
      [DAN, 'work.task_unassigned'],
    ]);
    expect(sent()[1].message).toBe(
      'Alice Ng reassigned "Fix login" to Bob Li.',
    );
  });

  it('tells the previous assignee when nobody is assigned any more', async () => {
    const { service, sent } = makeNotifier();
    await service.taskAssigned(actor, task({ assignee_id: null }), DAN);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({
      user_id: DAN,
      message: 'Alice Ng reassigned "Fix login" to no one.',
    });
  });

  it('comments go to assignee and reporter, minus the author and anyone mentioned', async () => {
    const { service, sent } = makeNotifier();
    await service.commentAdded(actor, task(), 'Looks good', [CARA]);
    expect(sent().map((s) => s.user_id)).toEqual([BOB]);
    expect(sent()[0]).toMatchObject({
      title: 'Alice Ng commented on BRL-7',
      message: 'Looks good',
      event_type: 'work.comment_added',
    });

    const author = makeNotifier();
    await author.service.commentAdded(
      { ...actor, actorId: BOB },
      task(),
      'Done',
      [],
    );
    expect(author.sent().map((s) => s.user_id)).toEqual([CARA]);
  });

  it('describes changed fields in one email per person', async () => {
    const { service, sent } = makeNotifier();
    await service.taskUpdated(actor, task(), {
      priority: { from: 'LOW', to: 'URGENT' },
      due_date: { from: null, to: '2026-12-31' },
    });
    expect(
      sent()
        .map((s) => s.user_id)
        .sort(),
    ).toEqual([BOB, CARA].sort());
    expect(sent()[0]).toMatchObject({
      title: 'BRL-7 was updated',
      message: 'Alice Ng changed the priority, due date of "Fix login".',
      event_type: 'work.task_updated',
    });
    expect(sent()[0].metadata.details).toEqual([
      { label: 'Priority', value: 'Low → Urgent' },
      { label: 'Due date', value: 'None → 31 Dec 2026' },
    ]);
  });

  it('groups a bulk delete into one email per person', async () => {
    const { service, sent } = makeNotifier();
    await service.tasksDeleted(actor, [
      task({ id: 't-1', task_key: 'BRL-1' }),
      task({ id: 't-2', task_key: 'BRL-2', reporter_id: ALICE }),
    ]);
    const byUser = Object.fromEntries(sent().map((s) => [s.user_id, s]));
    expect(Object.keys(byUser).sort()).toEqual([BOB, CARA].sort());
    expect(byUser[BOB].title).toBe('2 tasks were deleted');
    expect(byUser[CARA].title).toBe('BRL-1 was deleted');
    expect(byUser[BOB].metadata.ctaUrl).toBe(
      'https://app.example/work/p-1/board',
    );
  });

  it('sprint notices go to each person with work in it', async () => {
    const { service, sent } = makeNotifier();
    const sprint = {
      id: 's-1',
      name: 'Sprint 4',
      goal: null,
      end_date: '2027-01-06',
      project_id: 'p-1',
      organization_id: 'org-1',
    } as unknown as WorkSprint;
    const tasks = [
      task({ id: 'a', assignee_id: BOB }),
      task({ id: 'b', assignee_id: BOB }),
      task({ id: 'c', assignee_id: DAN }),
      task({ id: 'd', assignee_id: ALICE }),
    ];
    await service.sprintCompleted(actor, sprint, tasks, new Set(['b']));
    const bob = sent().find((s) => s.user_id === BOB);
    expect(
      sent()
        .map((s) => s.user_id)
        .sort(),
    ).toEqual([BOB, DAN].sort());
    expect(bob.message).toBe(
      'Alice Ng completed the sprint. 1 unfinished task of yours went back to the backlog.',
    );
    expect(bob.event_type).toBe('work.sprint_completed');
  });

  it('tells the project owner about email intake', async () => {
    const { service, sent } = makeNotifier();
    await service.intakeReceived(
      { id: 'p-1', name: 'Support', owner_id: DAN } as WorkProject,
      task({ assignee_id: null }),
      'client@acme.test',
    );
    expect(sent()[0]).toMatchObject({
      user_id: DAN,
      event_type: 'work.intake_received',
    });
    expect(sent()[0].metadata.ctaUrl).toBe(
      'https://app.example/work/p-1/triage?task=t-1',
    );
  });

  it('sends one digest per person with overdue and upcoming work', async () => {
    const { service, sent } = makeNotifier();
    await service.dueDigest({
      userId: BOB,
      organizationId: 'org-1',
      overdue: [task({ task_key: 'BRL-1', due_date: '2026-12-20' })],
      dueToday: [task({ task_key: 'BRL-2' })],
      dueTomorrow: [],
    });
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({
      title: 'You have 2 tasks that need attention',
      message: 'Your open work: 1 overdue, 1 due today.',
      event_type: 'work.due_reminder',
    });
    expect(sent()[0].metadata.details[0]).toEqual({
      label: 'BRL-1 · overdue since 20 Dec 2026',
      value: 'Fix login',
    });
  });
});

describe('changedFields', () => {
  const base = { title: 'A', priority: 'LOW', due_date: '2026-12-24' } as const;
  it('reports only real changes, comparing due dates by day', () => {
    expect(changedFields(base, { ...base })).toBeNull();
    expect(
      changedFields(base, { ...base, due_date: '2026-12-24T00:00:00.000Z' }),
    ).toBeNull();
    expect(changedFields(base, { ...base, priority: 'HIGH' })).toEqual({
      priority: { from: 'LOW', to: 'HIGH' },
    });
  });
});

describe('due reminders', () => {
  it('groups open, assigned work per person and skips done or later tasks', () => {
    const digests = buildDueDigests(
      [
        task({ id: '1', due_date: '2026-12-20' }),
        task({ id: '2', due_date: '2026-12-23' }),
        task({ id: '3', due_date: '2026-12-24' }),
        task({ id: '4', due_date: '2026-12-26' }),
        task({ id: '5', due_date: '2026-12-22', status_id: 'st-done' }),
        task({ id: '6', due_date: '2026-12-22', assignee_id: DAN }),
      ],
      new Set(['st-done']),
      '2026-12-23',
    );
    const bob = digests.find((d) => d.userId === BOB)!;
    expect(bob.overdue.map((t) => t.id)).toEqual(['1']);
    expect(bob.dueToday.map((t) => t.id)).toEqual(['2']);
    expect(bob.dueTomorrow.map((t) => t.id)).toEqual(['3']);
    expect(digests.find((d) => d.userId === DAN)!.overdue).toHaveLength(1);
  });

  it('uses the India date for "today"', () => {
    // 20:00 UTC on the 23rd is already the 24th in India
    expect(reminderToday(new Date('2026-12-23T20:00:00Z'))).toBe('2026-12-24');
  });

  it('sends a digest to each person found', async () => {
    const taskRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          task({ due_date: '2026-12-23' }),
          task({ id: 't-2', due_date: '2026-12-22', status_id: 'st-done' }),
        ]),
    };
    const statusRepo = {
      find: jest.fn().mockResolvedValue([{ id: 'st-done' }]),
    };
    const notifier = { dueDigest: jest.fn().mockResolvedValue(undefined) };
    const service = new WorkDueReminderService(
      taskRepo as never,
      statusRepo as never,
      notifier as never,
    );
    expect(await service.sendDigests('2026-12-23')).toBe(1);
    expect(notifier.dueDigest.mock.calls[0][0].dueToday).toHaveLength(1);
    expect(notifier.dueDigest.mock.calls[0][0].overdue).toHaveLength(0);
  });
});
