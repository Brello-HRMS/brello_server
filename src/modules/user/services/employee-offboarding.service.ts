import { Injectable, Logger, NotFoundException } from '@nestjs/common';

import { Status } from '../../../common/enums';
import { NotificationEventType } from '../../../common/enums/notification-event-type.enum';
import { NotificationService } from '../../notification/services/notification.service';
import {
  EmployeeExitDto,
  InitiateOffboardingDto,
  UpdateOffboardingDto,
} from '../dto';
import { EmployeeOffboarding } from '../entities/offboarding.entity';
import { UserProfile } from '../entities/user-profile.entity';
import { EmployeeStatus } from '../enums/user.enum';
import { AuditLogRepository } from '../repositories/audit-log.repository';
import { EmployeeOffboardingRepository } from '../repositories/offboarding.repository';
import { UserProfileRepository } from '../repositories/user-profile.repository';
import { UserRepository } from '../repositories/user.repository';

/**
 * Manages employee exit submissions, offboarding lifecycle, and status notifications.
 */
@Injectable()
export class EmployeeOffboardingService {
  private readonly logger = new Logger(EmployeeOffboardingService.name);

  constructor(
    private readonly userRepository: UserRepository,
    private readonly profileRepository: UserProfileRepository,
    private readonly offboardingRepository: EmployeeOffboardingRepository,
    private readonly auditLogRepository: AuditLogRepository,
    private readonly notificationService: NotificationService,
  ) {}

  private async validateProfileAccess(userId: string): Promise<UserProfile> {
    const user = await this.userRepository.findById(userId);
    if (!user || !user.user_profile_id) {
      throw new NotFoundException('Employee or Profile not found.');
    }
    const profile = await this.profileRepository.findByUserId(userId);
    if (!profile) throw new NotFoundException('Profile record not found.');
    return profile;
  }

  /**
   * Records a simple exit request on the employee profile and dispatches notifications.
   */
  async submitExit(id: string, dto: EmployeeExitDto): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    const lwd = dto.lastWorkingDay ? new Date(dto.lastWorkingDay) : undefined;
    await this.profileRepository.update(profile.id, {
      exit_type: dto.exitType,
      last_working_day: lwd,
      exit_reason: dto.exitReason,
    });
    void this.notifyOffboardingStatus({
      employeeId: id,
      status: 'initiated',
      exitType: dto.exitType,
      lastWorkingDay: lwd,
      reason: dto.exitReason,
    });
    return { success: true };
  }

  /**
   * Initiates a formal offboarding workflow and marks the employee as OFFBOARDING.
   */
  async initiateOffboarding(
    id: string,
    dto: InitiateOffboardingDto,
    actorId: string,
  ): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    const lwd = new Date(dto.last_working_day);

    await this.offboardingRepository.save({
      user_id: id,
      exit_type: dto.exit_type,
      reason: dto.reason,
      last_working_day: lwd,
      notice_period: dto.notice_period || profile.notice_period,
      handover_to_user_id: dto.handover_to_user_id ?? null,
      assets_to_recover: dto.assets_to_recover ?? null,
      schedule_exit_interview: dto.schedule_exit_interview ?? false,
    });

    await this.profileRepository.update(profile.id, {
      employee_status: EmployeeStatus.OFFBOARDING,
    });

    await this.auditLogRepository.save({
      actor_id: actorId,
      action: 'INITIATE_OFFBOARDING',
      old_value: { status: profile.employee_status },
      new_value: { status: EmployeeStatus.OFFBOARDING, ...dto },
      target_id: id,
      target_type: 'user',
    });

    void this.notifyOffboardingStatus({
      employeeId: id,
      status: 'initiated',
      exitType: dto.exit_type,
      lastWorkingDay: lwd,
      reason: dto.reason,
    });

    return { success: true };
  }

  /**
   * Updates offboarding details such as reason, last working day, or notice period.
   */
  async updateOffboarding(
    id: string,
    dto: UpdateOffboardingDto,
    actorId: string,
  ): Promise<any> {
    const offboarding = await this.offboardingRepository.findByUserId(id);
    if (!offboarding) throw new NotFoundException('Offboarding not initiated');

    const oldValue = JSON.parse(JSON.stringify(offboarding));

    const updateData: Partial<EmployeeOffboarding> = {};
    if (dto.reason) updateData.reason = dto.reason;
    if (dto.last_working_day)
      updateData.last_working_day = new Date(dto.last_working_day);
    if (dto.notice_period) updateData.notice_period = dto.notice_period;

    await this.offboardingRepository.update(offboarding.id, updateData);

    await this.auditLogRepository.save({
      actor_id: actorId,
      action: 'UPDATE_OFFBOARDING',
      old_value: oldValue,
      new_value: updateData,
      target_id: id,
      target_type: 'user',
    });

    return { success: true };
  }

  /**
   * Cancels an active offboarding workflow and restores ACTIVE employee status.
   */
  async cancelOffboarding(id: string, actorId: string): Promise<any> {
    const offboarding = await this.offboardingRepository.findByUserId(id);
    if (!offboarding) throw new NotFoundException('Offboarding not initiated');

    await this.offboardingRepository.update(offboarding.id, {
      is_cancelled: true,
    });

    const profile = await this.validateProfileAccess(id);
    await this.profileRepository.update(profile.id, {
      employee_status: EmployeeStatus.ACTIVE,
    });

    await this.userRepository.update(id, { status: Status.ACTIVE });

    await this.auditLogRepository.save({
      actor_id: actorId,
      action: 'CANCEL_OFFBOARDING',
      old_value: { employee_status: EmployeeStatus.OFFBOARDING },
      new_value: {
        employee_status: EmployeeStatus.ACTIVE,
        user_status: Status.ACTIVE,
      },
      target_id: id,
      target_type: 'user',
    });

    void this.notifyOffboardingStatus({
      employeeId: id,
      status: 'cancelled',
    });

    return { success: true };
  }

  /**
   * Returns the offboarding record for an employee.
   */
  async getOffboardingDetails(id: string): Promise<any> {
    const offboarding = await this.offboardingRepository.findByUserId(id);
    if (!offboarding) throw new NotFoundException('Offboarding not initiated');

    return offboarding;
  }

  private async notifyOffboardingStatus(args: {
    employeeId: string;
    status: 'initiated' | 'cancelled';
    exitType?: string;
    lastWorkingDay?: Date;
    reason?: string;
  }): Promise<void> {
    try {
      const user = await this.userRepository.findById(args.employeeId);
      if (!user) return;
      const fullName =
        [user.first_name, user.last_name].filter(Boolean).join(' ').trim() ||
        user.email;
      const formattedLwd = args.lastWorkingDay
        ? args.lastWorkingDay.toLocaleDateString('en-GB', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
          })
        : null;

      const isInitiated = args.status === 'initiated';
      const eventType = isInitiated
        ? NotificationEventType.EMPLOYEE_OFFBOARDING_INITIATED
        : NotificationEventType.EMPLOYEE_OFFBOARDING_CANCELLED;
      const details: { label: string; value: string }[] = [
        { label: 'Employee', value: fullName },
      ];
      if (args.exitType)
        details.push({ label: 'Exit Type', value: String(args.exitType) });
      if (formattedLwd)
        details.push({ label: 'Last Working Day', value: formattedLwd });

      await this.notificationService.broadcastAllChannels({
        user_id: user.id,
        target_email: user.email,
        organization_id: user.organization_id ?? undefined,
        event_type: eventType,
        title: isInitiated
          ? 'Offboarding / Exit process initiated'
          : 'Offboarding cancelled — account active',
        message: isInitiated
          ? `Your offboarding process has been initiated in Brello.${formattedLwd ? ` Your recorded last working day is ${formattedLwd}.` : ''}`
          : 'Your offboarding process has been cancelled and your active employee access has been restored.',
        metadata: {
          category: 'Offboarding',
          greeting: `Hi ${user.first_name || 'there'},`,
          details,
          highlightText:
            isInitiated && args.reason ? `Reason: ${args.reason}` : undefined,
          highlightTone: isInitiated ? 'warning' : 'success',
        },
      });

      if (user.organization_id) {
        await this.notificationService.notifyManagerAndOrgAdmins({
          employeeId: user.id,
          organizationId: user.organization_id,
          event_type: eventType,
          title: isInitiated
            ? `Offboarding initiated for ${fullName}`
            : `Offboarding cancelled for ${fullName}`,
          message: isInitiated
            ? `An exit/offboarding workflow was initiated for ${fullName}.${formattedLwd ? ` Last working day: ${formattedLwd}.` : ''}`
            : `The offboarding workflow for ${fullName} has been cancelled and active access restored.`,
          metadata: {
            category: 'Offboarding',
            details,
            highlightText:
              isInitiated && args.reason ? `Reason: ${args.reason}` : undefined,
            highlightTone: isInitiated ? 'warning' : 'info',
            ctaLabel: 'View Employee',
            ctaUrl: `${this.notificationService.getFrontendUrl()}/employees/${user.id}`,
          },
        });
      }
    } catch (err) {
      this.logger.warn(
        `Offboarding notification failed for user ${args.employeeId}: ${(err as Error).message}`,
      );
    }
  }
}
