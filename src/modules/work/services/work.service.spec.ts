import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { WorkService } from './work.service';
import type { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

describe('WorkService', () => {
  const user: LoggedInUser = {
    userId: 'u-1',
    enterpriseId: 'ent-1',
    organizationId: 'org-1',
    appId: 'app-1',
    isPlatformAdmin: false,
  };

  const makeService = () => {
    const projectRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'p-1',
        name: 'Brello App',
        key_prefix: 'BRL',
        task_seq: 2,
      }),
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn((x) => ({ id: 'p-new', ...x })),
      save: jest.fn(async (x) => x),
      // Atomic task_seq increment: UPDATE … RETURNING task_seq
      createQueryBuilder: jest.fn(() => {
        const qb = {
          update: () => qb,
          set: () => qb,
          where: () => qb,
          returning: () => qb,
          execute: jest.fn().mockResolvedValue({ raw: [{ task_seq: 3 }] }),
        };
        return qb;
      }),
    };
    const userRepo = { find: jest.fn().mockResolvedValue([]) };
    const statusRepo = {
      find: jest
        .fn()
        .mockResolvedValue([
          { id: 'st-1', name: 'Todo', category: 'TODO', is_default: true },
        ]),
      findOne: jest.fn().mockResolvedValue({
        id: 'st-1',
        name: 'Todo',
        allowed_next_status_ids: null,
        require_resolution: false,
      }),
      create: jest.fn((x) => x),
      save: jest.fn(async (x) => x),
    };
    const fieldRepo = {
      find: jest.fn().mockResolvedValue([
        {
          id: 'f-1',
          key: 'environment',
          label: 'Environment',
          field_type: 'SELECT',
          options: [{ label: 'Prod', value: 'prod' }],
          is_required: true,
        },
      ]),
      create: jest.fn((x) => x),
      save: jest.fn(async (x) => x),
    };
    const taskRepo = {
      count: jest.fn().mockResolvedValue(2),
      create: jest.fn((x) => ({ id: 't-new', ...x })),
      save: jest.fn(async (x) => x),
      findOne: jest.fn().mockResolvedValue({
        id: 't-1',
        project_id: 'p-1',
        status_id: 'st-1',
        assignee_id: null,
        custom_values: {},
      }),
    };
    const activityRepo = {
      create: jest.fn((x) => x),
      save: jest.fn(async (x) => x),
    };
    const commentRepo = {
      create: jest.fn((x) => x),
      save: jest.fn(async (x) => x),
      findOne: jest.fn().mockResolvedValue({
        id: 'c-1',
        task_id: 't-1',
        author_id: 'u-2',
        body: 'hi',
      }),
    };

    const service = new WorkService(
      projectRepo as never,
      userRepo as never,
      statusRepo as never,
      fieldRepo as never,
      taskRepo as never,
      activityRepo as never,
      commentRepo as never,
    );
    return { service, taskRepo, activityRepo, commentRepo, projectRepo };
  };

  it('validates required custom parameters and select options on task creation', async () => {
    const { service } = makeService();

    await expect(
      service.createTask(user, 'p-1', { title: 'Fix login' }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.createTask(user, 'p-1', {
        title: 'Fix login',
        custom_values: { environment: 'invalid' },
      }),
    ).rejects.toThrow(BadRequestException);

    const created = await service.createTask(user, 'p-1', {
      title: 'Fix login',
      custom_values: { environment: 'prod' },
    });
    expect(created.task_key).toBe('BRL-3');
    expect(created.custom_values).toEqual({ environment: 'prod' });
  });

  it('creates projects in sprints mode unless told otherwise', async () => {
    const { service } = makeService();
    const legacy = await service.createProject(user, { name: 'Legacy client' });
    expect(legacy.sprints_enabled).toBe(true);
    const simple = await service.createProject(user, {
      name: 'Simple board',
      sprints_enabled: false,
    });
    expect(simple.sprints_enabled).toBe(false);
  });

  it('switches a project between simple and sprints mode', async () => {
    const { service, projectRepo } = makeService();
    const updated = await service.updateProject(user, 'p-1', {
      sprints_enabled: false,
    });
    expect(updated.sprints_enabled).toBe(false);
    expect(projectRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'p-1', sprints_enabled: false }),
    );
  });

  it('logs activity when task status changes', async () => {
    const { service, activityRepo } = makeService();
    await service.updateTask(user, 't-1', { status_id: 'st-2' });
    expect(activityRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'STATUS_CHANGED',
        field_name: 'status_id',
        old_value: 'st-1',
        new_value: 'st-2',
      }),
    );
  });

  it('only lets the author edit or delete a comment', async () => {
    const { service, commentRepo } = makeService();
    await expect(
      service.updateComment(user, 'c-1', { body: 'edited' }),
    ).rejects.toThrow(ForbiddenException);
    await expect(service.deleteComment(user, 'c-1')).rejects.toThrow(
      ForbiddenException,
    );

    commentRepo.findOne.mockResolvedValue({
      id: 'c-1',
      task_id: 't-1',
      author_id: 'u-1',
      body: 'hi',
    });
    const saved = await service.updateComment(user, 'c-1', {
      body: ' edited ',
    });
    expect(saved.body).toBe('edited');
  });

  it('soft-deletes a project and revokes its inbound email token', async () => {
    const { service, projectRepo } = makeService();
    await service.deleteProject(user, 'p-1');
    expect(projectRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'DELETED', inbound_email_token: null }),
    );
  });
});
