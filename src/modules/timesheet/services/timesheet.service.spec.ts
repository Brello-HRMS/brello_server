import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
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

describe('TimesheetService', () => {
  let repo: any;
  let service: TimesheetService;

  beforeEach(() => {
    repo = {
      isUserAssignedToProject: jest.fn().mockResolvedValue(true),
      findDuplicate: jest.fn().mockResolvedValue(null),
      create: jest.fn(async (d) => ({ id: 'ts-1', ...d })),
      findById: jest.fn(),
      softDelete: jest.fn().mockResolvedValue(undefined),
    };
    service = new TimesheetService(repo);
  });

  it('enforces project assignment, time range, and duplicate checks on createEntry', async () => {
    repo.isUserAssignedToProject.mockResolvedValueOnce(false);
    await expect(
      service.createEntry(user, {
        project_id: 'p-1',
        entry_date: '2026-06-02',
        start_time: '09:00',
        end_time: '12:00',
        task_description: 'Dev',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await expect(
      service.createEntry(user, {
        project_id: 'p-1',
        entry_date: '2026-06-02',
        start_time: '14:00',
        end_time: '12:00',
        task_description: 'Dev',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    repo.findDuplicate.mockResolvedValueOnce({ id: 'dup-1' });
    await expect(
      service.createEntry(user, {
        project_id: 'p-1',
        entry_date: '2026-06-02',
        start_time: '09:00',
        end_time: '12:00',
        task_description: 'Dev',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('creates draft entry with worked minutes and blocks deleting another user entry', async () => {
    const res = await service.createEntry(user, {
      project_id: 'p-1',
      entry_date: '2026-06-02',
      start_time: '09:00',
      end_time: '11:30',
      task_description: 'API tests',
    });

    expect(res.timesheet_id).toBe('ts-1');
    expect(res.submission_status).toBe(TimesheetSubmissionStatus.DRAFT);
    expect(res.worked_minutes).toBe(150);

    repo.findById.mockResolvedValueOnce({ id: 'ts-other', user_id: 'u-2' });
    await expect(service.deleteEntry(user, 'ts-other')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('blocks update/delete once submitted and supports submitEntries & approveEntry workflows', async () => {
    repo.findById.mockResolvedValue({
      id: 'ts-sub',
      user_id: 'u-1',
      organization_id: 'org-1',
      submission_status: TimesheetSubmissionStatus.SUBMITTED,
    });
    repo.update = jest.fn().mockResolvedValue(undefined);
    repo.updateMany = jest.fn().mockResolvedValue(undefined);

    await expect(
      service.updateEntry(user, 'ts-sub', { task_description: 'Edit' }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(service.deleteEntry(user, 'ts-sub')).rejects.toBeInstanceOf(
      ConflictException,
    );

    repo.findDraftsByIdsOrRange = jest.fn().mockResolvedValue([
      { id: 'ts-1', submission_status: TimesheetSubmissionStatus.DRAFT },
      { id: 'ts-2', submission_status: TimesheetSubmissionStatus.REJECTED },
    ]);
    const subRes = await service.submitEntries(user, { ids: ['ts-1', 'ts-2'] });
    expect(subRes.submitted_count).toBe(2);
    expect(repo.updateMany).toHaveBeenCalledTimes(1);
    expect(repo.updateMany.mock.calls[0][0]).toEqual(['ts-1', 'ts-2']);

    await expect(service.approveEntry(user, 'ts-sub')).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    const manager = { ...user, userId: 'mgr-1' };
    const appRes = await service.approveEntry(manager, 'ts-sub');
    expect(appRes.submission_status).toBe(TimesheetSubmissionStatus.APPROVED);
  });

  it('lists org admin timesheet entries with mapped employee/project metadata and pagination', async () => {
    repo.findForAdmin = jest.fn().mockResolvedValue({
      items: [
        {
          id: 'ts-9',
          user_id: 'emp-2',
          user_first_name: 'Riya',
          user_last_name: 'Sen',
          user_email: 'riya@acme.com',
          project_id: 'proj-1',
          project_name: 'Core App',
          entry_date: '2026-06-10',
          start_time: '09:00',
          end_time: '12:30',
          worked_minutes: 210,
          task_description: 'API integration',
          note: null,
          submission_status: TimesheetSubmissionStatus.SUBMITTED,
        },
      ],
      total: 1,
    });

    const result = await service.listAdminEntries(user, {
      status: TimesheetSubmissionStatus.SUBMITTED,
      page: 1,
      limit: 10,
    });

    expect(repo.findForAdmin).toHaveBeenCalledWith('org-1', {
      status: TimesheetSubmissionStatus.SUBMITTED,
      userId: undefined,
      projectId: undefined,
      fromDate: undefined,
      toDate: undefined,
      page: 1,
      limit: 10,
    });
    expect(result.items).toEqual([
      expect.objectContaining({
        id: 'ts-9',
        employee_name: 'Riya Sen',
        project_name: 'Core App',
        worked_hours: '03:30',
        submission_status: TimesheetSubmissionStatus.SUBMITTED,
      }),
    ]);
    expect(result.pagination).toEqual({ page: 1, limit: 10, total: 1 });
  });

  it('getCalendarEntries defaults to the current month', async () => {
    repo.findForCalendar = jest.fn().mockResolvedValue([]);
    const now = new Date();

    const res = await service.getCalendarEntries(user, {});

    expect(repo.findForCalendar).toHaveBeenCalledWith(
      'org-1',
      'u-1',
      now.getFullYear(),
      now.getMonth() + 1,
    );
    expect(res).toEqual({
      year: now.getFullYear(),
      month: now.getMonth() + 1,
      calendar: [],
    });
  });

  it('getCalendarEntries uses the requested month', async () => {
    repo.findForCalendar = jest.fn().mockResolvedValue([]);
    await service.getCalendarEntries(user, { year: 2026, month: 3 });
    expect(repo.findForCalendar).toHaveBeenCalledWith('org-1', 'u-1', 2026, 3);
  });
});
