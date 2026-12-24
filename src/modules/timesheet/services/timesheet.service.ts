import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { CreateTimesheetDto } from '../dto/create-timesheet.dto';
import { UpdateTimesheetDto } from '../dto/update-timesheet.dto';
import { TimesheetCalendarQueryDto } from '../dto/timesheet-calendar-query.dto';
import { TimesheetRepository } from '../repositories/timesheet.repository';
import { TimesheetSubmissionStatus } from '../enums/timesheet-submission-status.enum';
import {
  calcWorkedMinutes,
  formatMinutesToHours,
  getWeekBoundaries,
  isEndAfterStart,
  toIsoDate,
} from './timesheet-calc.util';

/** Stored times of an entry; both null for an hours-only entry. */
interface TimesheetSpan {
  start_time: string | null;
  end_time: string | null;
  worked_minutes: number;
}

@Injectable()
export class TimesheetService {
  private readonly logger = new Logger(TimesheetService.name);

  constructor(private readonly timesheetRepository: TimesheetRepository) {}

  // ─── Create ────────────────────────────────────────────────────────────────

  async createEntry(user: LoggedInUser, dto: CreateTimesheetDto) {
    this.logger.log(
      `Creating timesheet entry for user ${user.userId} on project ${dto.project_id}`,
    );

    await this.guardProjectAssignment(user, dto.project_id);
    const span = this.resolveSpan(dto.start_time, dto.end_time, dto.hours);
    if (span.start_time) {
      await this.guardDuplicate(
        user.organizationId,
        user.userId,
        dto.project_id,
        dto.entry_date,
        span.start_time,
      );
    }

    const entry = await this.timesheetRepository.create({
      user_id: user.userId,
      project_id: dto.project_id,
      organization_id: user.organizationId,
      enterprise_id: user.enterpriseId,
      entry_date: dto.entry_date,
      start_time: span.start_time,
      end_time: span.end_time,
      worked_minutes: span.worked_minutes,
      task_description: dto.task_description,
      note: dto.note ?? null,
      submission_status: TimesheetSubmissionStatus.DRAFT,
      modified_by: user.userId,
    });

    return this.toEntryResponse(entry, span.worked_minutes);
  }

  // ─── Update ────────────────────────────────────────────────────────────────

  async updateEntry(
    user: LoggedInUser,
    entryId: string,
    dto: UpdateTimesheetDto,
  ) {
    this.logger.log(
      `Updating timesheet entry ${entryId} for user ${user.userId}`,
    );

    const entry = await this.findOwnedEntryOrFail(entryId, user);
    if (
      entry.submission_status === TimesheetSubmissionStatus.SUBMITTED ||
      entry.submission_status === TimesheetSubmissionStatus.PENDING_APPROVAL ||
      entry.submission_status === TimesheetSubmissionStatus.APPROVED
    ) {
      throw new ConflictException(
        `Cannot modify timesheet entry in '${entry.submission_status}' status.`,
      );
    }

    // Resolve the effective values after the patch
    const effectiveProjectId = dto.project_id ?? entry.project_id;
    const effectiveDate = dto.entry_date ?? entry.entry_date;

    if (dto.project_id && dto.project_id !== entry.project_id) {
      await this.guardProjectAssignment(user, dto.project_id);
    }

    const sendsTimes =
      dto.start_time !== undefined || dto.end_time !== undefined;
    let span: TimesheetSpan;
    if (dto.hours !== undefined && !sendsTimes) {
      // Hours alone: the entry becomes (or stays) hours-only
      span = this.resolveSpan(undefined, undefined, dto.hours);
    } else if (sendsTimes || entry.start_time || entry.end_time) {
      span = this.resolveSpan(
        dto.start_time ?? entry.start_time ?? undefined,
        dto.end_time ?? entry.end_time ?? undefined,
      );
    } else {
      // An hours-only entry whose duration is not being changed
      span = {
        start_time: null,
        end_time: null,
        worked_minutes: entry.worked_minutes,
      };
    }

    const hasKeyFieldChange =
      dto.project_id || dto.entry_date || dto.start_time;

    if (hasKeyFieldChange && span.start_time) {
      await this.guardDuplicate(
        user.organizationId,
        user.userId,
        effectiveProjectId,
        effectiveDate,
        span.start_time,
        entryId,
      );
    }

    await this.timesheetRepository.update(entryId, {
      project_id: effectiveProjectId,
      entry_date: effectiveDate,
      start_time: span.start_time,
      end_time: span.end_time,
      worked_minutes: span.worked_minutes,
      task_description: dto.task_description ?? entry.task_description,
      note: dto.note !== undefined ? (dto.note ?? null) : entry.note,
      modified_by: user.userId,
      modified_at: new Date(),
    });

    return { success: true };
  }

  // ─── Delete ────────────────────────────────────────────────────────────────

  async deleteEntry(user: LoggedInUser, entryId: string) {
    this.logger.log(
      `Soft-deleting timesheet entry ${entryId} for user ${user.userId}`,
    );

    const entry = await this.findOwnedEntryOrFail(entryId, user);
    if (
      entry.submission_status === TimesheetSubmissionStatus.SUBMITTED ||
      entry.submission_status === TimesheetSubmissionStatus.PENDING_APPROVAL ||
      entry.submission_status === TimesheetSubmissionStatus.APPROVED
    ) {
      throw new ConflictException(
        `Cannot delete timesheet entry in '${entry.submission_status}' status.`,
      );
    }
    await this.timesheetRepository.softDelete(entryId, user.userId);

    return { success: true };
  }

  async submitEntries(
    user: LoggedInUser,
    dto: { ids?: string[]; from_date?: string; to_date?: string },
  ) {
    const entries = await this.timesheetRepository.findDraftsByIdsOrRange(
      user.organizationId,
      user.userId,
      dto,
    );
    if (entries.length === 0) {
      throw new BadRequestException(
        'No draft or rejected timesheet entries found to submit.',
      );
    }

    const now = new Date();
    for (const entry of entries) {
      await this.timesheetRepository.update(entry.id, {
        submission_status: TimesheetSubmissionStatus.SUBMITTED,
        modified_by: user.userId,
        modified_at: now,
      });
    }

    return {
      submitted_count: entries.length,
      ids: entries.map((e) => e.id),
      submission_status: TimesheetSubmissionStatus.SUBMITTED,
    };
  }

  async approveEntry(user: LoggedInUser, entryId: string) {
    const entry = await this.timesheetRepository.findById(
      entryId,
      user.organizationId,
    );
    if (!entry) {
      throw new NotFoundException(`Timesheet entry "${entryId}" not found`);
    }
    if (entry.user_id === user.userId) {
      throw new ForbiddenException(
        'Employees cannot approve their own timesheet entries',
      );
    }
    if (
      entry.submission_status !== TimesheetSubmissionStatus.SUBMITTED &&
      entry.submission_status !== TimesheetSubmissionStatus.PENDING_APPROVAL
    ) {
      throw new ConflictException(
        `Only submitted timesheet entries can be approved (current: ${entry.submission_status}).`,
      );
    }
    const now = new Date();
    await this.timesheetRepository.update(entryId, {
      submission_status: TimesheetSubmissionStatus.APPROVED,
      modified_by: user.userId,
      modified_at: now,
    });
    return {
      success: true,
      submission_status: TimesheetSubmissionStatus.APPROVED,
    };
  }

  async rejectEntry(user: LoggedInUser, entryId: string, reason?: string) {
    const entry = await this.timesheetRepository.findById(
      entryId,
      user.organizationId,
    );
    if (!entry) {
      throw new NotFoundException(`Timesheet entry "${entryId}" not found`);
    }
    if (
      entry.submission_status !== TimesheetSubmissionStatus.SUBMITTED &&
      entry.submission_status !== TimesheetSubmissionStatus.PENDING_APPROVAL
    ) {
      throw new ConflictException(
        `Only submitted timesheet entries can be rejected (current: ${entry.submission_status}).`,
      );
    }
    const now = new Date();
    await this.timesheetRepository.update(entryId, {
      submission_status: TimesheetSubmissionStatus.REJECTED,
      note: reason?.trim() ? reason.trim() : entry.note,
      modified_by: user.userId,
      modified_at: now,
    });
    return {
      success: true,
      submission_status: TimesheetSubmissionStatus.REJECTED,
    };
  }

  /**
   * Approves or rejects many entries in one call. Each entry is checked on
   * its own (exists, is awaiting approval, is not the reviewer's own when
   * approving); the ones that pass are updated together and every id gets a
   * result, so one bad entry never blocks the rest.
   */
  async bulkReview(
    user: LoggedInUser,
    action: 'approve' | 'reject',
    ids: string[],
    reason?: string,
  ) {
    const uniqueIds = [...new Set(ids)];
    const entries = await this.timesheetRepository.findByIds(
      uniqueIds,
      user.organizationId,
    );
    const byId = new Map(entries.map((e) => [e.id, e]));
    const target =
      action === 'approve'
        ? TimesheetSubmissionStatus.APPROVED
        : TimesheetSubmissionStatus.REJECTED;
    const trimmedReason = reason?.trim() || null;

    const results: Array<{
      id: string;
      success: boolean;
      submission_status?: TimesheetSubmissionStatus;
      error?: string;
    }> = [];
    const passed: string[] = [];
    for (const id of uniqueIds) {
      const entry = byId.get(id);
      if (!entry) {
        results.push({ id, success: false, error: 'Entry not found.' });
        continue;
      }
      if (action === 'approve' && entry.user_id === user.userId) {
        results.push({
          id,
          success: false,
          error: 'You cannot approve your own timesheet entries.',
        });
        continue;
      }
      if (!this.isAwaitingApproval(entry.submission_status)) {
        results.push({
          id,
          success: false,
          error: `Only submitted entries can be ${action === 'approve' ? 'approved' : 'rejected'} (current: ${entry.submission_status}).`,
        });
        continue;
      }
      passed.push(id);
      results.push({ id, success: true, submission_status: target });
    }

    if (passed.length > 0) {
      await this.timesheetRepository.updateMany(passed, {
        submission_status: target,
        modified_by: user.userId,
        modified_at: new Date(),
        // Same rule as a single reject: a reason replaces the note
        ...(action === 'reject' && trimmedReason
          ? { note: trimmedReason }
          : {}),
      });
    }

    return {
      action,
      succeeded: passed.length,
      failed: results.length - passed.length,
      results,
    };
  }

  // ─── WORK time-log sync ────────────────────────────────────────────────────

  /**
   * Adds a draft, hours-only entry for time logged on a WORK task whose
   * project is linked to this client project. Returns the new entry id, or
   * null when the person is not on the client project's team (timesheets
   * only accept time on assigned projects).
   */
  async createFromWorkTimeLog(input: {
    organizationId: string;
    enterpriseId: string;
    userId: string;
    projectId: string;
    entryDate: string;
    minutes: number;
    description: string;
    note?: string | null;
  }): Promise<string | null> {
    const assigned = await this.timesheetRepository.isUserAssignedToProject(
      input.userId,
      input.projectId,
      input.organizationId,
    );
    if (!assigned) return null;
    const entry = await this.timesheetRepository.create({
      user_id: input.userId,
      project_id: input.projectId,
      organization_id: input.organizationId,
      enterprise_id: input.enterpriseId,
      entry_date: input.entryDate,
      start_time: null,
      end_time: null,
      worked_minutes: input.minutes,
      task_description: input.description.slice(0, 2000),
      note: input.note ? input.note.slice(0, 1000) : null,
      submission_status: TimesheetSubmissionStatus.DRAFT,
      modified_by: input.userId,
    });
    return entry.id;
  }

  /**
   * Removes the entry a WORK time log created, while it is still a draft.
   * Submitted, approved or rejected entries are left for the approver.
   * Returns true when the entry was removed.
   */
  async removeWorkTimeLogEntry(
    organizationId: string,
    entryId: string,
    actorId: string,
  ): Promise<boolean> {
    const entry = await this.timesheetRepository.findById(
      entryId,
      organizationId,
    );
    if (!entry || entry.submission_status !== TimesheetSubmissionStatus.DRAFT) {
      return false;
    }
    await this.timesheetRepository.softDelete(entryId, actorId);
    return true;
  }

  async listAdminEntries(
    user: LoggedInUser,
    query: {
      status?: string;
      user_id?: string;
      project_id?: string;
      from_date?: string;
      to_date?: string;
      page?: number;
      limit?: number;
    },
  ) {
    const page = Number(query.page ?? 1) || 1;
    const limit = Number(query.limit ?? 20) || 20;
    const { items, total } = await this.timesheetRepository.findForAdmin(
      user.organizationId,
      {
        status: query.status,
        userId: query.user_id,
        projectId: query.project_id,
        fromDate: query.from_date,
        toDate: query.to_date,
        page,
        limit,
      },
    );

    return {
      items: items.map((e) => ({
        id: e.id,
        user_id: e.user_id,
        employee_name:
          [e.user_first_name, e.user_last_name].filter(Boolean).join(' ') ||
          e.user_email ||
          'Employee',
        project_id: e.project_id,
        project_name: e.project_name ?? 'Project',
        entry_date: e.entry_date,
        start_time: e.start_time,
        end_time: e.end_time,
        worked_minutes: e.worked_minutes,
        worked_hours: formatMinutesToHours(Number(e.worked_minutes ?? 0)),
        task_description: e.task_description,
        note: e.note,
        submission_status: e.submission_status,
      })),
      pagination: { page, limit, total },
    };
  }

  // ─── Calendar ──────────────────────────────────────────────────────────────

  /**
   * Returns all timesheet entries for the logged-in user in a given month.
   * Grouped by entry_date for easy calendar rendering on the frontend.
   */
  async getCalendarEntries(
    user: LoggedInUser,
    query: TimesheetCalendarQueryDto,
  ) {
    const now = new Date();
    const year = query.year ?? now.getFullYear();
    const month = query.month ?? now.getMonth() + 1;
    const rows = await this.timesheetRepository.findForCalendar(
      user.organizationId,
      user.userId,
      year,
      month,
    );

    // Group by date so the frontend can map entries onto calendar slots
    const byDate: Record<string, typeof rows> = {};
    for (const row of rows) {
      const key = row.entry_date;
      if (!byDate[key]) byDate[key] = [];
      byDate[key].push(row);
    }

    const grouped = Object.entries(byDate).map(([date, entries]) => ({
      date,
      entries: entries.map((e) => ({
        id: e.id,
        project_id: e.project_id,
        project_name: e.project_name,
        start_time: e.start_time,
        end_time: e.end_time,
        worked_minutes: e.worked_minutes,
        worked_hours: formatMinutesToHours(e.worked_minutes),
        task_description: e.task_description,
        note: e.note,
        submission_status: e.submission_status,
      })),
    }));

    return { year, month, calendar: grouped };
  }

  // ─── Dashboard ─────────────────────────────────────────────────────────────

  /**
   * Returns all dashboard stats in a single response using parallel queries.
   * No sequential awaits — every query runs concurrently.
   */
  async getDashboard(user: LoggedInUser) {
    const now = new Date();
    const { weekStart, weekEnd } = getWeekBoundaries(now);
    const monthStart = toIsoDate(
      new Date(now.getFullYear(), now.getMonth(), 1),
    );
    const monthEnd = toIsoDate(
      new Date(now.getFullYear(), now.getMonth() + 1, 0),
    );

    const [projectCount, weeklyMinutes, monthlyMinutes, assignedProjects] =
      await Promise.all([
        this.timesheetRepository.countAssignedProjects(
          user.organizationId,
          user.userId,
        ),
        this.timesheetRepository.sumWorkedMinutesInRange(
          user.organizationId,
          user.userId,
          weekStart,
          weekEnd,
        ),
        this.timesheetRepository.sumWorkedMinutesInRange(
          user.organizationId,
          user.userId,
          monthStart,
          monthEnd,
        ),
        this.timesheetRepository.findAssignedProjects(
          user.organizationId,
          user.userId,
        ),
      ]);

    return {
      project_count: projectCount,
      hours_this_week: formatMinutesToHours(weeklyMinutes),
      hours_this_month: formatMinutesToHours(monthlyMinutes),
      assigned_projects: assignedProjects.map((p) => ({
        project_id: p.project_id,
        project_name: p.project_name,
      })),
    };
  }

  // ─── Assigned Projects (Dropdown) ──────────────────────────────────────────

  async getAssignedProjects(user: LoggedInUser) {
    const projects = await this.timesheetRepository.findAssignedProjects(
      user.organizationId,
      user.userId,
    );

    return projects.map((p) => ({
      project_id: p.project_id,
      project_name: p.project_name,
    }));
  }

  // ─── Guards ────────────────────────────────────────────────────────────────

  /**
   * Ensures the project is assigned to the user through project_team_mappings.
   * Throws ForbiddenException if not — never exposes whether the project exists.
   */
  private async guardProjectAssignment(
    user: LoggedInUser,
    projectId: string,
  ): Promise<void> {
    const isAssigned = await this.timesheetRepository.isUserAssignedToProject(
      user.userId,
      projectId,
      user.organizationId,
    );

    if (!isAssigned) {
      throw new ForbiddenException(
        'You are not assigned to this project. Timesheet entry rejected.',
      );
    }
  }

  /**
   * Works out the stored times and duration. Start and end must come
   * together (end strictly after start); without them, hours is required.
   */
  private resolveSpan(
    startTime?: string | null,
    endTime?: string | null,
    hours?: number,
  ): TimesheetSpan {
    if (startTime || endTime) {
      if (!startTime || !endTime) {
        throw new BadRequestException(
          'Send both start_time and end_time, or hours on its own.',
        );
      }
      if (!isEndAfterStart(startTime, endTime)) {
        throw new BadRequestException(
          'end_time must be strictly after start_time',
        );
      }
      return {
        start_time: startTime,
        end_time: endTime,
        worked_minutes: calcWorkedMinutes(startTime, endTime),
      };
    }
    if (hours === undefined || hours === null) {
      throw new BadRequestException('Send start_time and end_time, or hours.');
    }
    const minutes = Math.round(Number(hours) * 60);
    if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 24 * 60) {
      throw new BadRequestException('hours must be more than 0 and at most 24');
    }
    return { start_time: null, end_time: null, worked_minutes: minutes };
  }

  private isAwaitingApproval(status: TimesheetSubmissionStatus) {
    return (
      status === TimesheetSubmissionStatus.SUBMITTED ||
      status === TimesheetSubmissionStatus.PENDING_APPROVAL
    );
  }

  /**
   * Checks for duplicate entries.
   * An optional excludeId skips the current record (used on update).
   */
  private async guardDuplicate(
    organizationId: string,
    userId: string,
    projectId: string,
    entryDate: string,
    startTime: string,
    excludeId?: string,
  ): Promise<void> {
    const isDuplicate = await this.timesheetRepository.findDuplicate(
      organizationId,
      userId,
      projectId,
      entryDate,
      startTime,
      excludeId,
    );

    if (isDuplicate) {
      throw new ConflictException(
        'A timesheet entry for this project, date, and start time already exists.',
      );
    }
  }

  /**
   * Loads an entry, verifies it exists, belongs to the org, and is owned by the user.
   */
  private async findOwnedEntryOrFail(entryId: string, user: LoggedInUser) {
    const entry = await this.timesheetRepository.findById(
      entryId,
      user.organizationId,
    );

    if (!entry) {
      throw new NotFoundException(`Timesheet entry "${entryId}" not found`);
    }

    if (entry.user_id !== user.userId) {
      throw new ForbiddenException(
        'You do not have permission to modify this timesheet entry',
      );
    }

    return entry;
  }

  // ─── Response Shaping ──────────────────────────────────────────────────────

  private toEntryResponse(
    entry: { id: string; submission_status: TimesheetSubmissionStatus },
    workedMinutes: number,
  ) {
    return {
      timesheet_id: entry.id,
      submission_status: entry.submission_status,
      worked_minutes: workedMinutes,
      worked_hours: formatMinutesToHours(workedMinutes),
    };
  }
}
