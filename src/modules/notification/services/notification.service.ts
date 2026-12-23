import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { Repository } from 'typeorm';

import { DEFAULT_JOB_OPTIONS, QUEUE_TOKENS } from '../../queue/queue.constants';
import { Status } from '../../../common/enums';
import { NotificationType } from '../../../common/enums/notification-type.enum';
import { NotificationEventType } from '../../../common/enums/notification-event-type.enum';
import { SendNotificationDto } from '../dto/send-notification.dto';
import { NotificationPreferenceRepository } from '../repositories/notification-preference.repository';
import { User } from '../../user/entities/user.entity';
import { UserRoleMap } from '../../rbac/entities/user-role-map.entity';

type RecipientMap = Map<string, { email?: string; organizationId: string }>;

interface AdminNotice {
  organizationId: string;
  title: string;
  message: string;
  event_type?: string;
  metadata?: Record<string, any>;
  excludeUserIds?: string[];
}

/** Work a fan-out job does in the background instead of inside the request. */
export type NotificationFanoutJob =
  | { kind: 'ORG_ADMINS'; args: AdminNotice }
  | { kind: 'MANAGER_AND_ADMINS'; args: AdminNotice & { employeeId: string } };

/** Jobs added to Redis per round trip when fanning out. */
const FANOUT_BULK_SIZE = 200;

interface ResolvedUserTarget {
  id: string;
  email: string;
  organizationId: string | null;
  name: string;
  reportsToId: string | null;
}

@Injectable()
export class NotificationService {
  private readonly logger = new Logger(NotificationService.name);

  constructor(
    @Inject(QUEUE_TOKENS.EMAIL) private readonly emailQueue: Queue,
    @Inject(QUEUE_TOKENS.IN_APP) private readonly inAppQueue: Queue,
    @Inject(QUEUE_TOKENS.PUSH) private readonly pushQueue: Queue,
    private readonly preferenceRepository: NotificationPreferenceRepository,
    @Optional()
    @InjectRepository(User)
    private readonly userRepo?: Repository<User>,
    @Optional()
    @InjectRepository(UserRoleMap)
    private readonly userRoleMapRepo?: Repository<UserRoleMap>,
    @Optional()
    private readonly configService?: ConfigService,
    @Optional()
    @Inject(QUEUE_TOKENS.FANOUT)
    private readonly fanoutQueue?: Queue,
  ) {}

  getFrontendUrl(): string {
    return (
      this.configService?.get<string>('billing.FRONTEND_URL') ||
      this.configService?.get<string>('FRONTEND_URL') ||
      'http://localhost:5173'
    ).replace(/\/+$/, '');
  }

  /**
   * Enqueues a notification job for async processing by the appropriate worker.
   * Checks user preferences before enqueuing — silently skips disabled channels.
   * Resolves target_email and organization_id from user_id when omitted.
   * Auth OTPs always bypass the preference gate.
   */
  async send(dto: SendNotificationDto): Promise<void> {
    this.logger.log(
      `Enqueuing notification type: ${dto.type} for user: ${dto.user_id}`,
    );

    // Preference gate — skip if user has disabled this event/channel combination
    const eventType =
      dto.event_type ?? (dto.metadata?.event_type as string | undefined);
    if (
      eventType &&
      eventType !== (NotificationEventType.AUTH_OTP as string) &&
      dto.user_id
    ) {
      const pref = await this.preferenceRepository.findPreference(
        dto.user_id,
        dto.type,
        eventType,
      );
      if (pref && !pref.enabled) {
        this.logger.debug(
          `Skipping ${dto.type} for user ${dto.user_id}: event_type=${eventType} is disabled`,
        );
        return;
      }
    }

    let payload = dto;
    if (
      dto.user_id &&
      (!dto.organization_id ||
        (dto.type === NotificationType.EMAIL && !dto.target_email))
    ) {
      const resolved = await this.resolveUserTarget(dto.user_id);
      if (resolved) {
        payload = {
          ...dto,
          target_email: dto.target_email || resolved.email || undefined,
          organization_id:
            dto.organization_id || resolved.organizationId || undefined,
        };
      }
    }

    switch (payload.type) {
      case NotificationType.EMAIL:
        if (!payload.target_email) {
          this.logger.warn(
            `Skipping EMAIL notification "${payload.title}": missing target_email (user_id=${payload.user_id ?? '-'})`,
          );
          return;
        }
        await this.emailQueue.add('send', payload, DEFAULT_JOB_OPTIONS);
        break;

      case NotificationType.IN_APP:
        await this.inAppQueue.add('send', payload, DEFAULT_JOB_OPTIONS);
        break;

      case NotificationType.PUSH:
        await this.pushQueue.add('send', payload, DEFAULT_JOB_OPTIONS);
        break;

      default: {
        const unknownType = String(payload.type);
        this.logger.error(`Unknown notification type: ${unknownType}`);
        throw new Error(`Unsupported Notification Type: ${unknownType}`);
      }
    }
  }

  /**
   * Enqueues jobs to IN_APP, PUSH, and EMAIL concurrently, applying user
   * preferences per channel and auto-resolving target_email / organization_id
   * from user_id when omitted.
   */
  async broadcastAllChannels(
    dto: Omit<SendNotificationDto, 'type'>,
  ): Promise<void> {
    this.logger.log(`Broadcasting to all channels for user: ${dto.user_id}`);

    let enriched = { ...dto };
    if (
      enriched.user_id &&
      (!enriched.target_email || !enriched.organization_id)
    ) {
      const resolved = await this.resolveUserTarget(enriched.user_id);
      if (resolved) {
        enriched = {
          ...enriched,
          target_email: enriched.target_email || resolved.email || undefined,
          organization_id:
            enriched.organization_id || resolved.organizationId || undefined,
        };
      }
    }

    const jobs: Promise<void>[] = [
      this.send({ ...enriched, type: NotificationType.IN_APP }),
      this.send({ ...enriched, type: NotificationType.PUSH }),
    ];

    if (enriched.target_email) {
      jobs.push(this.send({ ...enriched, type: NotificationType.EMAIL }));
    }

    await Promise.allSettled(jobs);
  }

  /**
   * Broadcasts a notification to all active org ADMIN-app users (excluding optional IDs).
   */
  /**
   * Notifies every active ADMIN-app user of the organisation. The recipient
   * lookup, preference checks and per-channel jobs run in a background
   * fan-out job, so the request only enqueues one job.
   */
  async notifyOrgAdmins(args: AdminNotice): Promise<void> {
    await this.enqueueFanout({ kind: 'ORG_ADMINS', args });
  }

  /**
   * Notifies the employee's reporting manager (reports_to_id) and the org's
   * ADMIN-app users, once per person, from a background fan-out job.
   */
  async notifyManagerAndOrgAdmins(
    args: AdminNotice & { employeeId: string },
  ): Promise<void> {
    await this.enqueueFanout({ kind: 'MANAGER_AND_ADMINS', args });
  }

  private async enqueueFanout(job: NotificationFanoutJob): Promise<void> {
    if (this.fanoutQueue) {
      try {
        await this.fanoutQueue.add(job.kind, job, DEFAULT_JOB_OPTIONS);
        return;
      } catch (err) {
        this.logger.warn(
          `Fan-out enqueue failed, sending inline: ${(err as Error).message}`,
        );
      }
    }
    await this.runFanout(job);
  }

  /** Called by FanoutWorker (or inline when the queue is unavailable). */
  async runFanout(job: NotificationFanoutJob): Promise<void> {
    try {
      const { args } = job;
      const excluded = new Set(
        args.excludeUserIds ??
          (job.kind === 'MANAGER_AND_ADMINS' ? [job.args.employeeId] : []),
      );
      const recipients = await this.collectAdminRecipients(
        args.organizationId,
        excluded,
      );

      if (job.kind === 'MANAGER_AND_ADMINS') {
        const employee = await this.resolveUserTarget(job.args.employeeId);
        if (employee?.reportsToId && !excluded.has(employee.reportsToId)) {
          const manager = await this.resolveUserTarget(employee.reportsToId);
          if (
            manager &&
            (!manager.organizationId ||
              manager.organizationId === args.organizationId) &&
            !recipients.has(manager.id)
          ) {
            recipients.set(manager.id, {
              email: manager.email,
              organizationId: args.organizationId,
            });
          }
        }
      }

      await this.broadcastToRecipientMap(recipients, args);
    } catch (err) {
      this.logger.warn(
        `Notification fan-out ${job.kind} failed (non-fatal): ${(err as Error).message}`,
      );
    }
  }

  private async collectAdminRecipients(
    organizationId: string,
    excluded: Set<string>,
  ): Promise<RecipientMap> {
    const recipients: RecipientMap = new Map();
    if (!this.userRoleMapRepo) return recipients;

    const adminRows = await this.userRoleMapRepo
      .createQueryBuilder('urm')
      .innerJoin('urm.role', 'role')
      .innerJoin('role.app', 'app')
      .innerJoin('urm.user', 'u')
      .select('u.id', 'userId')
      .addSelect('u.email', 'email')
      .where('urm.organization_id = :organizationId', { organizationId })
      .andWhere('role.status = :status', { status: Status.ACTIVE })
      .andWhere('u.status = :status', { status: Status.ACTIVE })
      .andWhere('app.name = :appName', { appName: 'ADMIN' })
      .getRawMany<{ userId: string; email: string }>();

    for (const row of adminRows) {
      if (!row.userId || excluded.has(row.userId)) continue;
      if (!recipients.has(row.userId)) {
        recipients.set(row.userId, {
          email: row.email || undefined,
          organizationId,
        });
      }
    }

    return recipients;
  }

  /**
   * Sends to many recipients on every channel: one preference query for all
   * of them, then jobs added to each channel queue in bulk.
   */
  private async broadcastToRecipientMap(
    recipients: RecipientMap,
    args: {
      title: string;
      message: string;
      event_type?: string;
      metadata?: Record<string, any>;
    },
  ): Promise<void> {
    if (!recipients.size) return;
    const eventType = args.event_type ?? (args.metadata?.event_type as string);
    const disabled = eventType
      ? await this.preferenceRepository.findDisabled(
          [...recipients.keys()],
          eventType,
        )
      : new Set<string>();

    const byChannel = new Map<NotificationType, SendNotificationDto[]>([
      [NotificationType.IN_APP, []],
      [NotificationType.PUSH, []],
      [NotificationType.EMAIL, []],
    ]);
    for (const [userId, info] of recipients) {
      for (const [channel, list] of byChannel) {
        if (disabled.has(`${userId}:${channel}`)) continue;
        if (channel === NotificationType.EMAIL && !info.email) continue;
        list.push({
          type: channel,
          user_id: userId,
          target_email: info.email,
          organization_id: info.organizationId,
          title: args.title,
          message: args.message,
          event_type: args.event_type,
          metadata: args.metadata,
        } as SendNotificationDto);
      }
    }

    const queueFor: Record<string, Queue> = {
      [NotificationType.IN_APP]: this.inAppQueue,
      [NotificationType.PUSH]: this.pushQueue,
      [NotificationType.EMAIL]: this.emailQueue,
    };
    await Promise.allSettled(
      [...byChannel].flatMap(([channel, list]) => {
        const batches: Promise<unknown>[] = [];
        for (let i = 0; i < list.length; i += FANOUT_BULK_SIZE) {
          batches.push(
            queueFor[channel].addBulk(
              list.slice(i, i + FANOUT_BULK_SIZE).map((data) => ({
                name: 'send',
                data,
                opts: DEFAULT_JOB_OPTIONS,
              })),
            ),
          );
        }
        return batches;
      }),
    );
  }

  async resolveUserInfo(userId: string): Promise<ResolvedUserTarget | null> {
    return this.resolveUserTarget(userId);
  }

  private async resolveUserTarget(
    userId: string,
  ): Promise<ResolvedUserTarget | null> {
    if (!this.userRepo || !userId) return null;
    try {
      const user = await this.userRepo.findOne({
        where: { id: userId, status: Status.ACTIVE },
        select: [
          'id',
          'email',
          'organization_id',
          'first_name',
          'last_name',
          'reports_to_id',
        ],
      });
      if (!user) return null;
      return {
        id: user.id,
        email: user.email,
        organizationId: user.organization_id ?? null,
        name:
          [user.first_name, user.last_name].filter(Boolean).join(' ').trim() ||
          user.email,
        reportsToId: user.reports_to_id ?? null,
      };
    } catch {
      return null;
    }
  }
}
