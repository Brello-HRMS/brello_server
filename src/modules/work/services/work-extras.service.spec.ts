import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { WorkExtrasService } from './work-extras.service';
import type { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

describe('WorkExtrasService', () => {
  const user: LoggedInUser = {
    userId: 'u-1',
    enterpriseId: 'ent-1',
    organizationId: 'org-1',
    appId: 'app-1',
    isPlatformAdmin: false,
  };

  it('rolls incomplete tasks back to backlog when completing a sprint', async () => {
    const sprint = {
      id: 'sp-1',
      project_id: 'p-1',
      name: 'Sprint 1',
      sprint_status: 'ACTIVE',
      completed_points: 0,
    };
    const sprintRepo = {
      findOne: jest.fn().mockResolvedValue(sprint),
      save: jest.fn(async (x) => x),
    };
    const statusRepo = {
      find: jest.fn().mockResolvedValue([
        { id: 'st-todo', category: 'TODO' },
        { id: 'st-done', category: 'DONE' },
      ]),
    };
    const taskRepo = {
      find: jest.fn().mockResolvedValue([
        { id: 't-1', status_id: 'st-done', story_points: 5, sprint_id: 'sp-1' },
        { id: 't-2', status_id: 'st-todo', story_points: 3, sprint_id: 'sp-1' },
      ]),
      save: jest.fn(async (x) => x),
    };

    const svc = new WorkExtrasService(
      sprintRepo as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      taskRepo as never,
      statusRepo as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const res = await svc.completeSprint(user, 'sp-1');
    expect(res.completedPoints).toBe(5);
    expect(res.rolledOverCount).toBe(1);
    expect(taskRepo.save).toHaveBeenCalledWith([
      expect.objectContaining({ id: 't-2', sprint_id: null }),
    ]);
  });

  it('blocks linking a task to itself', async () => {
    const svc = new WorkExtrasService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(
      svc.addTaskLink(user, 't-1', {
        target_task_id: 't-1',
        link_type: 'BLOCKS',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('creates a triage ticket from inbound email webhook token', async () => {
    const projectRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'p-1',
        key_prefix: 'BRL',
        owner_id: 'u-1',
        organization_id: 'org-1',
        enterprise_id: 'ent-1',
        task_seq: 4,
      }),
      save: jest.fn(async (x) => x),
      createQueryBuilder: jest.fn(() => {
        const qb = {
          update: () => qb,
          set: () => qb,
          where: () => qb,
          returning: () => qb,
          execute: jest
            .fn()
            .mockResolvedValue({ raw: [{ task_seq: 5, key_prefix: 'BRL' }] }),
        };
        return qb;
      }),
    };
    const statusRepo = {
      find: jest.fn().mockResolvedValue([{ id: 'st-1', is_default: true }]),
    };
    const taskRepo = {
      create: jest.fn((x) => ({ id: 't-email', ...x })),
      save: jest.fn(async (x) => x),
    };

    const svc = new WorkExtrasService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      taskRepo as never,
      statusRepo as never,
      projectRepo as never,
      {} as never,
      {} as never,
      {} as never,
    );
    (svc as unknown as { ruleRepo: unknown }).ruleRepo = {
      find: jest.fn().mockResolvedValue([]),
    };
    const created = await svc.createTicketFromInboundEmail('tok-123', {
      subject: 'Login email delayed',
      from: 'client@acme.com',
      body: 'OTP arrived late.',
    });
    expect(created.task_key).toBe('BRL-5');
    expect(created.is_triage).toBe(true);
    expect(created.labels).toContain('email-intake');
    // ON_TASK_CREATED rules were looked up for the new ticket
    expect(
      (svc as unknown as { ruleRepo: { find: jest.Mock } }).ruleRepo.find,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ trigger_type: 'ON_TASK_CREATED' }),
      }),
    );
  });

  const build = (repos: {
    sprintRepo?: unknown;
    pageRepo?: unknown;
    timeRepo?: unknown;
    taskRepo?: unknown;
    filterRepo?: unknown;
  }) =>
    new WorkExtrasService(
      (repos.sprintRepo ?? {}) as never,
      {} as never,
      {} as never,
      (repos.pageRepo ?? {}) as never,
      (repos.timeRepo ?? {}) as never,
      (repos.taskRepo ?? {}) as never,
      {} as never,
      {} as never,
      (repos.filterRepo ?? {}) as never,
      {} as never,
      {} as never,
    );

  it("moves a deleted sprint's tasks back to the backlog", async () => {
    const sprintRepo = {
      findOne: jest.fn().mockResolvedValue({ id: 'sp-1', status: 'ACTIVE' }),
      save: jest.fn(async (x) => x),
    };
    const taskRepo = { update: jest.fn().mockResolvedValue({ affected: 3 }) };
    const res = await build({ sprintRepo, taskRepo }).deleteSprint(
      user,
      'sp-1',
    );
    expect(taskRepo.update).toHaveBeenCalledWith(
      expect.objectContaining({ sprint_id: 'sp-1', organization_id: 'org-1' }),
      { sprint_id: null },
    );
    expect(sprintRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'DELETED' }),
    );
    expect(res.movedToBacklogCount).toBe(3);
  });

  it('rejects a sprint whose end date is before its start date', async () => {
    const sprintRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'sp-1',
        start_date: '2026-12-10',
        end_date: '2026-12-20',
      }),
      save: jest.fn(),
    };
    await expect(
      build({ sprintRepo }).updateSprint(user, 'sp-1', {
        end_date: '2026-12-01',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(sprintRepo.save).not.toHaveBeenCalled();
  });

  it('re-parents child pages when a page is deleted', async () => {
    const pageRepo = {
      findOne: jest
        .fn()
        .mockResolvedValue({ id: 'pg-2', parent_page_id: 'pg-1' }),
      update: jest.fn().mockResolvedValue({ affected: 2 }),
      save: jest.fn(async (x) => x),
    };
    await build({ pageRepo }).deleteSpacePage(user, 'pg-2');
    expect(pageRepo.update).toHaveBeenCalledWith(
      expect.objectContaining({ parent_page_id: 'pg-2' }),
      { parent_page_id: 'pg-1' },
    );
  });

  describe('moving doc pages', () => {
    // pg-1 > pg-2 > pg-3, and pg-4 at the top level
    const tree = [
      { id: 'pg-1', parent_page_id: null },
      { id: 'pg-2', parent_page_id: 'pg-1' },
      { id: 'pg-3', parent_page_id: 'pg-2' },
      { id: 'pg-4', parent_page_id: null },
    ];
    const pageRepoFor = (id: string) => ({
      findOne: jest.fn().mockResolvedValue({
        ...tree.find((p) => p.id === id),
        project_id: 'p-1',
        position: 1,
      }),
      find: jest.fn().mockResolvedValue(tree),
      save: jest.fn(async (x) => x),
    });

    it('moves a page under another page and to a new place in the list', async () => {
      const pageRepo = pageRepoFor('pg-4');
      const saved = await build({ pageRepo }).updateSpacePage(user, 'pg-4', {
        parent_page_id: 'pg-3',
        position: 2.5,
      });
      expect(saved).toMatchObject({ parent_page_id: 'pg-3', position: 2.5 });
    });

    it('moves a page to the top level', async () => {
      const pageRepo = pageRepoFor('pg-3');
      const saved = await build({ pageRepo }).updateSpacePage(user, 'pg-3', {
        parent_page_id: null,
      });
      expect(saved.parent_page_id).toBeNull();
      expect(pageRepo.find).not.toHaveBeenCalled();
    });

    it.each([
      ['itself', 'pg-1'],
      ['one of its own sub-pages', 'pg-3'],
      ['a page from another project', 'pg-x'],
    ])('refuses to move a page inside %s', async (_label, parentId) => {
      const pageRepo = pageRepoFor('pg-1');
      await expect(
        build({ pageRepo }).updateSpacePage(user, 'pg-1', {
          parent_page_id: parentId,
        }),
      ).rejects.toThrow(BadRequestException);
      expect(pageRepo.save).not.toHaveBeenCalled();
    });
  });

  it('only lets the person who logged time remove it, and lowers the task total', async () => {
    const someoneElses = {
      id: 'tl-1',
      user_id: 'u-2',
      task_id: 't-1',
      minutes: 30,
    };
    const forbidden = build({
      timeRepo: {
        findOne: jest.fn().mockResolvedValue(someoneElses),
        save: jest.fn(),
      },
    });
    await expect(forbidden.deleteTimeLog(user, 'tl-1')).rejects.toThrow(
      ForbiddenException,
    );

    const timeRepo = {
      findOne: jest.fn().mockResolvedValue({ ...someoneElses, user_id: 'u-1' }),
      save: jest.fn(async (x) => x),
    };
    const taskRepo = {
      findOne: jest.fn().mockResolvedValue({ id: 't-1', logged_minutes: 20 }),
      save: jest.fn(async (x) => x),
    };
    const res = await build({ timeRepo, taskRepo }).deleteTimeLog(user, 'tl-1');
    expect(res.total_logged_minutes).toBe(0);
  });

  it('only lets the owner delete a saved filter', async () => {
    const filterRepo = {
      findOne: jest.fn().mockResolvedValue({ id: 'f-1', owner_id: 'u-2' }),
      save: jest.fn(),
    };
    await expect(
      build({ filterRepo }).deleteFilter(user, 'f-1'),
    ).rejects.toThrow(ForbiddenException);
    expect(filterRepo.save).not.toHaveBeenCalled();
  });
});
