import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AttendanceCorrectionRequest } from '../entities/attendance-correction-request.entity';
import { CorrectionStatus } from '../enums/correction-status.enum';
import { CorrectionListQueryDto } from '../dto/correction-request.dto';

/** Admin list row: the request plus who raised it and which day it is for. */
export type AdminCorrectionRow = AttendanceCorrectionRequest & {
  employee_name: string;
  employee_code: string | null;
  attendance_date: string | null;
};

@Injectable()
export class AttendanceCorrectionRequestRepository {
  constructor(
    @InjectRepository(AttendanceCorrectionRequest)
    private readonly repo: Repository<AttendanceCorrectionRequest>,
  ) {}

  async create(
    data: Partial<AttendanceCorrectionRequest>,
  ): Promise<AttendanceCorrectionRequest> {
    return this.repo.save(this.repo.create(data));
  }

  async findById(
    id: string,
    organizationId: string,
  ): Promise<AttendanceCorrectionRequest | null> {
    return this.repo.findOne({
      where: { id, organization_id: organizationId, is_deleted: false },
    });
  }

  /** An open (PENDING) request for a session, if any — enforces one-at-a-time. */
  async findPendingBySession(
    sessionId: string,
  ): Promise<AttendanceCorrectionRequest | null> {
    return this.repo.findOne({
      where: {
        attendance_session_id: sessionId,
        approval_status: CorrectionStatus.PENDING,
        is_deleted: false,
      },
    });
  }

  /** An open (PENDING) request of any kind for an employee's day. */
  async findPendingForDay(
    organizationId: string,
    employeeId: string,
    date: string,
    recordId?: string | null,
  ): Promise<AttendanceCorrectionRequest | null> {
    const qb = this.repo
      .createQueryBuilder('cr')
      .where('cr.organization_id = :organizationId', { organizationId })
      .andWhere('cr.employee_id = :employeeId', { employeeId })
      .andWhere('cr.approval_status = :status', {
        status: CorrectionStatus.PENDING,
      })
      .andWhere('cr.is_deleted = false');
    if (recordId) {
      qb.andWhere(
        '(cr.attendance_date = :date OR cr.attendance_record_id = :recordId)',
        { date, recordId },
      );
    } else {
      qb.andWhere('cr.attendance_date = :date', { date });
    }
    return qb.getOne();
  }

  async update(
    id: string,
    data: Partial<AttendanceCorrectionRequest>,
  ): Promise<void> {
    await this.repo.update(id, data);
  }

  async list(
    organizationId: string,
    query: CorrectionListQueryDto,
    employeeIdScope?: string,
  ): Promise<{ data: AttendanceCorrectionRequest[]; total: number }> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const qb = this.repo
      .createQueryBuilder('cr')
      .where('cr.organization_id = :organizationId', { organizationId })
      .andWhere('cr.is_deleted = false');

    if (employeeIdScope) {
      qb.andWhere('cr.employee_id = :scope', { scope: employeeIdScope });
    } else if (query.employee_id) {
      qb.andWhere('cr.employee_id = :empId', { empId: query.employee_id });
    }
    if (query.approval_status) {
      qb.andWhere('cr.approval_status = :status', {
        status: query.approval_status,
      });
    }
    if (query.from_date) {
      qb.andWhere('cr.created_at >= :from', { from: query.from_date });
    }
    if (query.to_date) {
      qb.andWhere('cr.created_at <= :to', { to: query.to_date });
    }

    qb.orderBy('cr.created_at', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    const [data, total] = await qb.getManyAndCount();
    return { data, total };
  }

  /**
   * Same filters as {@link list}, enriched with the employee's name/code and
   * the attendance date so reviewers can tell requests apart.
   */
  async listAdmin(
    organizationId: string,
    query: CorrectionListQueryDto,
  ): Promise<{ data: AdminCorrectionRow[]; total: number }> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const qb = this.repo
      .createQueryBuilder('cr')
      .leftJoin('attendance_records', 'r', 'r.id = cr.attendance_record_id')
      .leftJoin('users', 'u', 'u.id = cr.employee_id')
      .where('cr.organization_id = :organizationId', { organizationId })
      .andWhere('cr.is_deleted = false')
      .addSelect('u.first_name', 'u_first_name')
      .addSelect('u.middle_name', 'u_middle_name')
      .addSelect('u.last_name', 'u_last_name')
      .addSelect('u.code', 'u_emp_code')
      .addSelect('r.date', 'r_date');

    if (query.employee_id) {
      qb.andWhere('cr.employee_id = :empId', { empId: query.employee_id });
    }
    if (query.approval_status) {
      qb.andWhere('cr.approval_status = :status', {
        status: query.approval_status,
      });
    }
    if (query.from_date) {
      qb.andWhere('cr.created_at >= :from', { from: query.from_date });
    }
    if (query.to_date) {
      qb.andWhere('cr.created_at <= :to', { to: query.to_date });
    }

    qb.orderBy('cr.created_at', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    interface RawJoin {
      u_first_name?: string | null;
      u_middle_name?: string | null;
      u_last_name?: string | null;
      u_emp_code?: string | null;
      r_date?: string | null;
    }

    const [result, total] = await Promise.all([
      qb.getRawAndEntities<RawJoin>(),
      qb.getCount(),
    ]);

    const data: AdminCorrectionRow[] = result.entities.map((entity, idx) => {
      const raw = result.raw[idx] ?? ({} as RawJoin);
      return Object.assign(entity, {
        employee_name: [raw.u_first_name, raw.u_middle_name, raw.u_last_name]
          .filter(Boolean)
          .join(' '),
        employee_code: raw.u_emp_code ?? null,
        attendance_date: raw.r_date ?? entity.attendance_date ?? null,
      });
    });

    return { data, total };
  }
}
