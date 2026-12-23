import { Entity, Column, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { NotificationType } from '../../../common/enums/notification-type.enum';

@Entity('notifications')
@Index('IDX_notifications_user_feed', [
  'user_id',
  'type',
  'status',
  'created_at',
])
@Index('IDX_notifications_user_unread', ['user_id'], {
  where: '"is_read" = false',
})
export class Notification extends BaseEntity {
  @Column({ name: 'user_id', type: 'uuid' })
  user_id: string;

  @Column({ name: 'title', type: 'varchar', length: 255 })
  title: string;

  @Column({ name: 'message', type: 'text' })
  message: string;

  @Column({
    name: 'type',
    type: 'enum',
    enum: NotificationType,
    default: NotificationType.IN_APP,
  })
  type: NotificationType;

  @Column({ name: 'is_read', type: 'boolean', default: false })
  is_read: boolean;

  @Column({ name: 'read_at', type: 'timestamp', nullable: true })
  read_at: Date;

  @Column({ name: 'metadata', type: 'jsonb', nullable: true })
  metadata: Record<string, any>;
}
