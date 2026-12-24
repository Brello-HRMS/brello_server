import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager, IsNull } from 'typeorm';

import { Status } from '../../../common/enums';
import { NotificationEventType } from '../../../common/enums/notification-event-type.enum';
import { NotificationType } from '../../../common/enums/notification-type.enum';
import { NotificationService } from '../../notification/services/notification.service';
import { UserRoleMap } from '../../rbac/entities/user-role-map.entity';
import { Role } from '../../role/entities/role.entity';
import { ensureDefaultEmployeeRole } from '../../role/utils/default-employee-role';
import { Organization } from '../../organization/entities/organization.entity';
import { OrganizationSubscription } from '../../plan/entities/organization-subscription.entity';
import { User } from '../entities/user.entity';
import { UserProfile } from '../entities/user-profile.entity';
import { EmployeeStatus } from '../enums/user.enum';
import { AuditLogRepository } from '../repositories/audit-log.repository';
import { UserProfileRepository } from '../repositories/user-profile.repository';
import { UserRepository } from '../repositories/user.repository';

/**
 * Handles employee role assignment, invitation onboarding, and activation workflows.
 */
@Injectable()
export class EmployeeOnboardingService {
  private readonly logger = new Logger(EmployeeOnboardingService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly userRepository: UserRepository,
    private readonly profileRepository: UserProfileRepository,
    private readonly auditLogRepository: AuditLogRepository,
    private readonly notificationService: NotificationService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Ensures an employee has either the requested role or the default EMPLOYEE role mapped.
   */
  async ensureRoleAssigned(
    userId: string,
    organizationId?: string | null,
    preferredRoleId?: string | null,
    manager?: EntityManager,
  ): Promise<string | null> {
    if (!organizationId) return null;
    const repoProvider =
      manager && typeof manager.getRepository === 'function'
        ? manager
        : typeof this.dataSource?.getRepository === 'function'
          ? this.dataSource
          : null;
    if (!repoProvider) return null;

    const roleRepo = repoProvider.getRepository(Role);
    const mapRepo = repoProvider.getRepository(UserRoleMap);

    let targetRole: Role | null = null;
    if (preferredRoleId) {
      targetRole = await roleRepo.findOne({
        where: [
          {
            id: preferredRoleId,
            organization_id: organizationId,
            status: Status.ACTIVE,
          },
          {
            id: preferredRoleId,
            organization_id: IsNull(),
            status: Status.ACTIVE,
          },
        ],
      });
      if (!targetRole) {
        throw new BadRequestException(
          'Selected role does not belong to this organization.',
        );
      }
    } else {
      const existingMaps = await mapRepo.count({
        where: { user_id: userId, organization_id: organizationId },
      });
      if (existingMaps > 0) return null;

      targetRole =
        (await roleRepo
          .createQueryBuilder('r')
          .where('r.organization_id = :organizationId', { organizationId })
          .andWhere('r.status = :status', { status: Status.ACTIVE })
          .andWhere('(UPPER(r.code) = :code OR UPPER(r.name) = :code)', {
            code: 'EMPLOYEE',
          })
          .getOne()) ??
        (await roleRepo
          .createQueryBuilder('r')
          .where('r.organization_id IS NULL')
          .andWhere('r.is_default = true')
          .andWhere('r.status = :status', { status: Status.ACTIVE })
          .andWhere('(UPPER(r.code) = :code OR UPPER(r.name) = :code)', {
            code: 'EMPLOYEE',
          })
          .getOne());
    }

    if (!targetRole && !preferredRoleId) {
      // Organisations set up before the default Employee role existed have
      // none; create it so the new hire can sign in.
      const em: EntityManager | undefined =
        repoProvider instanceof EntityManager
          ? repoProvider
          : repoProvider.manager;
      if (em) {
        try {
          const org = await em.findOne(Organization, {
            where: { id: organizationId },
          });
          const sub = await em.findOne(OrganizationSubscription, {
            where: { organization_id: organizationId, status: Status.ACTIVE },
            order: { created_at: 'DESC' },
          });
          targetRole = await ensureDefaultEmployeeRole(em, {
            organizationId,
            enterpriseId: org?.enterprise_id ?? null,
            planId: sub?.plan_id ?? null,
          });
        } catch (err) {
          this.logger.warn(
            `Could not create the default Employee role for org ${organizationId}: ${(err as Error).message}`,
          );
        }
      }
    }

    if (!targetRole) return null;

    const alreadyMapped = await mapRepo.count({
      where: {
        user_id: userId,
        role_id: targetRole.id,
        organization_id: organizationId,
      },
    });
    if (!alreadyMapped) {
      await mapRepo.save(
        mapRepo.create({
          user_id: userId,
          role_id: targetRole.id,
          organization_id: organizationId,
        }),
      );
    }

    return targetRole.id;
  }

  /**
   * Moves an employee to INVITED status and sends an OTP sign-in invitation email.
   */
  async onboardEmployee(id: string, actorId: string): Promise<any> {
    const user = await this.userRepository.findById(id);
    if (!user || !user.user_profile_id) {
      throw new NotFoundException('Employee or Profile not found.');
    }
    const profile = await this.profileRepository.findByUserId(id);
    if (!profile) throw new NotFoundException('Profile record not found.');

    const oldValue = { employee_status: profile.employee_status };

    await this.ensureRoleAssigned(id, profile.organization_id);

    await this.profileRepository.update(profile.id, {
      employee_status: EmployeeStatus.INVITED,
    });

    await this.auditLogRepository.save({
      actor_id: actorId,
      action: 'ONBOARD_EMPLOYEE_INVITE',
      old_value: oldValue,
      new_value: { employee_status: EmployeeStatus.INVITED },
      target_id: id,
      target_type: 'user',
    });

    void this.sendInviteEmail(id);

    return { success: true, status: EmployeeStatus.INVITED };
  }

  /**
   * Activates an INVITED employee in a transaction and sends a welcome notification.
   */
  async activateEmployee(id: string, actorId: string): Promise<any> {
    this.logger.log(`Activating employee: ${id}`);

    const user = await this.userRepository.findById(id);
    if (!user || !user.user_profile_id) {
      throw new NotFoundException('Employee not found.');
    }

    const profile = await this.profileRepository.findByUserId(id);
    if (!profile) {
      throw new NotFoundException('Profile record not found.');
    }

    if (profile.employee_status !== EmployeeStatus.INVITED) {
      throw new BadRequestException(
        `Employee cannot be activated from '${profile.employee_status}' status. Only INVITED employees can be activated.`,
      );
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      await queryRunner.manager.update(UserProfile, profile.id, {
        employee_status: EmployeeStatus.ACTIVE,
      });

      await queryRunner.manager.update(User, id, { status: Status.ACTIVE });

      await this.ensureRoleAssigned(
        id,
        user.organization_id,
        undefined,
        queryRunner.manager,
      );

      await queryRunner.commitTransaction();
    } catch (err) {
      await queryRunner.rollbackTransaction();
      this.logger.error(
        `Failed to activate employee ${id}: ${(err as Error).message}`,
      );
      throw err;
    } finally {
      await queryRunner.release();
    }

    await this.auditLogRepository.save({
      actor_id: actorId,
      action: 'ACTIVATE_EMPLOYEE',
      old_value: {
        employee_status: EmployeeStatus.INVITED,
        user_status: Status.PENDING,
      },
      new_value: {
        employee_status: EmployeeStatus.ACTIVE,
        user_status: Status.ACTIVE,
      },
      target_id: id,
      target_type: 'user',
    });

    this.logger.log(`Employee activated successfully: ${id}`);
    void this.sendActivationWelcomeEmail(user);
    return { success: true, status: EmployeeStatus.ACTIVE };
  }

  private async sendInviteEmail(userId: string): Promise<void> {
    const user = await this.userRepository.findById(userId);
    if (!user?.email) {
      this.logger.warn(
        `Skipping invite email for user ${userId}: no email on record`,
      );
      return;
    }

    const publicUrl =
      this.configService.get<string>('app.publicUrl') ??
      this.notificationService.getFrontendUrl();
    const loginUrl = `${publicUrl.replace(/\/$/, '')}/auth/login`;
    const displayName = user.first_name || 'there';

    await this.notificationService.send({
      user_id: userId,
      target_email: user.email,
      organization_id: user.organization_id ?? undefined,
      event_type: NotificationEventType.EMPLOYEE_INVITED,
      title: "You've been invited to Brello",
      message:
        `Your team has invited you to Brello. Sign in with your work email (${user.email}) to activate your account and get started.\n\n` +
        `You'll receive a one-time password by email when you sign in.`,
      type: NotificationType.EMAIL,
      metadata: {
        category: 'Invitation',
        greeting: `Hi ${displayName},`,
        details: [{ label: 'Work Email', value: user.email }],
        ctaLabel: 'Sign In to Brello',
        ctaUrl: loginUrl,
        footerNote:
          "If you weren't expecting this invitation, you can safely ignore this email.",
      },
    });
  }

  private async sendActivationWelcomeEmail(user: User): Promise<void> {
    if (!user.email) return;
    try {
      const loginUrl = `${this.notificationService.getFrontendUrl()}/auth/login`;
      const displayName = user.first_name || 'there';
      await this.notificationService.broadcastAllChannels({
        user_id: user.id,
        target_email: user.email,
        organization_id: user.organization_id ?? undefined,
        event_type: NotificationEventType.EMPLOYEE_ACTIVATED,
        title: 'Welcome to Brello — your account is active',
        message:
          'Your employee account has been activated. You can now view attendance, submit leave and reimbursement claims, and access company policies and payslips.',
        metadata: {
          category: 'Account Activated',
          greeting: `Welcome aboard, ${displayName}!`,
          details: [{ label: 'Account Email', value: user.email }],
          ctaLabel: 'Open Brello',
          ctaUrl: loginUrl,
        },
      });
    } catch (err) {
      this.logger.warn(
        `Activation welcome notification failed for user ${user.id}: ${(err as Error).message}`,
      );
    }
  }
}
