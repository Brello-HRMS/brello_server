import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { User } from '../../user/entities/user.entity';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { AdminDailyPreviewQueryDto } from '../dto/admin-daily-preview-query.dto';
import { EmployeeHistoryQueryDto } from '../dto/employee-history-query.dto';
import { ManualEntryDto } from '../dto/manual-entry.dto';
import { UpdateAttendanceDto } from '../dto/update-attendance.dto';
import { AttendanceRecordRepository } from '../repositories/attendance-record.repository';
import { AttendanceSessionRepository } from '../repositories/attendance-session.repository';
import { AttendanceRuleResolverService } from './attendance-rule-resolver.service';
import { AuditContextService } from '../../audit/services/audit-context.service';
import { AttendanceMode } from '../enums/attendance-mode.enum';
import { AttendanceSource } from '../enums/attendance-source.enum';
import { GeoStatus } from '../enums/geo-status.enum';
import {
  assertPayrollUnlocked,
  combineDateTime,
  computeAttendanceStatus,
  formatHmm,
  formatTime12,
  isCheckInLate,
  timeToMinutes,
  todayLocalDate,
} from './attendance-calc.util';

@Injectable()
export class AdminAttendanceService {
  private readonly logger = new Logger(AdminAttendanceService.name);

  constructor(
    private readonly recordRepo: AttendanceRecordRepository,
    private readonly sessionRepo: AttendanceSessionRepository,
    private readonly ruleResolver: AttendanceRuleResolverService,
    private readonly auditContext: AuditContextService,
    @Optional()
    private readonly dataSource?: DataSource,
  ) {}

  async dailyPreview(user: LoggedInUser, query: AdminDailyPreviewQueryDto) {
    const date = query.date ?? todayLocalDate();
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const [{ rows, total }, summary] = await Promise.all([
      this.recordRepo.dailyPreview({
        organizationId: user.organizationId,
        date,
        departmentId: query.department_id,
        shiftId: query.shift_id,
        attendanceStatus: query.attendance_status,
        attendanceMode: query.attendance_mode,
        search: query.search,
        page,
        limit,
      }),
      this.recordRepo.dailySummary(user.organizationId, date),
    ]);

    const items = rows.map(({ record, ...meta }) => ({
      attendance_id: record.id,
      employee: {
        employee_id: record.employee_id,
        name: [meta.first_name, meta.middle_name, meta.last_name]
          .filter(Boolean)
          .join(' '),
        emp_code: meta.emp_code,
        department: meta.department_name,
      },
      date: record.date,
      shift: meta.shift_name ? { shift_name: meta.shift_name } : null,
      check_in: formatTime12(record.first_check_in_at),
      check_out: formatTime12(record.last_check_out_at),
      worked_hours: formatHmm(record.worked_minutes),
      attendance_mode: record.attendance_mode,
      attendance_status: record.attendance_status,
      geo_status: null as GeoStatus | null,
      distance_from_office_meters: null as number | null,
      source: record.source,
      remote_reason: record.remote_reason,
      notes: record.notes,
    }));

    return {
      summary,
      items,
      pagination: { page, limit, total },
    };
  }

  async createManual(user: LoggedInUser, dto: ManualEntryDto) {
    await assertPayrollUnlocked(this.dataSource, user.organizationId, dto.date);

    const userRepo = this.dataSource?.getRepository?.(User);
    if (userRepo && typeof userRepo.findOne === 'function') {
      const targetUser = await userRepo.findOne({
        where: {
          id: dto.employee_id,
          organization_id: user.organizationId,
        },
      });
      if (!targetUser) {
        throw new NotFoundException('Employee not found in this organization.');
      }
    }

    const existing = await this.recordRepo.findForEmployeeOnDate(
      user.organizationId,
      dto.employee_id,
      dto.date,
    );
    if (existing) {
      throw new ConflictException(
        'Attendance record already exists for this employee on this date. Use update instead.',
      );
    }

    const { rule, shift } = await this.ruleResolver.resolveForEmployee(
      user.organizationId,
      dto.employee_id,
    );

    const checkInAt = combineDateTime(dto.date, dto.check_in);
    const shouldRollCheckout =
      Boolean(dto.check_out) &&
      Boolean(shift.is_night_shift) &&
      timeToMinutes(dto.check_out!) < timeToMinutes(dto.check_in);
    const checkOutAt = dto.check_out
      ? combineDateTime(dto.date, dto.check_out, shouldRollCheckout)
      : null;

    if (checkOutAt && checkOutAt < checkInAt) {
      throw new BadRequestException('check_out must be after check_in');
    }

    const workedMinutes = checkOutAt
      ? Math.max(
          0,
          Math.round((checkOutAt.getTime() - checkInAt.getTime()) / 60000),
        )
      : 0;

    const { isLate, lateMinutes } = isCheckInLate(checkInAt, shift);
    const computed = computeAttendanceStatus(workedMinutes, rule, isLate);
    const finalStatus =
      dto.attendance_status_override ?? computed.attendance_status;

    const record = await this.recordRepo.create({
      employee_id: dto.employee_id,
      organization_id: user.organizationId,
      enterprise_id: user.enterpriseId,
      date: dto.date,
      shift_id: shift.id,
      rule_id: rule.id,
      first_check_in_at: checkInAt,
      last_check_out_at: checkOutAt,
      worked_minutes: workedMinutes,
      overtime_minutes: computed.overtime_minutes,
      is_late: isLate,
      late_minutes: lateMinutes || null,
      is_half_day: computed.is_half_day,
      is_overtime: computed.is_overtime,
      attendance_status: finalStatus,
      attendance_mode: dto.attendance_mode ?? AttendanceMode.OFFICE_IN,
      source: AttendanceSource.MANUAL,
      remote_reason: dto.remote_reason ?? null,
      notes: dto.notes ?? null,
      modified_by: user.userId,
    });

    if (checkOutAt) {
      await this.sessionRepo.create({
        attendance_record_id: record.id,
        employee_id: dto.employee_id,
        organization_id: user.organizationId,
        enterprise_id: user.enterpriseId,
        check_in_at: checkInAt,
        check_out_at: checkOutAt,
        worked_minutes: workedMinutes,
        attendance_mode: dto.attendance_mode ?? AttendanceMode.OFFICE_IN,
        source: AttendanceSource.MANUAL,
        remote_reason: dto.remote_reason ?? null,
        notes: dto.notes ?? null,
        modified_by: user.userId,
      });
    }

    return {
      attendance_id: record.id,
      attendance_mode: record.attendance_mode,
      attendance_status: record.attendance_status,
      worked_hours: formatHmm(record.worked_minutes),
      source: record.source,
    };
  }

  async updateRecord(
    user: LoggedInUser,
    attendanceId: string,
    dto: UpdateAttendanceDto,
  ) {
    const record = await this.recordRepo.findById(
      attendanceId,
      user.organizationId,
    );
    if (!record) throw new NotFoundException('Attendance record not found');
    await assertPayrollUnlocked(
      this.dataSource,
      user.organizationId,
      record.date,
    );
    this.auditContext.setPreValue(record as unknown as Record<string, unknown>);

    const { rule, shift } = await this.ruleResolver.resolveForEmployee(
      user.organizationId,
      record.employee_id,
    );

    const newCheckIn = dto.check_in
      ? combineDateTime(record.date, dto.check_in)
      : record.first_check_in_at;
    let newCheckOut = record.last_check_out_at;
    if (dto.check_out) {
      let candidateOut = combineDateTime(record.date, dto.check_out);
      if (newCheckIn && candidateOut < newCheckIn && shift.is_night_shift) {
        candidateOut = combineDateTime(record.date, dto.check_out, true);
      }
      newCheckOut = candidateOut;
    }

    if (newCheckIn && newCheckOut && newCheckOut < newCheckIn) {
      throw new BadRequestException('check_out must be after check_in');
    }

    const workedMinutes =
      newCheckIn && newCheckOut
        ? Math.max(
            0,
            Math.round((newCheckOut.getTime() - newCheckIn.getTime()) / 60000),
          )
        : 0;

    const isLate = newCheckIn
      ? isCheckInLate(newCheckIn, shift).isLate
      : record.is_late;
    const lateMinutes = newCheckIn
      ? isCheckInLate(newCheckIn, shift).lateMinutes
      : (record.late_minutes ?? 0);

    const computed = computeAttendanceStatus(workedMinutes, rule, isLate);
    const finalStatus =
      dto.attendance_status_override ?? computed.attendance_status;
    const _oldSnapshot = {
      check_in: record.first_check_in_at,
      check_out: record.last_check_out_at,
      attendance_status: record.attendance_status,
      attendance_mode: record.attendance_mode,
      worked_minutes: record.worked_minutes,
    };

    await this.recordRepo.update(record.id, {
      first_check_in_at: newCheckIn,
      last_check_out_at: newCheckOut,
      worked_minutes: workedMinutes,
      overtime_minutes: computed.overtime_minutes,
      is_late: isLate,
      late_minutes: lateMinutes || null,
      is_half_day: computed.is_half_day,
      is_overtime: computed.is_overtime,
      attendance_status: finalStatus,
      attendance_mode: dto.attendance_mode ?? record.attendance_mode,
      remote_reason: dto.remote_reason ?? record.remote_reason,
      notes: dto.notes ?? record.notes,
      source: AttendanceSource.MANUAL,
      modified_by: user.userId,
    });

    // Close any lingering open session when admin overrides checkout
    if (newCheckOut && typeof this.sessionRepo.findByRecord === 'function') {
      const sessions = await this.sessionRepo.findByRecord(record.id);
      for (const s of sessions) {
        if (!s.check_out_at && newCheckOut >= new Date(s.check_in_at)) {
          const sMins = Math.max(
            0,
            Math.round(
              (newCheckOut.getTime() - new Date(s.check_in_at).getTime()) /
                60000,
            ),
          );
          await this.sessionRepo.update(s.id, {
            check_out_at: newCheckOut,
            worked_minutes: sMins,
            modified_by: user.userId,
          });
        }
      }
    }

    return { success: true };
  }

  async deleteRecord(user: LoggedInUser, attendanceId: string) {
    const record = await this.recordRepo.findById(
      attendanceId,
      user.organizationId,
    );
    if (!record) throw new NotFoundException('Attendance record not found');
    await assertPayrollUnlocked(
      this.dataSource,
      user.organizationId,
      record.date,
    );

    this.auditContext.setPreValue(record as unknown as Record<string, unknown>);
    await this.sessionRepo.deleteByRecord(record.id);
    await this.recordRepo.softDelete(record.id, user.userId);

    return { success: true };
  }

  async getEmployeeHistory(
    user: LoggedInUser,
    employeeId: string,
    query: EmployeeHistoryQueryDto,
  ) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const userRepo = this.dataSource?.getRepository?.(User);
    if (userRepo && typeof userRepo.exists === 'function') {
      const employeeExists = await userRepo.exists({
        where: { id: employeeId, organization_id: user.organizationId },
      });
      if (!employeeExists) {
        throw new NotFoundException('Employee not found in this organization.');
      }
    }

    const { data, total } = await this.recordRepo.listForEmployee(
      user.organizationId,
      employeeId,
      {
        month: query.month,
        year: query.year,
        attendanceMode: query.attendance_mode,
        attendanceStatus: query.attendance_status,
        page,
        limit,
      },
    );

    let shiftName: string | null = null;
    try {
      const { shift } = await this.ruleResolver.resolveForEmployee(
        user.organizationId,
        employeeId,
      );
      shiftName = shift.name;
    } catch {
      shiftName = null;
    }

    return {
      items: data.map((r) => ({
        attendance_id: r.id,
        date: r.date,
        check_in: formatTime12(r.first_check_in_at),
        check_out: formatTime12(r.last_check_out_at),
        worked_hours: formatHmm(r.worked_minutes),
        worked_minutes: r.worked_minutes,
        attendance_mode: r.attendance_mode,
        attendance_status: r.attendance_status,
        shift: shiftName,
        remote_reason: r.remote_reason,
      })),
      pagination: { page, limit, total },
    };
  }
}
