import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AnnouncementRepository } from '../repositories/announcement.repository';
import { CreateAnnouncementDto } from '../dto/create-announcement.dto';
import { UpdateAnnouncementDto } from '../dto/update-announcement.dto';
import { AdminAnnouncementQueryDto } from '../dto/admin-query.dto';
import {
  AnnouncementStatus,
  AnnouncementPublishType,
  AnnouncementTargetType,
} from '../enums/announcement.enum';
import { User } from '../../user/entities/user.entity';
import { Status } from '../../../common/enums';
import { SearchIndexingService } from '../../global-search/services/search-indexing.service';
import { AuditContextService } from '../../audit/services/audit-context.service';
import {
  AnnouncementNotificationService,
  AnnouncementRecipient,
} from './announcement-notification.service';
import type { Announcement } from '../entities/announcement.entity';
import type { AnnouncementTarget } from '../entities/announcement-target.entity';

const EDITABLE_STATUSES: AnnouncementStatus[] = [
  AnnouncementStatus.DRAFT,
  AnnouncementStatus.SCHEDULED,
];

@Injectable()
export class AnnouncementService {
  constructor(
    private readonly announcementRepository: AnnouncementRepository,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly searchIndexingService: SearchIndexingService,
    private readonly auditContext: AuditContextService,
    private readonly announcementNotificationService: AnnouncementNotificationService,
  ) {}

  async create(
    enterpriseId: string,
    orgId: string,
    userId: string,
    dto: CreateAnnouncementDto,
  ) {
    const isDraft = dto.save_as_draft === true;

    if (isDraft) {
      // A draft may be half-written; only check a date if one was given.
      if (dto.scheduled_at) this.parseScheduledAt(dto.scheduled_at, false);
    } else {
      this.assertHasDescription(dto.description_html);
      if (dto.publish_type === AnnouncementPublishType.SCHEDULED) {
        if (!dto.scheduled_at) {
          throw new BadRequestException(
            'scheduled_at is required when publish_type is SCHEDULED',
          );
        }
        this.parseScheduledAt(dto.scheduled_at, true);
      }
    }

    const status = isDraft
      ? AnnouncementStatus.DRAFT
      : dto.publish_type === AnnouncementPublishType.INSTANT
        ? AnnouncementStatus.PUBLISHED
        : AnnouncementStatus.SCHEDULED;

    const announcement = await this.announcementRepository.create(
      {
        enterprise_id: enterpriseId,
        organization_id: orgId,
        title: dto.title,
        description_html: dto.description_html ?? '',
        priority: dto.priority,
        ann_status: status,
        publish_type: dto.publish_type,
        scheduled_at: dto.scheduled_at ? new Date(dto.scheduled_at) : null,
        published_at:
          status === AnnouncementStatus.PUBLISHED ? new Date() : null,
        send_push: dto.send_push ?? true,
        send_email: dto.send_email ?? true,
        created_by: userId,
      },
      dto.audience,
      dto.attachments ?? [],
    );

    if (announcement.ann_status === AnnouncementStatus.PUBLISHED) {
      this.searchIndexingService.indexAnnouncement(
        announcement,
        enterpriseId,
        orgId,
      );
      await this.notifyPublishedAudience(announcement);
    }
    return { id: announcement.id, status: announcement.ann_status };
  }

  async findAll(
    enterpriseId: string,
    orgId: string,
    query: AdminAnnouncementQueryDto,
  ) {
    const [announcements, total] = await this.announcementRepository.findAll(
      enterpriseId,
      orgId,
      query,
    );

    const ids = announcements.map((a) => a.id);
    const readCounts = await this.announcementRepository.getReadCounts(ids);

    const creatorIds = [...new Set(announcements.map((a) => a.created_by))];
    const creators = creatorIds.length
      ? await this.userRepo.findByIds(creatorIds)
      : [];
    const creatorMap = new Map(
      creators.map((u) => [u.id, `${u.first_name} ${u.last_name}`.trim()]),
    );

    const items = announcements.map((a) => ({
      id: a.id,
      title: a.title,
      priority: a.priority,
      status: a.ann_status,
      publish_type: a.publish_type,
      scheduled_at: a.scheduled_at,
      published_at: a.published_at,
      created_by_name: creatorMap.get(a.created_by) ?? null,
      read_count: readCounts[a.id] ?? 0,
      created_at: a.created_at,
    }));

    return {
      items,
      pagination: {
        page: query.page ?? 1,
        limit: query.limit ?? 20,
        total,
      },
    };
  }

  async findOne(id: string, organizationId?: string) {
    const a = await this.announcementRepository.findById(id);
    if (!a || (organizationId && a.organization_id !== organizationId)) {
      throw new NotFoundException('Announcement not found');
    }

    const readCounts = await this.announcementRepository.getReadCounts([id]);
    const readCount = readCounts[id] ?? 0;

    const audience = this.buildAudienceResponse(a.targets);

    return {
      id: a.id,
      title: a.title,
      description_html: a.description_html,
      priority: a.priority,
      status: a.ann_status,
      publish_type: a.publish_type,
      scheduled_at: a.scheduled_at,
      published_at: a.published_at,
      archived_at: a.archived_at,
      send_push: a.send_push,
      send_email: a.send_email,
      audience,
      attachments: a.attachments,
      analytics: {
        read_count: readCount,
      },
      created_at: a.created_at,
      updated_at: a.updated_at,
    };
  }

  async update(
    id: string,
    userId: string,
    dto: UpdateAnnouncementDto,
    organizationId?: string,
  ) {
    const a = await this.announcementRepository.findById(id);
    if (!a || (organizationId && a.organization_id !== organizationId)) {
      throw new NotFoundException('Announcement not found');
    }

    this.auditContext.setPreValue(a as unknown as Record<string, unknown>);

    if (!EDITABLE_STATUSES.includes(a.ann_status)) {
      throw new ForbiddenException(
        `Announcement in status "${a.ann_status}" cannot be edited`,
      );
    }

    if (dto.scheduled_at) {
      this.parseScheduledAt(
        dto.scheduled_at,
        dto.publish_type === AnnouncementPublishType.SCHEDULED &&
          dto.save_as_draft !== true,
      );
    }

    const changes: any = {};
    if (dto.title !== undefined) changes.title = dto.title;
    if (dto.description_html !== undefined)
      changes.description_html = dto.description_html;
    if (dto.priority !== undefined) changes.priority = dto.priority;
    if (dto.publish_type !== undefined) changes.publish_type = dto.publish_type;
    if (dto.scheduled_at !== undefined)
      changes.scheduled_at = dto.scheduled_at
        ? new Date(dto.scheduled_at)
        : null;
    if (dto.send_push !== undefined) changes.send_push = dto.send_push;
    if (dto.send_email !== undefined) changes.send_email = dto.send_email;

    // save_as_draft moves a scheduled announcement back to draft; false takes
    // a draft out of draft (publish now or schedule, per publish_type).
    let publishNow = false;
    if (dto.save_as_draft === true) {
      changes.ann_status = AnnouncementStatus.DRAFT;
    } else if (
      dto.save_as_draft === false &&
      a.ann_status === AnnouncementStatus.DRAFT
    ) {
      this.assertHasDescription(dto.description_html ?? a.description_html);
      const publishType = dto.publish_type ?? a.publish_type;
      if (publishType === AnnouncementPublishType.SCHEDULED) {
        const when = dto.scheduled_at ?? a.scheduled_at?.toISOString();
        if (!when) {
          throw new BadRequestException(
            'scheduled_at is required when publish_type is SCHEDULED',
          );
        }
        this.parseScheduledAt(when, true);
        changes.ann_status = AnnouncementStatus.SCHEDULED;
      } else {
        changes.ann_status = AnnouncementStatus.PUBLISHED;
        changes.published_at = new Date();
        publishNow = true;
      }
    }

    const updated = await this.announcementRepository.update(
      a,
      changes,
      dto.audience,
      dto.attachments,
      userId,
    );

    if (publishNow) {
      this.searchIndexingService.indexAnnouncement(
        updated,
        updated.enterprise_id,
        updated.organization_id,
      );
      await this.notifyPublishedAudience(updated);
    }

    return { id: updated.id, status: updated.ann_status };
  }

  /** Parses scheduled_at; with requireFuture, it must be later than now. */
  private parseScheduledAt(value: string, requireFuture: boolean): Date {
    const scheduledAt = new Date(value);
    if (isNaN(scheduledAt.getTime())) {
      throw new BadRequestException('Invalid scheduled_at date');
    }
    if (requireFuture && scheduledAt <= new Date()) {
      throw new BadRequestException('scheduled_at must be a future date');
    }
    return scheduledAt;
  }

  private assertHasDescription(html?: string | null): void {
    if (!html || !html.trim()) {
      throw new BadRequestException(
        'description_html is required to publish an announcement',
      );
    }
  }

  async publish(id: string, userId: string, organizationId?: string) {
    const a = await this.announcementRepository.findById(id);
    if (!a || (organizationId && a.organization_id !== organizationId)) {
      throw new NotFoundException('Announcement not found');
    }

    if (a.ann_status === AnnouncementStatus.ARCHIVED) {
      throw new ForbiddenException(
        'Archived announcements cannot be published',
      );
    }
    if (a.ann_status === AnnouncementStatus.PUBLISHED) {
      return { id: a.id, status: a.ann_status };
    }
    this.assertHasDescription(a.description_html);

    await this.announcementRepository.update(a, {
      ann_status: AnnouncementStatus.PUBLISHED,
      published_at: new Date(),
      updated_by: userId,
    });

    this.searchIndexingService.indexAnnouncement(
      a,
      a.enterprise_id,
      a.organization_id,
    );
    await this.notifyPublishedAudience(a);
    return { id: a.id, status: AnnouncementStatus.PUBLISHED };
  }

  /** Publishes every SCHEDULED announcement whose scheduled_at has arrived. Returns how many. */
  async publishDueScheduled(): Promise<number> {
    const due = await this.announcementRepository.findDueScheduled();

    for (const a of due) {
      await this.announcementRepository.update(a, {
        ann_status: AnnouncementStatus.PUBLISHED,
        published_at: new Date(),
      });
      this.searchIndexingService.indexAnnouncement(
        a,
        a.enterprise_id,
        a.organization_id,
      );
      await this.notifyPublishedAudience(a);
    }

    return due.length;
  }

  async getReaders(id: string, organizationId?: string) {
    const announcement = await this.announcementRepository.findById(id);
    if (
      !announcement ||
      (organizationId && announcement.organization_id !== organizationId)
    ) {
      throw new NotFoundException('Announcement not found');
    }

    const reads = await this.announcementRepository.getReaders(id);
    const employeeIds = [...new Set(reads.map((r) => r.employee_id))];
    const employees = employeeIds.length
      ? await this.userRepo.findByIds(employeeIds)
      : [];
    const nameMap = new Map(
      employees.map((u) => [u.id, `${u.first_name} ${u.last_name}`.trim()]),
    );

    return reads.map((r) => ({
      employee_id: r.employee_id,
      name: nameMap.get(r.employee_id) ?? 'Unknown',
      viewed_at: r.viewed_at,
    }));
  }

  /** Resolves an announcement's audience (ALL / DEPARTMENT / LOCATION / EMPLOYEE) to concrete recipients. */
  private async resolveAudience(
    a: Announcement,
  ): Promise<AnnouncementRecipient[]> {
    const targets: AnnouncementTarget[] = a.targets ?? [];
    if (targets.length === 0) return [];

    const hasAll = targets.some(
      (t) => t.target_type === AnnouncementTargetType.ALL,
    );

    const qb = this.userRepo
      .createQueryBuilder('u')
      .leftJoin('u.user_profile', 'up')
      .where('u.organization_id = :orgId', { orgId: a.organization_id })
      .andWhere('u.enterprise_id = :enterpriseId', {
        enterpriseId: a.enterprise_id,
      })
      .andWhere('u.status = :status', { status: Status.ACTIVE })
      .andWhere('u.deleted_at IS NULL');

    if (!hasAll) {
      const departmentIds = targets
        .filter((t) => t.target_type === AnnouncementTargetType.DEPARTMENT)
        .map((t) => t.target_id!);
      const locationIds = targets
        .filter((t) => t.target_type === AnnouncementTargetType.LOCATION)
        .map((t) => t.target_id!);
      const employeeIds = targets
        .filter((t) => t.target_type === AnnouncementTargetType.EMPLOYEE)
        .map((t) => t.target_id!);

      const clauses: string[] = [];
      const params: Record<string, unknown> = {};
      if (departmentIds.length) {
        clauses.push('u.department_id IN (:...departmentIds)');
        params.departmentIds = departmentIds;
      }
      if (locationIds.length) {
        clauses.push('up.work_location IN (:...locationIds)');
        params.locationIds = locationIds;
      }
      if (employeeIds.length) {
        clauses.push('u.id IN (:...employeeIds)');
        params.employeeIds = employeeIds;
      }
      if (clauses.length === 0) return [];
      qb.andWhere(`(${clauses.join(' OR ')})`, params);
    }

    const users = await qb.select(['u.id', 'u.email']).getMany();
    return users.map((u) => ({ id: u.id, email: u.email }));
  }

  private async notifyPublishedAudience(a: Announcement): Promise<void> {
    const recipients = await this.resolveAudience(a);
    if (recipients.length === 0) return;
    await this.announcementNotificationService.notifyPublished(a, recipients);
  }

  async archive(id: string, userId: string, organizationId?: string) {
    const a = await this.announcementRepository.findById(id);
    if (!a || (organizationId && a.organization_id !== organizationId)) {
      throw new NotFoundException('Announcement not found');
    }

    if (a.ann_status !== AnnouncementStatus.PUBLISHED) {
      throw new ForbiddenException(
        'Only published announcements can be archived',
      );
    }

    await this.announcementRepository.update(a, {
      ann_status: AnnouncementStatus.ARCHIVED,
      archived_at: new Date(),
      updated_by: userId,
    });

    this.searchIndexingService.removeAnnouncement(a.id, a.enterprise_id);
    return { id: a.id, status: AnnouncementStatus.ARCHIVED };
  }

  async remove(id: string, userId: string, organizationId?: string) {
    const a = await this.announcementRepository.findById(id);
    if (!a || (organizationId && a.organization_id !== organizationId)) {
      throw new NotFoundException('Announcement not found');
    }

    if (a.ann_status !== AnnouncementStatus.DRAFT) {
      throw new ForbiddenException('Only draft announcements can be deleted');
    }

    this.auditContext.setPreValue(a as unknown as Record<string, unknown>);
    await this.announcementRepository.softDelete(a, userId);
    return { success: true };
  }

  private buildAudienceResponse(targets: any[]) {
    if (!targets || targets.length === 0) return { type: 'ALL' };

    const first = targets[0];
    if (first.target_type === 'ALL') return { type: 'ALL' };
    if (first.target_type === 'DEPARTMENT') {
      return {
        type: 'DEPARTMENT',
        department_ids: targets.map((t) => t.target_id),
      };
    }
    if (first.target_type === 'LOCATION') {
      return {
        type: 'LOCATION',
        location_ids: targets.map((t) => t.target_id),
      };
    }
    if (first.target_type === 'EMPLOYEE') {
      return {
        type: 'EMPLOYEE',
        employee_ids: targets.map((t) => t.target_id),
      };
    }
    return { type: 'ALL' };
  }
}
