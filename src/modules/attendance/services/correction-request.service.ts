import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import type { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { NotificationService } from '../../notification/services/notification.service';
import { NotificationEventType } from '../../../common/enums/notification-event-type.enum';
import {
  assertPayrollUnlocked,
  computeAttendanceStatus,
  diffMinutes,
  formatTime12,
  isCheckInLate,
  todayLocalDate,
} from './attendance-calc.util';
import { AttendanceSession } from '../entities/attendance-session.entity';
import { AttendanceRecord } from '../entities/attendance-record.entity';
import { AttendanceRule } from '../entities/attendance-rule.entity';
import { Shift } from '../entities/shift.entity';
import { AttendanceCorrectionRequest } from '../entities/attendance-correction-request.entity';
import { AttendanceCorrectionRequestRepository } from '../repositories/attendance-correction-request.repository';
import { AttendanceRecordRepository } from '../repositories/attendance-record.repository';
import { ShiftRepository } from '../repositories/shift.repository';
import { AttendanceRuleRepository } from '../repositories/attendance-rule.repository';
import { AttendanceService } from './attendance.service';
import { AttendanceRuleResolverService } from './attendance-rule-resolver.service';
import { CorrectionStatus } from '../enums/correction-status.enum';
import { CorrectionType } from '../enums/correction-type.enum';
import { AttendanceStatus } from '../enums/attendance-status.enum';
import { AttendanceMode } from '../enums/attendance-mode.enum';
import { AttendanceSource } from '../enums/attendance-source.enum';
import {
  CorrectionListQueryDto,
  RejectCorrectionDto,
  SubmitCorrectionDto,
} from '../dto/correction-request.dto';

const MAX_DAY_SPAN_MINUTES = 24 * 60;

const DAY_FIX_LABELS: Record<CorrectionType, string> = {
  [CorrectionType.AUTO_CHECKOUT]: 'Auto check-out',
  [CorrectionType.MISSED_CHECK_IN]: 'Missed check-in',
  [CorrectionType.MISSED_CHECK_OUT]: 'Missed check-out',
  [CorrectionType.WRONG_TIME]: 'Wrong time',
  [CorrectionType.ABSENT]: 'Marked absent',
};

/**
 * Employee attendance corrections.
 *
 * - AUTO_CHECKOUT: employee disputes an auto-checkout (claims the real checkout
 *   time); HR approves (recompute with the requested time) or rejects (keep
 *   auto values). See auto-checkout.md §8.
 * - Day fixes (MISSED_CHECK_IN / MISSED_CHECK_OUT / WRONG_TIME / ABSENT): any
 *   past day, with requested check-in and/or check-out. On approval the record
 *   (created if missing) and its sessions are rewritten and the status is
 *   recomputed with the same late/half-day/overtime rules as a live check-out.
 */
@Injectable()
export class CorrectionRequestService {
  constructor(
    @InjectRepository(AttendanceSession)
    private readonly sessionRepo: Repository<AttendanceSession>,
    private readonly correctionRepo: AttendanceCorrectionRequestRepository,
    private readonly recordRepo: AttendanceRecordRepository,
    private readonly shiftRepo: ShiftRepository,
    private readonly ruleRepo: AttendanceRuleRepository,
    private readonly attendanceService: AttendanceService,
    @Optional()
    private readonly notificationService?: NotificationService,
    @Optional()
    private readonly dataSource?: DataSource,
    @Optional()
    private readonly ruleResolver?: AttendanceRuleResolverService,
  ) {}

  async submit(user: LoggedInUser, dto: SubmitCorrectionDto) {
    if (
      dto.correction_type &&
      dto.correction_type !== CorrectionType.AUTO_CHECKOUT
    ) {
      return this.submitDayFix(user, dto);
    }
    if (!dto.attendance_session_id || !dto.requested_check_out_at) {
      throw new BadRequestException(
        'attendance_session_id and requested_check_out_at are required.',
      );
    }
    const session = await this.sessionRepo.findOne({
      where: {
        id: dto.attendance_session_id,
        organization_id: user.organizationId,
      },
    });
    if (!session) throw new NotFoundException('Attendance session not found.');
    if (session.employee_id !== user.userId) {
      throw new BadRequestException(
        'You can only correct your own attendance.',
      );
    }
    if (!session.is_auto_checkout) {
      throw new BadRequestException(
        'Only auto-closed sessions can be corrected.',
      );
    }

    const requested = new Date(dto.requested_check_out_at);
    if (isNaN(requested.getTime())) {
      throw new BadRequestException('Invalid requested checkout time.');
    }
    if (requested < session.check_in_at) {
      throw new BadRequestException(
        'Requested checkout time cannot be before check-in.',
      );
    }
    const trimmedReason = dto.employee_reason?.trim() ?? '';
    if (trimmedReason.length < 10) {
      throw new BadRequestException(
        'Please provide a reason of at least 10 characters.',
      );
    }
    // Fail-safe: an auto-checkout session must have a checkout time. If it is
    // somehow null, refuse rather than skip the upper-bound check (which would
    // let the employee claim an unbounded future time).
    if (!session.check_out_at) {
      throw new BadRequestException(
        'Auto-checkout session has no checkout time; cannot process a correction.',
      );
    }
    if (requested > session.check_out_at) {
      throw new BadRequestException(
        'Requested checkout time cannot be later than the auto-checkout time.',
      );
    }

    const existing = await this.correctionRepo.findPendingBySession(session.id);
    if (existing) {
      throw new ConflictException(
        'A correction request for this session is already pending.',
      );
    }

    const record = await this.recordRepo.findById(
      session.attendance_record_id,
      user.organizationId,
    );
    if (!record) throw new NotFoundException('Attendance record not found.');
    if (record.correction_status === CorrectionStatus.CLOSED) {
      throw new BadRequestException(
        'The correction window for this attendance record has closed.',
      );
    }
    await assertPayrollUnlocked(
      this.dataSource,
      user.organizationId,
      record.date,
    );

    const request = await this.correctionRepo.create({
      enterprise_id: user.enterpriseId,
      organization_id: user.organizationId,
      correction_type: CorrectionType.AUTO_CHECKOUT,
      attendance_date: String(record.date).slice(0, 10),
      attendance_record_id: record.id,
      attendance_session_id: session.id,
      employee_id: user.userId,
      requested_check_out_at: requested,
      employee_reason: trimmedReason,
      auto_checkout_at: session.check_out_at ?? requested,
      auto_worked_minutes: record.worked_minutes,
      approval_status: CorrectionStatus.PENDING,
      modified_by: user.userId,
    });

    await this.recordRepo.update(record.id, {
      correction_status: CorrectionStatus.PENDING,
      modified_by: user.userId,
    });

    if (this.notificationService) {
      const dateStr = String(record.date);
      const reqTime = formatTime12(requested);
      void (async () => {
        const emp = await this.notificationService!.resolveUserInfo(
          user.userId,
        );
        const empName = emp?.name ?? 'An employee';
        await this.notificationService!.notifyManagerAndOrgAdmins({
          employeeId: user.userId,
          organizationId: user.organizationId,
          event_type: NotificationEventType.ATTENDANCE_CORRECTION_SUBMITTED,
          title: `Attendance correction requested by ${empName}`,
          message: `${empName} requested a checkout correction for ${dateStr} (requested checkout: ${reqTime}).`,
          metadata: {
            category: 'Attendance Correction',
            details: [
              { label: 'Employee', value: empName },
              { label: 'Date', value: dateStr },
              { label: 'Requested Checkout', value: reqTime },
            ],
            highlightText: dto.employee_reason
              ? `Reason: ${dto.employee_reason}`
              : undefined,
            highlightTone: 'info',
            ctaLabel: 'Review Corrections',
            ctaUrl: `${this.notificationService!.getFrontendUrl()}/attendance`,
          },
        });
      })();
    }

    return request;
  }

  async approve(user: LoggedInUser, id: string) {
    const request = await this.requirePending(user, id);
    if (
      request.correction_type &&
      request.correction_type !== CorrectionType.AUTO_CHECKOUT
    ) {
      return this.approveDayFix(user, request);
    }
    if (
      !request.attendance_session_id ||
      !request.attendance_record_id ||
      !request.requested_check_out_at
    ) {
      throw new BadRequestException(
        'Correction request is missing its session; cannot recompute.',
      );
    }
    const requestedCheckOut = request.requested_check_out_at;

    const session = await this.sessionRepo.findOne({
      where: {
        id: request.attendance_session_id,
        organization_id: user.organizationId,
      },
    });
    const record = await this.recordRepo.findById(
      request.attendance_record_id,
      user.organizationId,
    );
    if (!session || !record) {
      throw new NotFoundException('Attendance session or record not found.');
    }
    await assertPayrollUnlocked(
      this.dataSource,
      user.organizationId,
      record.date,
    );
    if (!record.shift_id || !record.rule_id) {
      throw new BadRequestException(
        'Attendance record is missing shift/rule; cannot recompute.',
      );
    }
    const shift = await this.shiftRepo.findOneByOrg(
      record.shift_id,
      user.organizationId,
    );
    const rule = await this.ruleRepo.findOneByOrg(
      record.rule_id,
      user.organizationId,
    );
    if (!shift || !rule) {
      throw new BadRequestException(
        'Shift or rule no longer exists; cannot recompute.',
      );
    }

    const computed = await this.attendanceService.applyCheckout({
      session,
      record,
      rule,
      shift,
      checkOutAt: requestedCheckOut,
      performedBy: user.userId,
    });

    await this.recordRepo.update(record.id, {
      correction_status: CorrectionStatus.APPROVED,
      modified_by: user.userId,
    });
    await this.correctionRepo.update(request.id, {
      approval_status: CorrectionStatus.APPROVED,
      reviewed_by: user.userId,
      reviewed_at: new Date(),
      modified_by: user.userId,
    });

    if (this.notificationService) {
      const dateStr = String(record.date);
      const reqTime = formatTime12(requestedCheckOut);
      void this.notificationService
        .broadcastAllChannels({
          user_id: request.employee_id,
          organization_id: user.organizationId,
          event_type: NotificationEventType.ATTENDANCE_CORRECTION_APPROVED,
          title: 'Attendance correction approved',
          message: `Your attendance correction for ${dateStr} (${reqTime}) has been approved and your attendance summary was updated.`,
          metadata: {
            category: 'Attendance Correction',
            details: [
              { label: 'Date', value: dateStr },
              { label: 'Approved Checkout', value: reqTime },
              { label: 'Status', value: String(computed.attendance_status) },
            ],
            highlightTone: 'success',
            ctaLabel: 'View Attendance',
            ctaUrl: `${this.notificationService.getFrontendUrl()}/attendance/me`,
          },
        })
        .catch(() => undefined);
    }

    return {
      id: request.id,
      approval_status: CorrectionStatus.APPROVED,
      computed,
    };
  }

  async reject(user: LoggedInUser, id: string, dto: RejectCorrectionDto) {
    const request = await this.requirePending(user, id);
    const record = request.attendance_record_id
      ? await this.recordRepo.findById(
          request.attendance_record_id,
          user.organizationId,
        )
      : null;
    if (record) {
      await assertPayrollUnlocked(
        this.dataSource,
        user.organizationId,
        record.date,
      );
    }

    await this.correctionRepo.update(request.id, {
      approval_status: CorrectionStatus.REJECTED,
      reviewer_notes: dto.reviewer_notes ?? null,
      reviewed_by: user.userId,
      reviewed_at: new Date(),
      modified_by: user.userId,
    });
    if (request.attendance_record_id) {
      await this.recordRepo.update(request.attendance_record_id, {
        correction_status: CorrectionStatus.REJECTED,
        modified_by: user.userId,
      });
    }

    if (this.notificationService) {
      const dateStr = record
        ? String(record.date)
        : (request.attendance_date ?? 'your session');
      void this.notificationService
        .broadcastAllChannels({
          user_id: request.employee_id,
          organization_id: user.organizationId,
          event_type: NotificationEventType.ATTENDANCE_CORRECTION_REJECTED,
          title: 'Attendance correction rejected',
          message: `Your attendance correction request for ${dateStr} was rejected.`,
          metadata: {
            category: 'Attendance Correction',
            details: [{ label: 'Date', value: dateStr }],
            highlightText: dto.reviewer_notes
              ? `Reviewer note: ${dto.reviewer_notes}`
              : undefined,
            highlightTone: 'danger',
            ctaLabel: 'View Attendance',
            ctaUrl: `${this.notificationService.getFrontendUrl()}/attendance/me`,
          },
        })
        .catch(() => undefined);
    }

    return { id: request.id, approval_status: CorrectionStatus.REJECTED };
  }

  listMine(user: LoggedInUser, query: CorrectionListQueryDto) {
    return this.correctionRepo.list(user.organizationId, query, user.userId);
  }

  listAdmin(user: LoggedInUser, query: CorrectionListQueryDto) {
    return this.correctionRepo.listAdmin(user.organizationId, query);
  }

  async getOne(user: LoggedInUser, id: string) {
    const request = await this.correctionRepo.findById(id, user.organizationId);
    if (!request) throw new NotFoundException('Correction request not found.');
    if (request.employee_id !== user.userId && !user.isPlatformAdmin) {
      throw new ForbiddenException(
        'You can only view your own correction requests.',
      );
    }
    return request;
  }

  /**
   * Reviewer view of any request in the org. The controller's RBAC check
   * (ATTENDANCE / ATTENDANCE_DAILY view or approve) is the gate, so there is no
   * requester check here — approvers must be able to open what they approve.
   */
  async getOneForReviewer(user: LoggedInUser, id: string) {
    const request = await this.correctionRepo.findById(id, user.organizationId);
    if (!request) throw new NotFoundException('Correction request not found.');
    return request;
  }

  // ─── Day fixes (any past day) ───────────────────────────────────────────────

  private async submitDayFix(user: LoggedInUser, dto: SubmitCorrectionDto) {
    const type = dto.correction_type!;
    const date = dto.date;
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new BadRequestException('date (YYYY-MM-DD) is required.');
    }
    if (date >= todayLocalDate()) {
      throw new BadRequestException('Only past days can be corrected.');
    }

    const trimmedReason = dto.employee_reason?.trim() ?? '';
    if (trimmedReason.length < 10) {
      throw new BadRequestException(
        'Please provide a reason of at least 10 characters.',
      );
    }

    const requestedIn = this.parseOptionalDate(
      dto.requested_check_in_at,
      'check-in',
    );
    const requestedOut = this.parseOptionalDate(
      dto.requested_check_out_at,
      'check-out',
    );

    if (type === CorrectionType.MISSED_CHECK_IN && !requestedIn) {
      throw new BadRequestException('Please enter your check-in time.');
    }
    if (type === CorrectionType.MISSED_CHECK_OUT && !requestedOut) {
      throw new BadRequestException('Please enter your check-out time.');
    }
    if (type === CorrectionType.ABSENT && (!requestedIn || !requestedOut)) {
      throw new BadRequestException(
        'Please enter both your check-in and check-out times.',
      );
    }
    if (type === CorrectionType.WRONG_TIME && !requestedIn && !requestedOut) {
      throw new BadRequestException(
        'Please enter the corrected check-in or check-out time.',
      );
    }

    const record = await this.recordRepo.findForEmployeeOnDate(
      user.organizationId,
      user.userId,
      date,
    );
    if (record?.attendance_status === AttendanceStatus.ON_LEAVE) {
      throw new BadRequestException(
        'You were on approved leave that day. Cancel the leave first.',
      );
    }
    if (
      record?.has_auto_checkout &&
      record.correction_status === CorrectionStatus.CLOSED
    ) {
      throw new BadRequestException(
        'The correction window for this attendance record has closed.',
      );
    }

    const finalIn = requestedIn ?? record?.first_check_in_at ?? null;
    const finalOut = requestedOut ?? record?.last_check_out_at ?? null;
    this.assertDayTimes(date, finalIn, finalOut);

    await assertPayrollUnlocked(this.dataSource, user.organizationId, date);

    const existing = await this.correctionRepo.findPendingForDay(
      user.organizationId,
      user.userId,
      date,
      record?.id ?? null,
    );
    if (existing) {
      throw new ConflictException(
        'A correction request for this day is already pending.',
      );
    }

    const request = await this.correctionRepo.create({
      enterprise_id: user.enterpriseId,
      organization_id: user.organizationId,
      correction_type: type,
      attendance_date: date,
      attendance_record_id: record?.id ?? null,
      attendance_session_id: null,
      employee_id: user.userId,
      requested_check_in_at: requestedIn,
      requested_check_out_at: requestedOut,
      employee_reason: trimmedReason,
      auto_checkout_at: null,
      auto_worked_minutes: record?.worked_minutes ?? 0,
      original_check_in_at: record?.first_check_in_at ?? null,
      original_check_out_at: record?.last_check_out_at ?? null,
      original_status: record?.attendance_status ?? null,
      approval_status: CorrectionStatus.PENDING,
      modified_by: user.userId,
    });

    if (record) {
      await this.recordRepo.update(record.id, {
        correction_status: CorrectionStatus.PENDING,
        modified_by: user.userId,
      });
    }

    if (this.notificationService) {
      const label = DAY_FIX_LABELS[type];
      const times = [
        requestedIn ? `in ${formatTime12(requestedIn)}` : null,
        requestedOut ? `out ${formatTime12(requestedOut)}` : null,
      ]
        .filter(Boolean)
        .join(', ');
      void (async () => {
        const emp = await this.notificationService!.resolveUserInfo(
          user.userId,
        );
        const empName = emp?.name ?? 'An employee';
        await this.notificationService!.notifyManagerAndOrgAdmins({
          employeeId: user.userId,
          organizationId: user.organizationId,
          event_type: NotificationEventType.ATTENDANCE_CORRECTION_SUBMITTED,
          title: `Attendance correction requested by ${empName}`,
          message: `${empName} asked to fix ${date} (${label}${times ? `: ${times}` : ''}).`,
          metadata: {
            category: 'Attendance Correction',
            details: [
              { label: 'Employee', value: empName },
              { label: 'Date', value: date },
              { label: 'Type', value: label },
              ...(times ? [{ label: 'Requested', value: times }] : []),
            ],
            highlightText: `Reason: ${trimmedReason}`,
            highlightTone: 'info',
            ctaLabel: 'Review Corrections',
            ctaUrl: `${this.notificationService!.getFrontendUrl()}/approvals?tab=corrections`,
          },
        });
      })().catch(() => undefined);
    }

    return request;
  }

  private async approveDayFix(
    user: LoggedInUser,
    request: AttendanceCorrectionRequest,
  ) {
    const date = request.attendance_date;
    if (!date) {
      throw new BadRequestException(
        'Correction request has no date; cannot apply.',
      );
    }
    const dateStr = String(date).slice(0, 10);
    await assertPayrollUnlocked(this.dataSource, user.organizationId, dateStr);

    let record = request.attendance_record_id
      ? await this.recordRepo.findById(
          request.attendance_record_id,
          user.organizationId,
        )
      : await this.recordRepo.findForEmployeeOnDate(
          user.organizationId,
          request.employee_id,
          dateStr,
        );
    if (record?.attendance_status === AttendanceStatus.ON_LEAVE) {
      throw new BadRequestException(
        'The employee is on approved leave that day; cancel the leave first.',
      );
    }

    const { rule, shift } = await this.resolveRuleAndShift(
      user.organizationId,
      request.employee_id,
      record,
    );

    const checkInAt =
      request.requested_check_in_at ?? record?.first_check_in_at ?? null;
    const checkOutAt =
      request.requested_check_out_at ?? record?.last_check_out_at ?? null;
    this.assertDayTimes(dateStr, checkInAt, checkOutAt);

    if (!record) {
      record = await this.createRecordForDay(
        user,
        request.employee_id,
        dateStr,
        rule,
        shift,
      );
    }

    // Rewrite sessions: first session's check-in, last session's check-out.
    // Sessions in between are kept so multi-check-in days keep their breaks.
    const sessions = await this.sessionRepo.find({
      where: { attendance_record_id: record.id },
      order: { check_in_at: 'ASC' },
    });
    if (sessions.length === 0) {
      await this.sessionRepo.save(
        this.sessionRepo.create({
          attendance_record_id: record.id,
          employee_id: request.employee_id,
          organization_id: user.organizationId,
          enterprise_id: record.enterprise_id ?? user.enterpriseId,
          check_in_at: checkInAt!,
          check_out_at: checkOutAt!,
          worked_minutes: diffMinutes(checkInAt, checkOutAt),
          attendance_mode: record.attendance_mode ?? AttendanceMode.OFFICE_IN,
          source: AttendanceSource.MANUAL,
          notes: 'Attendance correction',
          modified_by: user.userId,
        }),
      );
    } else {
      const first = sessions[0];
      const last = sessions[sessions.length - 1];
      for (const s of sessions) {
        const inAt = s.id === first.id ? checkInAt! : s.check_in_at;
        let outAt: Date | null = s.check_out_at;
        if (s.id === last.id) outAt = checkOutAt!;
        // Close any session left open mid-day at the corrected check-out.
        if (!outAt) outAt = checkOutAt!;
        if (outAt < inAt) outAt = inAt;
        await this.sessionRepo.update(s.id, {
          check_in_at: inAt,
          check_out_at: outAt,
          worked_minutes: diffMinutes(inAt, outAt),
          modified_by: user.userId,
        });
        s.check_in_at = inAt;
        s.check_out_at = outAt;
      }
    }

    const workedMinutes = sessions.length
      ? sessions.reduce(
          (sum, s) => sum + diffMinutes(s.check_in_at, s.check_out_at),
          0,
        )
      : diffMinutes(checkInAt, checkOutAt);

    const { isLate, lateMinutes } = isCheckInLate(checkInAt!, shift);
    const computed =
      record.attendance_status === AttendanceStatus.PENDING_APPROVAL
        ? {
            worked_minutes: workedMinutes,
            overtime_minutes: 0,
            is_half_day: false,
            is_overtime: false,
            attendance_status: AttendanceStatus.PENDING_APPROVAL,
          }
        : computeAttendanceStatus(workedMinutes, rule, isLate);

    await this.recordRepo.update(record.id, {
      first_check_in_at: checkInAt,
      last_check_out_at: checkOutAt,
      worked_minutes: computed.worked_minutes,
      overtime_minutes: computed.overtime_minutes,
      is_half_day: computed.is_half_day,
      is_overtime: computed.is_overtime,
      is_late: isLate,
      late_minutes: lateMinutes || null,
      attendance_status: computed.attendance_status,
      attendance_mode: record.attendance_mode ?? AttendanceMode.OFFICE_IN,
      correction_status: CorrectionStatus.APPROVED,
      modified_by: user.userId,
    });

    await this.correctionRepo.update(request.id, {
      attendance_record_id: record.id,
      approval_status: CorrectionStatus.APPROVED,
      reviewed_by: user.userId,
      reviewed_at: new Date(),
      modified_by: user.userId,
    });

    if (this.notificationService) {
      const times = `${formatTime12(checkInAt)} – ${formatTime12(checkOutAt)}`;
      void this.notificationService
        .broadcastAllChannels({
          user_id: request.employee_id,
          organization_id: user.organizationId,
          event_type: NotificationEventType.ATTENDANCE_CORRECTION_APPROVED,
          title: 'Attendance correction approved',
          message: `Your attendance for ${dateStr} was corrected to ${times}.`,
          metadata: {
            category: 'Attendance Correction',
            details: [
              { label: 'Date', value: dateStr },
              { label: 'Time', value: times },
              { label: 'Status', value: String(computed.attendance_status) },
            ],
            highlightTone: 'success',
            ctaLabel: 'View Attendance',
            ctaUrl: `${this.notificationService.getFrontendUrl()}/attendance/me`,
          },
        })
        .catch(() => undefined);
    }

    return {
      id: request.id,
      approval_status: CorrectionStatus.APPROVED,
      computed,
    };
  }

  private parseOptionalDate(value: string | undefined, label: string) {
    if (value === undefined || value === null || value === '') return null;
    const d = new Date(value);
    if (isNaN(d.getTime())) {
      throw new BadRequestException(`Invalid requested ${label} time.`);
    }
    return d;
  }

  /** The corrected day must be a complete, plausible span on that date. */
  private assertDayTimes(
    date: string,
    checkIn: Date | null,
    checkOut: Date | null,
  ): void {
    if (!checkIn || !checkOut) {
      throw new BadRequestException(
        'Both a check-in and a check-out time are needed to fix this day.',
      );
    }
    if (todayLocalDate(checkIn) !== date) {
      throw new BadRequestException(
        'Check-in time must be on the day being corrected.',
      );
    }
    if (checkOut <= checkIn) {
      throw new BadRequestException('Check-out must be after check-in.');
    }
    if (diffMinutes(checkIn, checkOut) > MAX_DAY_SPAN_MINUTES) {
      throw new BadRequestException(
        'Check-out must be within 24 hours of check-in.',
      );
    }
    if (checkOut > new Date()) {
      throw new BadRequestException('Times cannot be in the future.');
    }
  }

  private async resolveRuleAndShift(
    organizationId: string,
    employeeId: string,
    record: AttendanceRecord | null,
  ): Promise<{ rule: AttendanceRule; shift: Shift }> {
    if (record?.rule_id && record.shift_id) {
      const [rule, shift] = await Promise.all([
        this.ruleRepo.findOneByOrg(record.rule_id, organizationId),
        this.shiftRepo.findOneByOrg(record.shift_id, organizationId),
      ]);
      if (rule && shift) return { rule, shift };
    }
    if (!this.ruleResolver) {
      throw new BadRequestException(
        'No attendance policy found for this employee; cannot apply.',
      );
    }
    const resolved = await this.ruleResolver.resolveForEmployee(
      organizationId,
      employeeId,
    );
    return { rule: resolved.rule, shift: resolved.shift };
  }

  private async createRecordForDay(
    user: LoggedInUser,
    employeeId: string,
    date: string,
    rule: AttendanceRule,
    shift: Shift,
  ): Promise<AttendanceRecord> {
    const base: Partial<AttendanceRecord> = {
      shift_id: shift.id,
      rule_id: rule.id,
      attendance_status: AttendanceStatus.ABSENT,
      attendance_mode: AttendanceMode.OFFICE_IN,
      source: AttendanceSource.MANUAL,
      worked_minutes: 0,
      overtime_minutes: 0,
      is_late: false,
      modified_by: user.userId,
    };
    // (org, employee, date) is unique across soft-deleted rows — revive one.
    const deleted = await this.recordRepo.findAnyForEmployeeOnDate(
      user.organizationId,
      employeeId,
      date,
    );
    if (deleted) {
      await this.recordRepo.update(deleted.id, {
        ...base,
        is_deleted: false,
        first_check_in_at: null,
        last_check_out_at: null,
      });
      return { ...deleted, ...base, is_deleted: false } as AttendanceRecord;
    }
    return this.recordRepo.create({
      ...base,
      employee_id: employeeId,
      organization_id: user.organizationId,
      enterprise_id: user.enterpriseId,
      date,
    });
  }

  private async requirePending(
    user: LoggedInUser,
    id: string,
  ): Promise<AttendanceCorrectionRequest> {
    const request = await this.correctionRepo.findById(id, user.organizationId);
    if (!request) throw new NotFoundException('Correction request not found.');
    if (request.approval_status !== CorrectionStatus.PENDING) {
      throw new BadRequestException(
        `Correction request is already ${request.approval_status}.`,
      );
    }
    return request;
  }
}
