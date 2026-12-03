import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Repository } from 'typeorm';
import { AttendanceSession } from '../entities/attendance-session.entity';

@Injectable()
export class AttendanceSessionRepository {
  constructor(
    @InjectRepository(AttendanceSession)
    private readonly repo: Repository<AttendanceSession>,
  ) {}

  async create(data: Partial<AttendanceSession>): Promise<AttendanceSession> {
    return this.repo.save(this.repo.create(data));
  }

  async update(id: string, data: Partial<AttendanceSession>): Promise<void> {
    await this.repo.update(id, data);
  }

  /**
   * Atomically claims an open session (WHERE id = :id AND check_out_at IS NULL).
   * Prevents concurrent manual checkout and auto-checkout cron double-processing.
   */
  async claimOpenSessionCheckout(
    id: string,
    data: Partial<AttendanceSession>,
  ): Promise<boolean> {
    const result = await this.repo.update(
      { id, check_out_at: IsNull() },
      data,
    );
    return (result.affected ?? 0) > 0;
  }

  async findOpenSession(
    organizationId: string,
    employeeId: string,
  ): Promise<AttendanceSession | null> {
    return this.repo.findOne({
      where: {
        organization_id: organizationId,
        employee_id: employeeId,
        check_out_at: IsNull(),
      },
      order: { check_in_at: 'DESC' },
    });
  }

  async findByRecord(recordId: string): Promise<AttendanceSession[]> {
    return this.repo.find({
      where: { attendance_record_id: recordId },
      order: { check_in_at: 'ASC' },
    });
  }

  async findByRecords(recordIds: string[]): Promise<AttendanceSession[]> {
    if (!recordIds.length) return [];
    return this.repo.find({
      where: { attendance_record_id: In(recordIds) },
      order: { check_in_at: 'ASC' },
    });
  }

  async deleteByRecord(recordId: string): Promise<void> {
    await this.repo.delete({ attendance_record_id: recordId });
  }
}
