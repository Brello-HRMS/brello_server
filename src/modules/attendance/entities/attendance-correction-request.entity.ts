import { Entity, Column, Index, ManyToOne, JoinColumn } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { AttendanceRecord } from './attendance-record.entity';
import { AttendanceSession } from './attendance-session.entity';
import { CorrectionStatus } from '../enums/correction-status.enum';
import { CorrectionType } from '../enums/correction-type.enum';

/**
 * An employee's request to fix their attendance for a day.
 *
 * - AUTO_CHECKOUT: dispute of an auto-closed session — they assert the real
 *   checkout time (session + record always set).
 * - MISSED_CHECK_IN / MISSED_CHECK_OUT / WRONG_TIME / ABSENT: "fix this day"
 *   for any past day. The record may not exist yet (absent day), so record and
 *   session ids are nullable; `attendance_date` always identifies the day.
 *
 * HR approves (record/session rewritten and status recomputed) or rejects.
 */
@Entity('attendance_correction_requests')
@Index(['organization_id', 'approval_status'], {
  where: '"is_deleted" = false',
})
@Index(['attendance_session_id'], {
  unique: true,
  where: '"is_deleted" = false',
})
@Index('IDX_attendance_corrections_employee_date', [
  'organization_id',
  'employee_id',
  'attendance_date',
])
export class AttendanceCorrectionRequest extends BaseEntity {
  @Column({
    type: 'varchar',
    length: 30,
    default: CorrectionType.AUTO_CHECKOUT,
  })
  correction_type: CorrectionType;

  /** The day being corrected (YYYY-MM-DD). */
  @Column({ type: 'date', nullable: true })
  attendance_date: string | null;

  @Column({ type: 'uuid', nullable: true })
  attendance_record_id: string | null;

  @ManyToOne(() => AttendanceRecord, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'attendance_record_id' })
  attendance_record: AttendanceRecord;

  @Column({ type: 'uuid', nullable: true })
  attendance_session_id: string | null;

  @ManyToOne(() => AttendanceSession, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'attendance_session_id' })
  attendance_session: AttendanceSession;

  @Column({ type: 'uuid' })
  employee_id: string;

  // What the employee claims actually happened.
  @Column({ type: 'timestamptz', nullable: true })
  requested_check_in_at: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  requested_check_out_at: Date | null;

  @Column({ type: 'text' })
  employee_reason: string;

  // Snapshot of what the system auto-closed with, at time of request
  // (AUTO_CHECKOUT only).
  @Column({ type: 'timestamptz', nullable: true })
  auto_checkout_at: Date | null;

  @Column({ type: 'int', default: 0 })
  auto_worked_minutes: number;

  // Snapshot of the day as recorded when the request was raised (day fixes).
  @Column({ type: 'timestamptz', nullable: true })
  original_check_in_at: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  original_check_out_at: Date | null;

  @Column({ type: 'varchar', length: 30, nullable: true })
  original_status: string | null;

  // Approval workflow.
  @Column({
    type: 'enum',
    enum: CorrectionStatus,
    default: CorrectionStatus.PENDING,
  })
  approval_status: CorrectionStatus;

  @Column({ type: 'uuid', nullable: true })
  reviewed_by: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  reviewed_at: Date | null;

  @Column({ type: 'text', nullable: true })
  reviewer_notes: string | null;

  @Column({ type: 'boolean', default: false })
  is_deleted: boolean;
}
