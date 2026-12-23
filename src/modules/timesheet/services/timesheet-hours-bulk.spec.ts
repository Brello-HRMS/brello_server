import { BadRequestException } from '@nestjs/common';
import { TimesheetService } from './timesheet.service';
import { TimesheetSubmissionStatus } from '../enums/timesheet-submission-status.enum';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'u-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};
const manager: LoggedInUser = { ...user, userId: 'mgr-1' };

const makeRepo = () => ({
  isUserAssignedToProject: jest.fn().mockResolvedValue(true),
  findDuplicate: jest.fn().mockResolvedValue(false),
  create: jest.fn(async (d) => ({ id: 'ts-1', ...d })),
  findById: jest.fn(),
  findByIds: jest.fn(),
  update: jest.fn().mockResolvedValue(undefined),
  updateMany: jest.fn().mockResolvedValue(undefined),
  softDelete: jest.fn().mockResolvedValue(undefined),
});

describe('TimesheetService hours-only entries', () => {
  let repo: ReturnType<typeof makeRepo>;
  let service: TimesheetService;

  beforeEach(() => {
    repo = makeRepo();
    service = new TimesheetService(repo as never);
  });

  it('stores hours without start/end and skips the start-time duplicate check', async () => {
    const res = await service.createEntry(user, {
      project_id: 'p-1',
      entry_date: '2026-12-23',
      hours: 2.5,
      task_description: 'Reviews',
    });
    expect(res.worked_minutes).toBe(150);
    expect(repo.findDuplicate).not.toHaveBeenCalled();
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        start_time: null,
        end_time: null,
        worked_minutes: 150,
      }),
    );
  });

  it('prefers start/end over hours when both are sent', async () => {
    const res = await service.createEntry(user, {
      project_id: 'p-1',
      entry_date: '2026-12-23',
      start_time: '09:00',
      end_time: '10:00',
      hours: 5,
      task_description: 'Standup',
    });
    expect(res.worked_minutes).toBe(60);
    expect(repo.findDuplicate).toHaveBeenCalled();
  });

  it('rejects an entry with neither times nor hours, or only one time', async () => {
    await expect(
      service.createEntry(user, {
        project_id: 'p-1',
        entry_date: '2026-12-23',
        task_description: 'Nothing',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.createEntry(user, {
        project_id: 'p-1',
        entry_date: '2026-12-23',
        start_time: '09:00',
        task_description: 'Half',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('turns a timed entry into hours-only when only hours are sent', async () => {
    repo.findById.mockResolvedValue({
      id: 'ts-1',
      user_id: 'u-1',
      project_id: 'p-1',
      entry_date: '2026-12-23',
      start_time: '09:00',
      end_time: '10:00',
      worked_minutes: 60,
      task_description: 'x',
      note: null,
      submission_status: TimesheetSubmissionStatus.DRAFT,
    });
    await service.updateEntry(user, 'ts-1', { hours: 3 });
    expect(repo.update).toHaveBeenCalledWith(
      'ts-1',
      expect.objectContaining({
        start_time: null,
        end_time: null,
        worked_minutes: 180,
      }),
    );
  });

  it('keeps the duration of an hours-only entry when other fields change', async () => {
    repo.findById.mockResolvedValue({
      id: 'ts-1',
      user_id: 'u-1',
      project_id: 'p-1',
      entry_date: '2026-12-23',
      start_time: null,
      end_time: null,
      worked_minutes: 45,
      task_description: 'x',
      note: null,
      submission_status: TimesheetSubmissionStatus.DRAFT,
    });
    await service.updateEntry(user, 'ts-1', {
      task_description: 'y',
      entry_date: '2026-12-24',
    });
    expect(repo.findDuplicate).not.toHaveBeenCalled();
    expect(repo.update).toHaveBeenCalledWith(
      'ts-1',
      expect.objectContaining({
        start_time: null,
        worked_minutes: 45,
        task_description: 'y',
      }),
    );
  });
});

describe('TimesheetService.bulkReview', () => {
  let repo: ReturnType<typeof makeRepo>;
  let service: TimesheetService;

  beforeEach(() => {
    repo = makeRepo();
    service = new TimesheetService(repo as never);
    repo.findByIds.mockResolvedValue([
      {
        id: 'a',
        user_id: 'emp-1',
        submission_status: TimesheetSubmissionStatus.SUBMITTED,
      },
      {
        id: 'b',
        user_id: 'emp-2',
        submission_status: TimesheetSubmissionStatus.PENDING_APPROVAL,
      },
      {
        id: 'c',
        user_id: 'emp-2',
        submission_status: TimesheetSubmissionStatus.APPROVED,
      },
      {
        id: 'own',
        user_id: 'mgr-1',
        submission_status: TimesheetSubmissionStatus.SUBMITTED,
      },
    ]);
  });

  it('approves the eligible entries in one update and reports each id', async () => {
    const res = await service.bulkReview(manager, 'approve', [
      'a',
      'b',
      'c',
      'own',
      'missing',
      'a',
    ]);
    expect(repo.updateMany).toHaveBeenCalledTimes(1);
    expect(repo.updateMany).toHaveBeenCalledWith(
      ['a', 'b'],
      expect.objectContaining({
        submission_status: TimesheetSubmissionStatus.APPROVED,
        modified_by: 'mgr-1',
      }),
    );
    expect(res.succeeded).toBe(2);
    expect(res.failed).toBe(3);
    const byId = Object.fromEntries(res.results.map((r) => [r.id, r]));
    expect(byId.a.success).toBe(true);
    expect(byId.c.success).toBe(false);
    expect(byId.own.error).toMatch(/own/);
    expect(byId.missing.error).toMatch(/not found/i);
  });

  it('rejects with a reason, and allows rejecting own entries', async () => {
    const res = await service.bulkReview(
      manager,
      'reject',
      ['a', 'own'],
      ' Missing detail ',
    );
    expect(repo.updateMany).toHaveBeenCalledWith(
      ['a', 'own'],
      expect.objectContaining({
        submission_status: TimesheetSubmissionStatus.REJECTED,
        note: 'Missing detail',
      }),
    );
    expect(res.succeeded).toBe(2);
  });

  it('does not write when nothing is eligible', async () => {
    const res = await service.bulkReview(manager, 'approve', ['c']);
    expect(repo.updateMany).not.toHaveBeenCalled();
    expect(res.succeeded).toBe(0);
  });
});

describe('TimesheetService WORK time-log sync', () => {
  let repo: ReturnType<typeof makeRepo>;
  let service: TimesheetService;
  const input = {
    organizationId: 'org-1',
    enterpriseId: 'ent-1',
    userId: 'u-1',
    projectId: 'cp-1',
    entryDate: '2026-12-23',
    minutes: 90,
    description: 'BRL-12 Fix login',
  };

  beforeEach(() => {
    repo = makeRepo();
    service = new TimesheetService(repo as never);
  });

  it('creates a draft hours-only entry for an assigned user', async () => {
    const id = await service.createFromWorkTimeLog(input);
    expect(id).toBe('ts-1');
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        project_id: 'cp-1',
        start_time: null,
        end_time: null,
        worked_minutes: 90,
        task_description: 'BRL-12 Fix login',
        submission_status: TimesheetSubmissionStatus.DRAFT,
      }),
    );
  });

  it('creates nothing when the user is not on the client project', async () => {
    repo.isUserAssignedToProject.mockResolvedValue(false);
    expect(await service.createFromWorkTimeLog(input)).toBeNull();
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('removes only draft entries', async () => {
    repo.findById.mockResolvedValueOnce({
      id: 'ts-1',
      submission_status: TimesheetSubmissionStatus.DRAFT,
    });
    expect(await service.removeWorkTimeLogEntry('org-1', 'ts-1', 'u-1')).toBe(
      true,
    );
    expect(repo.softDelete).toHaveBeenCalledWith('ts-1', 'u-1');

    repo.softDelete.mockClear();
    repo.findById.mockResolvedValueOnce({
      id: 'ts-2',
      submission_status: TimesheetSubmissionStatus.SUBMITTED,
    });
    expect(await service.removeWorkTimeLogEntry('org-1', 'ts-2', 'u-1')).toBe(
      false,
    );
    expect(repo.softDelete).not.toHaveBeenCalled();
  });
});
