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
});
