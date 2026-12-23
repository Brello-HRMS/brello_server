import { Injectable } from '@nestjs/common';
import { DataSource, Repository } from 'typeorm';
import { Notification } from '../entities/notification.entity';
import { Status } from '../../../common/enums/status.enum';

/** Default and maximum page size for in-app notification lists. */
export const NOTIFICATION_PAGE_DEFAULT = 100;
export const NOTIFICATION_PAGE_MAX = 200;

export interface NotificationPage {
  limit?: number;
  /** Only notifications created strictly before this time (keyset cursor). */
  before?: Date;
}

function pageLimit(limit?: number): number {
  if (!limit || !Number.isFinite(limit) || limit < 1) {
    return NOTIFICATION_PAGE_DEFAULT;
  }
  return Math.min(Math.floor(limit), NOTIFICATION_PAGE_MAX);
}

@Injectable()
export class NotificationRepository extends Repository<Notification> {
  constructor(private dataSource: DataSource) {
    super(Notification, dataSource.createEntityManager());
  }

  // Find all active unread in-app notifications for a user
  async findUnreadInApp(
    userId: string,
    page: NotificationPage = {},
  ): Promise<Notification[]> {
    const qb = this.createQueryBuilder('notification')
      .where('notification.user_id = :userId', { userId })
      .andWhere('notification.type = :type', { type: 'IN_APP' })
      .andWhere('notification.is_read = :isRead', { isRead: false })
      .andWhere('notification.status = :status', { status: Status.ACTIVE })
      .orderBy('notification.created_at', 'DESC')
      .take(pageLimit(page.limit));
    if (page.before && !Number.isNaN(page.before.getTime())) {
      qb.andWhere('notification.created_at < :before', { before: page.before });
    }
    return qb.getMany();
  }

  // Find all active in-app notifications for a user
  async findAllInApp(
    userId: string,
    page: NotificationPage = {},
  ): Promise<Notification[]> {
    const qb = this.createQueryBuilder('notification')
      .where('notification.user_id = :userId', { userId })
      .andWhere('notification.type = :type', { type: 'IN_APP' })
      .andWhere('notification.status = :status', { status: Status.ACTIVE })
      .orderBy('notification.created_at', 'DESC')
      .take(pageLimit(page.limit));
    if (page.before && !Number.isNaN(page.before.getTime())) {
      qb.andWhere('notification.created_at < :before', { before: page.before });
    }
    return qb.getMany();
  }

  // Count unread active in-app notifications for a user
  async countUnreadInApp(userId: string): Promise<number> {
    return this.createQueryBuilder('notification')
      .where('notification.user_id = :userId', { userId })
      .andWhere('notification.type = :type', { type: 'IN_APP' })
      .andWhere('notification.is_read = :isRead', { isRead: false })
      .andWhere('notification.status = :status', { status: Status.ACTIVE })
      .getCount();
  }
}
