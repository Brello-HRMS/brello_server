import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { Status } from '../../../common/enums';
import { WorkSprint } from '../entities/work-sprint.entity';
import { WorkSprintSnapshot } from '../entities/work-sprint-snapshot.entity';
import { WorkTask } from '../entities/work-task.entity';
import { WorkWorkflowStatus } from '../entities/work-workflow-status.entity';
import { RunOnce } from '../../../common/cron/run-once.decorator';

export interface SprintScope {
  total_points: number;
  remaining_points: number;
  total_tasks: number;
  remaining_tasks: number;
}

export interface BurndownPoint {
  /** ISO calendar day (UTC) */
  date: string;
  /** Short label, D1…Dn */
  day: string;
  ideal: number;
  /** Remaining points; null for future days and days before tracking began */
  actual: number | null;
}

export interface SprintBurndown {
  sprint: Pick<
    WorkSprint,
    'id' | 'name' | 'start_date' | 'end_date' | 'sprint_status'
  > | null;
  /** First day with recorded data, or null when nothing has been recorded */
  tracked_since: string | null;
  points: BurndownPoint[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Longest span the chart shows; older days are dropped */
const MAX_DAYS = 120;

export const utcToday = () => new Date().toISOString().slice(0, 10);

const addDays = (isoDate: string, days: number) =>
  new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);

const daysBetween = (from: string, to: string) =>
  Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS,
  );

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Records a sprint's remaining scope once a day so the burndown shows what
 * really happened. A snapshot is written when a sprint starts, every night for
 * active sprints, and when a sprint completes (before unfinished work rolls
 * back to the backlog). Today's point is always measured live.
 */
@Injectable()
export class WorkBurndownService {
  private readonly logger = new Logger(WorkBurndownService.name);

  constructor(
    @InjectRepository(WorkSprintSnapshot)
    private readonly snapshotRepo: Repository<WorkSprintSnapshot>,
    @InjectRepository(WorkSprint)
    private readonly sprintRepo: Repository<WorkSprint>,
    @InjectRepository(WorkTask)
    private readonly taskRepo: Repository<WorkTask>,
    @InjectRepository(WorkWorkflowStatus)
    private readonly statusRepo: Repository<WorkWorkflowStatus>,
  ) {}

  /** Current scope of a sprint: top-level tasks only, unpointed tasks count as 1 */
  async measureSprint(sprint: WorkSprint): Promise<SprintScope> {
    const [statuses, tasks] = await Promise.all([
      this.statusRepo.find({
        where: {
          project_id: sprint.project_id,
          organization_id: sprint.organization_id,
          status: Status.ACTIVE,
        },
      }),
      this.taskRepo.find({
        where: {
          sprint_id: sprint.id,
          organization_id: sprint.organization_id,
          status: Status.ACTIVE,
          parent_task_id: IsNull(),
        },
      }),
    ]);
    const doneIds = new Set(
      statuses.filter((s) => s.category === 'DONE').map((s) => s.id),
    );
    const scope: SprintScope = {
      total_points: 0,
      remaining_points: 0,
      total_tasks: 0,
      remaining_tasks: 0,
    };
    for (const task of tasks) {
      const points = task.story_points ?? 1;
      scope.total_points += points;
      scope.total_tasks += 1;
      if (!doneIds.has(task.status_id)) {
        scope.remaining_points += points;
        scope.remaining_tasks += 1;
      }
    }
    return scope;
  }

  /** Writes (or overwrites) the sprint's snapshot for the given day */
  async recordSnapshot(sprint: WorkSprint, date = utcToday()) {
    const scope = await this.measureSprint(sprint);
    const existing = await this.snapshotRepo.findOne({
      where: { sprint_id: sprint.id, snapshot_date: date },
    });
    const row =
      existing ??
      this.snapshotRepo.create({
        sprint_id: sprint.id,
        project_id: sprint.project_id,
        snapshot_date: date,
        organization_id: sprint.organization_id,
        enterprise_id: sprint.enterprise_id,
        status: Status.ACTIVE,
      });
    Object.assign(row, scope);
    return this.snapshotRepo.save(row);
  }

  /** Same as recordSnapshot, but logs failures instead of throwing */
  async safeRecordSnapshot(sprint: WorkSprint, date?: string) {
    try {
      await this.recordSnapshot(sprint, date);
    } catch (err) {
      this.logger.warn(
        `Burndown snapshot for sprint ${sprint.id} failed: ${(err as Error).message}`,
      );
    }
  }

  /** Nightly end-of-day snapshot of every active sprint */
  @Cron('55 23 * * *', { name: 'work-sprint-snapshots', timeZone: 'UTC' })
  @RunOnce('WorkBurndownService.snapshotActiveSprints')
  async snapshotActiveSprints() {
    const sprints = await this.sprintRepo.find({
      where: { sprint_status: 'ACTIVE', status: Status.ACTIVE },
    });
    for (const sprint of sprints) {
      await this.safeRecordSnapshot(sprint);
    }
    if (sprints.length > 0) {
      this.logger.log(`Recorded burndown for ${sprints.length} sprint(s)`);
    }
  }

  /**
   * Burndown for the project's active sprint, or its most recently completed
   * one. Days without a snapshot carry the last recorded value forward
   * (nothing was recorded because nothing ran, not because work changed only
   * then); days before the first snapshot have no value.
   */
  async getBurndown(
    organizationId: string,
    sprints: WorkSprint[],
    today = utcToday(),
  ): Promise<SprintBurndown> {
    const sprint =
      sprints.find((s) => s.sprint_status === 'ACTIVE') ??
      sprints
        .filter((s) => s.sprint_status === 'COMPLETED')
        .sort(
          (a, b) =>
            new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime(),
        )[0];
    if (!sprint) return { sprint: null, tracked_since: null, points: [] };

    const isActive = sprint.sprint_status === 'ACTIVE';
    const snapshots = await this.snapshotRepo.find({
      where: {
        sprint_id: sprint.id,
        organization_id: organizationId,
        status: Status.ACTIVE,
      },
      order: { snapshot_date: 'ASC' },
    });
    const byDate = new Map<string, SprintScope>(
      snapshots.map((s) => [s.snapshot_date, s]),
    );
    if (isActive) byDate.set(today, await this.measureSprint(sprint));

    const recorded = [...byDate.keys()].sort();
    const firstRecorded = recorded[0] ?? null;
    const lastRecorded = recorded[recorded.length - 1] ?? null;

    let start = sprint.start_date ?? firstRecorded ?? today;
    let end = sprint.end_date ?? (isActive ? today : (lastRecorded ?? start));
    // Keep the line going for an overdue sprint, or one with late snapshots
    const latestData = isActive ? today : lastRecorded;
    if (latestData && latestData > end) end = latestData;
    if (end < start) end = start;
    if (daysBetween(start, end) >= MAX_DAYS)
      start = addDays(end, -(MAX_DAYS - 1));

    const dayCount = daysBetween(start, end) + 1;
    const dates = Array.from({ length: dayCount }, (_, i) => addDays(start, i));

    // The ideal line falls from the starting scope to zero on the planned end day
    const baseline =
      byDate.get(start)?.total_points ??
      (firstRecorded ? byDate.get(firstRecorded)!.total_points : 0);
    const plannedEnd =
      sprint.end_date && sprint.end_date >= start ? sprint.end_date : end;
    const idealSpan = Math.max(1, daysBetween(start, plannedEnd));

    let carried: number | null = null;
    // Seed the carry with the last snapshot before the visible window
    for (const d of recorded) {
      if (d < start) carried = byDate.get(d)!.remaining_points;
    }

    const points = dates.map((date, i) => {
      const snap = byDate.get(date);
      if (snap) carried = snap.remaining_points;
      const isFuture = isActive && date > today;
      return {
        date,
        day: `D${i + 1}`,
        ideal: round1(Math.max(0, baseline * (1 - i / idealSpan))),
        actual: isFuture ? null : carried,
      };
    });

    return {
      sprint: {
        id: sprint.id,
        name: sprint.name,
        start_date: sprint.start_date,
        end_date: sprint.end_date,
        sprint_status: sprint.sprint_status,
      },
      tracked_since: firstRecorded,
      points,
    };
  }
}
