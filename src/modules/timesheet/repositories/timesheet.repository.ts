import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { TimesheetEntry } from '../entities/timesheet-entry.entity';
import { ProjectTeam } from '../../project/entities/project-team.entity';

// ─── Interfaces ──────────────────────────────────────────────────────────────

export interface CalendarEntryRow {
  id: string;
  entry_date: string;
  /** Null for hours-only entries */
  start_time: string | null;
  end_time: string | null;
  worked_minutes: number;
  task_description: string;
  note: string | null;
  submission_status: string;
  project_id: string;
  project_name: string | null;
}

export interface AssignedProjectRow {
  project_id: string;
  project_name: string;
}

// ─── Repository ──────────────────────────────────────────────────────────────

@Injectable()
export class TimesheetRepository {
  constructor(
    @InjectRepository(TimesheetEntry)
    private readonly timesheetRepo: Repository<TimesheetEntry>,

    @InjectRepository(ProjectTeam)
    private readonly projectTeamRepo: Repository<ProjectTeam>,
  ) {}

  // ─── Writes ──────────────────────────────────────────────────────────────

  async create(data: Partial<TimesheetEntry>): Promise<TimesheetEntry> {
    return this.timesheetRepo.save(this.timesheetRepo.create(data));
  }

  async update(id: string, data: Partial<TimesheetEntry>): Promise<void> {
    await this.timesheetRepo.update(id, data);
  }

  /** One statement for many entries (bulk approve / reject). */
  async updateMany(
    ids: string[],
    data: Partial<TimesheetEntry>,
  ): Promise<void> {
    if (ids.length === 0) return;
    await this.timesheetRepo.update({ id: In(ids) }, data);
  }

  async softDelete(id: string, deletedBy: string): Promise<void> {
    await this.timesheetRepo.update(id, {
      is_deleted: true,
      deleted_at: new Date(),
      deleted_by: deletedBy,
    });
  }

  async findDraftsByIdsOrRange(
    organizationId: string,
    userId: string,
    options: { ids?: string[]; from_date?: string; to_date?: string },
  ): Promise<TimesheetEntry[]> {
    const qb = this.timesheetRepo
      .createQueryBuilder('t')
      .where('t.organization_id = :orgId', { orgId: organizationId })
      .andWhere('t.user_id = :userId', { userId })
      .andWhere('t.is_deleted = false')
      .andWhere('t.submission_status IN (:...statuses)', {
        statuses: ['DRAFT', 'REJECTED'],
      });

    if (options.ids?.length) {
      qb.andWhere('t.id IN (:...ids)', { ids: options.ids });
    }
    if (options.from_date) {
      qb.andWhere('t.entry_date >= :fromDate', { fromDate: options.from_date });
    }
    if (options.to_date) {
      qb.andWhere('t.entry_date <= :toDate', { toDate: options.to_date });
    }

    return qb.getMany();
  }

  // ─── Single Entry Lookups ────────────────────────────────────────────────

  async findById(
    id: string,
    organizationId: string,
  ): Promise<TimesheetEntry | null> {
    return this.timesheetRepo.findOne({
      where: { id, organization_id: organizationId, is_deleted: false },
    });
  }

  async findByIds(
    ids: string[],
    organizationId: string,
  ): Promise<TimesheetEntry[]> {
    if (ids.length === 0) return [];
    return this.timesheetRepo.find({
      where: {
        id: In(ids),
        organization_id: organizationId,
        is_deleted: false,
      },
    });
  }

  /**
   * Checks whether a conflicting entry already exists for the same
   * user + project + date + start_time combination.
   * An optional excludeId is passed during updates to ignore the current record.
   */
  async findDuplicate(
    organizationId: string,
    userId: string,
    projectId: string,
    entryDate: string,
    startTime: string,
    excludeId?: string,
  ): Promise<boolean> {
    const qb = this.timesheetRepo
      .createQueryBuilder('t')
      .select('t.id')
      .where('t.organization_id = :orgId', { orgId: organizationId })
      .andWhere('t.user_id = :userId', { userId })
      .andWhere('t.project_id = :projectId', { projectId })
      .andWhere('t.entry_date = :entryDate', { entryDate })
      .andWhere('t.start_time = :startTime', { startTime })
      .andWhere('t.is_deleted = false');

    if (excludeId) {
      qb.andWhere('t.id != :excludeId', { excludeId });
    }

    const count = await qb.getCount();
    return count > 0;
  }

  // ─── Project Assignment Validation ───────────────────────────────────────

  /**
   * Confirms the user is a member of the given project via project_team_mappings.
   * This is the single source of truth for project assignment checks.
   */
  async isUserAssignedToProject(
    userId: string,
    projectId: string,
    organizationId: string,
  ): Promise<boolean> {
    const count = await this.projectTeamRepo
      .createQueryBuilder('ptm')
      .innerJoin('ptm.project', 'p')
      .where('ptm.user_id = :userId', { userId })
      .andWhere('ptm.project_id = :projectId', { projectId })
      .andWhere('p.organization_id = :orgId', { orgId: organizationId })
      .getCount();

    return count > 0;
  }

  // ─── Calendar View ───────────────────────────────────────────────────────

  /**
   * Fetches all timesheet entries for a specific user and month.
   * Joins project name for calendar slot display.
   * Result is ordered by entry_date, then start_time for deterministic rendering.
   */
  async findForCalendar(
    organizationId: string,
    userId: string,
    year: number,
    month: number,
  ): Promise<CalendarEntryRow[]> {
    const raw = await this.timesheetRepo
      .createQueryBuilder('t')
      .select([
        't.id                AS id',
        't.entry_date        AS entry_date',
        't.start_time        AS start_time',
        't.end_time          AS end_time',
        't.worked_minutes    AS worked_minutes',
        't.task_description  AS task_description',
        't.note              AS note',
        't.submission_status AS submission_status',
        't.project_id        AS project_id',
        'p.name              AS project_name',
      ])
      .leftJoin('projects', 'p', 'p.id = t.project_id')
      .where('t.organization_id = :orgId', { orgId: organizationId })
      .andWhere('t.user_id = :userId', { userId })
      .andWhere('EXTRACT(YEAR  FROM t.entry_date::date) = :year', { year })
      .andWhere('EXTRACT(MONTH FROM t.entry_date::date) = :month', { month })
      .andWhere('t.is_deleted = false')
      .orderBy('t.entry_date', 'ASC')
      .addOrderBy('t.start_time', 'ASC')
      .getRawMany<CalendarEntryRow>();

    return raw;
  }

  // ─── Dashboard Aggregations ──────────────────────────────────────────────

  /**
   * Sums worked_minutes within a date range (used for weekly/monthly hours).
   */
  async sumWorkedMinutesInRange(
    organizationId: string,
    userId: string,
    fromDate: string,
    toDate: string,
  ): Promise<number> {
    const raw = await this.timesheetRepo
      .createQueryBuilder('t')
      .select('COALESCE(SUM(t.worked_minutes), 0)', 'total')
      .where('t.organization_id = :orgId', { orgId: organizationId })
      .andWhere('t.user_id = :userId', { userId })
      .andWhere('t.entry_date >= :fromDate', { fromDate })
      .andWhere('t.entry_date <= :toDate', { toDate })
      .andWhere('t.is_deleted = false')
      .getRawOne<{ total: string }>();

    return Number(raw?.total ?? 0);
  }

  /**
   * Counts the distinct projects assigned to the user via project_team_mappings.
   */
  async countAssignedProjects(
    organizationId: string,
    userId: string,
  ): Promise<number> {
    return this.projectTeamRepo
      .createQueryBuilder('ptm')
      .innerJoin('ptm.project', 'p')
      .where('ptm.user_id = :userId', { userId })
      .andWhere('p.organization_id = :orgId', { orgId: organizationId })
      .getCount();
  }

  /**
   * Returns the list of projects assigned to the user — used for the
   * dashboard project list and the form dropdown.
   */
  async findAssignedProjects(
    organizationId: string,
    userId: string,
  ): Promise<AssignedProjectRow[]> {
    const raw = await this.projectTeamRepo
      .createQueryBuilder('ptm')
      .select(['p.id   AS project_id', 'p.name AS project_name'])
      .innerJoin('ptm.project', 'p')
      .where('ptm.user_id = :userId', { userId })
      .andWhere('p.organization_id = :orgId', { orgId: organizationId })
      .orderBy('p.name', 'ASC')
      .getRawMany<AssignedProjectRow>();

    return raw;
  }

  async findForAdmin(
    organizationId: string,
    filters: {
      status?: string;
      userId?: string;
      projectId?: string;
      fromDate?: string;
      toDate?: string;
      page?: number;
      limit?: number;
    },
  ): Promise<{ items: any[]; total: number }> {
    const page = filters.page ?? 1;
    const limit = filters.limit ?? 20;

    const qb = this.timesheetRepo
      .createQueryBuilder('t')
      .leftJoin('t.project', 'p')
      .leftJoin('t.user', 'u')
      .select([
        't.id AS id',
        't.user_id AS user_id',
        't.project_id AS project_id',
        't.entry_date AS entry_date',
        't.start_time AS start_time',
        't.end_time AS end_time',
        't.worked_minutes AS worked_minutes',
        't.task_description AS task_description',
        't.note AS note',
        't.submission_status AS submission_status',
        'p.name AS project_name',
        'u.first_name AS user_first_name',
        'u.last_name AS user_last_name',
        'u.email AS user_email',
      ])
      .where('t.organization_id = :orgId', { orgId: organizationId })
      .andWhere('t.is_deleted = false');

    if (filters.status) {
      qb.andWhere('t.submission_status = :status', { status: filters.status });
    }
    if (filters.userId) {
      qb.andWhere('t.user_id = :userId', { userId: filters.userId });
    }
    if (filters.projectId) {
      qb.andWhere('t.project_id = :projectId', {
        projectId: filters.projectId,
      });
    }
    if (filters.fromDate) {
      qb.andWhere('t.entry_date >= :fromDate', { fromDate: filters.fromDate });
    }
    if (filters.toDate) {
      qb.andWhere('t.entry_date <= :toDate', { toDate: filters.toDate });
    }

    const total = await qb.getCount();
    const items = await qb
      .orderBy('t.entry_date', 'DESC')
      .addOrderBy('t.start_time', 'DESC')
      .offset((page - 1) * limit)
      .limit(limit)
      .getRawMany();

    return { items, total };
  }
}
