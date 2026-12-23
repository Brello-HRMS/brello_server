import { BadRequestException, NotFoundException } from '@nestjs/common';
import { WorkService } from './work.service';
import { WorkExtrasService } from './work-extras.service';
import type { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'u-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

const repo = () => ({
  create: jest.fn((x) => x),
  save: jest.fn(async (x) => x),
});

describe('WorkService.restoreTask', () => {
  const deletedAt = new Date('2026-12-23T10:00:00.000Z');

  const build = (task: Record<string, unknown> | null, subItems: unknown[]) => {
    const projectRepo = {
      ...repo(),
      findOne: jest.fn().mockResolvedValue({ id: 'p-1', status: 'ACTIVE' }),
    };
    const taskRepo = {
      ...repo(),
      findOne: jest.fn().mockResolvedValue(task),
      find: jest.fn().mockResolvedValue(subItems),
    };
    const activityRepo = repo();
    const service = new WorkService(
      projectRepo as never,
      repo() as never,
      repo() as never,
      repo() as never,
      taskRepo as never,
      activityRepo as never,
      repo() as never,
    );
    return { service, taskRepo, activityRepo };
  };

  it('restores the task and the sub-items deleted with it, and logs it', async () => {
    const task = {
      id: 't-1',
      project_id: 'p-1',
      status: 'DELETED',
      deleted_at: deletedAt,
    };
    const together = {
      id: 's-1',
      parent_task_id: 't-1',
      status: 'DELETED',
      deleted_at: new Date(deletedAt),
    };
    const earlier = {
      id: 's-2',
      parent_task_id: 't-1',
      status: 'DELETED',
      deleted_at: new Date('2026-12-01T09:00:00.000Z'),
    };
    const { service, taskRepo, activityRepo } = build(task, [
      together,
      earlier,
    ]);

    const res = await service.restoreTask(user, 'p-1', 't-1');

    expect(taskRepo.findOne).toHaveBeenCalledWith({
      where: { id: 't-1', project_id: 'p-1', organization_id: 'org-1' },
    });
    expect(res.restored).toBe(true);
    expect(res.task.status).toBe('ACTIVE');
    expect(res.sub_items.map((s) => s.id)).toEqual(['s-1']);
    expect(earlier.status).toBe('DELETED');
    expect(taskRepo.save).toHaveBeenCalledWith([
      expect.objectContaining({
        id: 't-1',
        status: 'ACTIVE',
        deleted_at: null,
      }),
      expect.objectContaining({ id: 's-1', status: 'ACTIVE' }),
    ]);
    expect(activityRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ task_id: 't-1', action: 'RESTORED' }),
    );
    expect(activityRepo.save).toHaveBeenCalledTimes(2);
  });

  it('only finds tasks of the given project', async () => {
    const { service } = build(null, []);
    await expect(service.restoreTask(user, 'p-1', 't-x')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('is a no-op for a task that is already active', async () => {
    const { service, taskRepo } = build(
      { id: 't-1', project_id: 'p-1', status: 'ACTIVE' },
      [],
    );
    const res = await service.restoreTask(user, 'p-1', 't-1');
    expect(res.restored).toBe(true);
    expect(taskRepo.save).not.toHaveBeenCalled();
  });

  it('stamps deleted_at and logs a DELETED activity when a task is deleted', async () => {
    const task = { id: 't-1', project_id: 'p-1', status: 'ACTIVE' };
    const { service, taskRepo, activityRepo } = build(task, []);
    await service.deleteTask(user, 't-1');
    expect(taskRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'DELETED',
        deleted_by: 'u-1',
        deleted_at: expect.any(Date),
      }),
    );
    expect(activityRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'DELETED' }),
    );
  });
});

describe('WorkService client project link', () => {
  const build = (clientProject: unknown) => {
    const project = { id: 'p-1', owner_id: 'u-1', client_project_id: null };
    const projectRepo = {
      ...repo(),
      findOne: jest.fn().mockResolvedValue(project),
    };
    const clientProjectRepo = {
      findOne: jest.fn().mockResolvedValue(clientProject),
    };
    const service = new WorkService(
      projectRepo as never,
      repo() as never,
      repo() as never,
      repo() as never,
      repo() as never,
      repo() as never,
      repo() as never,
      undefined,
      undefined,
      clientProjectRepo as never,
    );
    return { service, project, clientProjectRepo };
  };

  it('links an active client project of the organisation', async () => {
    const { service, clientProjectRepo } = build({ id: 'cp-1' });
    const saved = await service.updateProject(user, 'p-1', {
      client_project_id: 'cp-1',
    });
    expect(clientProjectRepo.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'cp-1',
          organization_id: 'org-1',
        }),
      }),
    );
    expect(saved.client_project_id).toBe('cp-1');
  });

  it('rejects an unknown client project and unlinks with null', async () => {
    const { service } = build(null);
    await expect(
      service.updateProject(user, 'p-1', { client_project_id: 'cp-x' }),
    ).rejects.toThrow(BadRequestException);
    const saved = await service.updateProject(user, 'p-1', {
      client_project_id: null,
    });
    expect(saved.client_project_id).toBeNull();
  });
});

describe('WorkExtrasService time log → timesheet sync', () => {
  const task = {
    id: 't-1',
    project_id: 'p-1',
    task_key: 'BRL-12',
    title: 'Fix login',
    logged_minutes: 0,
  };

  const build = (clientProjectId: string | null, entryId: string | null) => {
    const timeRepo = {
      create: jest.fn((x) => ({ id: 'tl-1', timesheet_entry_id: null, ...x })),
      save: jest.fn(async (x) => x),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      findOne: jest.fn(),
    };
    const taskRepo = {
      findOne: jest.fn().mockResolvedValue({ ...task }),
      save: jest.fn(async (x) => x),
    };
    const projectRepo = {
      findOne: jest
        .fn()
        .mockResolvedValue({ id: 'p-1', client_project_id: clientProjectId }),
    };
    const timesheets = {
      createFromWorkTimeLog: jest.fn().mockResolvedValue(entryId),
      removeWorkTimeLogEntry: jest.fn().mockResolvedValue(true),
    };
    const svc = new WorkExtrasService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      timeRepo as never,
      taskRepo as never,
      {} as never,
      projectRepo as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
      timesheets as never,
    );
    return { svc, timeRepo, timesheets };
  };

  it('creates a draft timesheet entry when the project is linked, and stores the link', async () => {
    const { svc, timeRepo, timesheets } = build('cp-1', 'ts-9');
    const res = await svc.logTime(user, 't-1', {
      minutes: 90,
      note: 'pairing',
    });
    expect(timesheets.createFromWorkTimeLog).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'org-1',
        userId: 'u-1',
        projectId: 'cp-1',
        minutes: 90,
        description: 'BRL-12 Fix login',
        note: 'pairing',
      }),
    );
    expect(timeRepo.update).toHaveBeenCalledWith('tl-1', {
      timesheet_entry_id: 'ts-9',
    });
    expect(res.timesheet_entry_id).toBe('ts-9');
    expect(res.total_logged_minutes).toBe(90);
  });

  it('creates nothing when the project is not linked', async () => {
    const { svc, timesheets, timeRepo } = build(null, 'ts-9');
    const res = await svc.logTime(user, 't-1', { minutes: 30 });
    expect(timesheets.createFromWorkTimeLog).not.toHaveBeenCalled();
    expect(timeRepo.update).not.toHaveBeenCalled();
    expect(res.timesheet_entry_id).toBeNull();
  });

  it('keeps the time log when the timesheet sync fails', async () => {
    const { svc, timesheets } = build('cp-1', null);
    timesheets.createFromWorkTimeLog.mockRejectedValueOnce(new Error('db'));
    const res = await svc.logTime(user, 't-1', { minutes: 30 });
    expect(res.entry.id).toBe('tl-1');
    expect(res.timesheet_entry_id).toBeNull();
  });

  it('removes the linked draft entry when the time log is deleted', async () => {
    const { svc, timeRepo, timesheets } = build('cp-1', null);
    timeRepo.findOne.mockResolvedValue({
      id: 'tl-1',
      task_id: 't-1',
      user_id: 'u-1',
      minutes: 30,
      timesheet_entry_id: 'ts-9',
    });
    const res = await svc.deleteTimeLog(user, 'tl-1');
    expect(timesheets.removeWorkTimeLogEntry).toHaveBeenCalledWith(
      'org-1',
      'ts-9',
      'u-1',
    );
    expect(res.timesheet_entry_removed).toBe(true);
  });

  it('does not touch timesheets for a log without a linked entry', async () => {
    const { svc, timeRepo, timesheets } = build('cp-1', null);
    timeRepo.findOne.mockResolvedValue({
      id: 'tl-2',
      task_id: 't-1',
      user_id: 'u-1',
      minutes: 30,
      timesheet_entry_id: null,
    });
    await svc.deleteTimeLog(user, 'tl-2');
    expect(timesheets.removeWorkTimeLogEntry).not.toHaveBeenCalled();
  });
});
