import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
  Inject,
  forwardRef,
} from '@nestjs/common';
import { OrganizationRepository } from '../repositories/organization.repository';
import { EnterpriseService } from '../../enterprise/services/enterprise.service';
import { UpdateOrganizationDto } from '../dto/update-organization.dto';
import { Enterprise } from '../../enterprise/entities/enterprise.entity';
import { Organization } from '../entities/organization.entity';
import { SetupCompanyDto } from '../dto/setup-company.dto';
import { DataSource, EntityManager, In, IsNull, Not } from 'typeorm';
import { User } from 'src/modules/user/entities/user.entity';
import { UserProfile } from 'src/modules/user/entities/user-profile.entity';
import { UserRoleMap } from '../../rbac/entities/user-role-map.entity';
import {
  OrganizationSubscription,
  SubscriptionStatus,
} from '../../plan/entities/organization-subscription.entity';
import { BillingCycle } from '../../plan/entities/plan.entity';
import { PlanApp } from '../../plan/entities/plan-app.entity';
import { PlanModule } from '../../plan/entities/plan-module.entity';
import { PlanModuleAction } from '../../plan/entities/plan-module-action.entity';
import { EnterpriseApp } from '../../enterprise/entities/enterprise-app.entity';
import { UserRepository } from 'src/modules/user/repositories/user.repository';
import { OrganizationProfile } from '../entities/organization-profile.entity';
import { Status } from 'src/common/enums';
import { AppModule } from '../../app-module/entities/app-module.entity';
import { Action } from '../../app-module/entities/action.entity';
import { ModuleAccess } from '../../app-module/entities/module-access.entity';
import { Role } from 'src/modules/role/entities/role.entity';
import { RoleApp } from 'src/modules/role/entities/role-app.entity';
import { App } from 'src/modules/app/entities/app.entity';
import { ensureDefaultEmployeeRole } from '../../role/utils/default-employee-role';
import { AuthService } from 'src/modules/auth/services/auth.service';
import { AuthResponseDto } from 'src/modules/auth/dto/auth-response.dto';
import { PlanService } from 'src/modules/plan/services/plan.service';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { Department } from '../../departments/entities/department.entity';
import { Designation } from '../../designations/entities/designation.entity';
import { AuditContextService } from '../../audit/services/audit-context.service';
import { seedStarterLetterContent } from '../../letter-management/shared/seed/starter-letter-content';
import { seedDefaultAttendancePolicy } from '../../attendance/seed/default-attendance-policy';

@Injectable()
export class OrganizationService {
  private readonly logger = new Logger(OrganizationService.name);

  constructor(
    private readonly organizationRepository: OrganizationRepository,
    private readonly enterpriseService: EnterpriseService,
    private readonly dataSource: DataSource,
    private readonly userRepository: UserRepository,
    private readonly planService: PlanService,
    @Inject(forwardRef(() => AuthService))
    private readonly authService: AuthService,
    private readonly auditContext: AuditContextService,
  ) {}

  async setupCompany(
    dto: SetupCompanyDto,
    actor?: LoggedInUser,
  ): Promise<AuthResponseDto> {
    if (actor && !actor.isPlatformAdmin && actor.userId !== dto.user_id) {
      throw new ForbiddenException(
        'You can only complete setup for your own account',
      );
    }
    const userId = dto.user_id;

    // Fail early checks before starting the transaction
    const user = await this.userRepository.findById(userId);

    if (!user) {
      throw new NotFoundException(`User with ID ${userId} not found`);
    }

    if (user.organization_id) {
      throw new BadRequestException('User already has an organization setup');
    }

    const chosenPlanId = dto.plan_id ?? user.plan_id;
    if (!chosenPlanId) {
      this.logger.warn(`User ${user.id} has no plan assigned.`);
      throw new BadRequestException('User does not have a plan assigned');
    }

    const chosenPlan = await this.planService.findOne(chosenPlanId);

    this.logger.log(`Starting company setup for user: ${userId}`);

    const existingOrgBySubdomain =
      await this.organizationRepository.findBySubdomain(dto.subdomain);
    if (existingOrgBySubdomain.length > 0) {
      throw new BadRequestException('Subdomain is already taken');
    }

    const existingOrgByName = await this.organizationRepository.findByName(
      dto.name,
    );
    if (existingOrgByName) {
      throw new BadRequestException('Organization name is already taken');
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const manager = queryRunner.manager;

      // Step 1: Create or Link Enterprise
      let enterpriseId = user.enterprise_id;
      if (!enterpriseId) {
        const newEnterpriseContent = manager.create(Enterprise, {
          name: dto.name,
          domain: dto.subdomain, // Use subdomain as temporary domain
          status: Status.ACTIVE,
        });
        const savedEnterprise = await manager.save(newEnterpriseContent);
        enterpriseId = savedEnterprise.id;
      }

      // Step 2: Create Organization
      const newOrgObject = manager.create(Organization, {
        name: dto.name,
        subdomain: dto.subdomain,
        enterprise_id: enterpriseId, // Set the enterprise_id
      });
      const savedOrg = await manager.save(newOrgObject);

      // Step 3: Create OrganizationProfile
      const profile = manager.create(OrganizationProfile, {
        organization: savedOrg,
        name: dto.name,
        email: user.email,
        // Signup does not require a phone; it can be added on the profile later.
        phone: user.phone || null,
        industry_type_id: dto.business_type_id || undefined,
        enterprise_id: enterpriseId, // Set common field
      });
      await manager.save(profile);

      // Step 4: Resolve active apps for the chosen plan & map to enterprise
      const planAppsList = await this.resolvePlanApps(manager, chosenPlanId);
      const planAppIds = planAppsList.map((app) => app.id);

      const existingEntApps = await manager.find(EnterpriseApp, {
        where: { enterprise_id: enterpriseId, status: Status.ACTIVE },
      });
      const existingEntAppIds = new Set(existingEntApps.map((ea) => ea.app_id));
      for (const appId of planAppIds) {
        if (!existingEntAppIds.has(appId)) {
          await manager.save(
            manager.create(EnterpriseApp, {
              enterprise_id: enterpriseId,
              app_id: appId,
              status: Status.ACTIVE,
            }),
          );
        }
      }

      // Step 5: Provision OWNER role with full plan-scoped permissions, attach ONLY
      // OWNER to the new account creator, and clone non-owner default roles (e.g. EMPLOYEE)
      await this.provisionOwnerAndDefaultRoles(manager, {
        organizationId: savedOrg.id,
        enterpriseId,
        planId: chosenPlanId,
        planApps: planAppsList,
        creatorUserId: user.id,
      });

      // Step 6: Update User
      user.organization_id = savedOrg.id;
      user.enterprise_id = enterpriseId;
      user.plan_id = chosenPlanId;
      await manager.save(user);

      // Step 7: Create OrganizationSubscription (14-day trial on chosen plan)
      const trialEndDate = new Date();
      trialEndDate.setDate(trialEndDate.getDate() + 14);
      const subscription = manager.create(OrganizationSubscription, {
        organization_id: savedOrg.id,
        enterprise_id: enterpriseId,
        plan_id: chosenPlanId,
        billing_cycle: chosenPlan.billing_cycle_default ?? BillingCycle.MONTHLY,
        sub_status: SubscriptionStatus.TRIAL,
        is_trial: true,
        start_date: new Date(),
        end_date: trialEndDate,
        next_renewal_date: trialEndDate,
      });
      await manager.save(subscription);

      // Default payroll components (CTC, Basic Salary, PF Employee/Employer,
      // Special Allowance) are seeded lazily by
      // ComponentMasterService.ensureDefaultComponents() the first time the
      // org touches Payroll, not here — that's the single source of truth for
      // the full, correctly-linked default set (Basic Salary.calculate_from
      // -> CTC, etc). A standalone "Basic Salary" used to be created in this
      // step with no calculate_from and no accompanying CTC component, which
      // left orgs with a permanently broken percentage-of-CTC calculation
      // once ensureDefaultComponents() later reused this row by name instead
      // of creating a properly-linked one.

      // Step 8: Copy platform default departments to the new org
      const defaultDepts = await manager.find(Department, {
        where: { is_default: true, is_deleted: false },
      });
      for (const dept of defaultDepts) {
        const orgDept = manager.create(Department, {
          name: dept.name,
          code: dept.code,
          description: dept.description,
          icon: dept.icon,
          status: dept.status,
          enterprise_id: enterpriseId,
          organization_id: savedOrg.id,
          is_default: false,
          is_deleted: false,
        });
        await manager.save(orgDept);
      }

      // Step 9: Copy platform default designations to the new org
      const defaultDesigs = await manager.find(Designation, {
        where: { is_default: true, is_deleted: false },
      });
      for (const desig of defaultDesigs) {
        const orgDesig = manager.create(Designation, {
          title: desig.title,
          code: desig.code,
          description: desig.description,
          status: desig.status,
          enterprise_id: enterpriseId,
          organization_id: savedOrg.id,
          org_id: savedOrg.id,
          is_default: false,
          is_deleted: false,
        });
        await manager.save(orgDesig);
      }

      // Step 10: Seed starter letter categories & templates
      await seedStarterLetterContent(manager, {
        organizationId: savedOrg.id,
        enterpriseId,
      });

      // Step 11: Default attendance policy (9–6, Sat/Sun off) as the org default
      await seedDefaultAttendancePolicy(manager, {
        organizationId: savedOrg.id,
        enterpriseId,
        modifiedBy: user.id,
      });

      await queryRunner.commitTransaction();
      this.logger.log(
        `Company setup completed successfully for org: ${savedOrg.id}`,
      );

      return this.authService.buildAuthResponse(user);
    } catch (error) {
      await queryRunner.rollbackTransaction();
      this.logger.error(
        `Failed to setup company for user ${userId}: ${error.message}`,
        error.stack,
      );
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  private async resolvePlanApps(
    manager: EntityManager,
    planId: string,
  ): Promise<App[]> {
    const planApps = await manager.find(PlanApp, {
      where: { plan_id: planId, is_active: true, status: Status.ACTIVE },
    });
    let appIds = [...new Set(planApps.map((pa) => pa.app_id))];

    if (appIds.length === 0) {
      const enabledPlanModules = await manager.find(PlanModule, {
        where: { plan_id: planId, enabled: true, status: Status.ACTIVE },
      });
      const modIds = enabledPlanModules.map((pm) => pm.module_id);
      if (modIds.length > 0) {
        const mods = await manager.find(AppModule, {
          where: { id: In(modIds), status: Status.ACTIVE },
        });
        appIds = [...new Set(mods.map((m) => m.app_id))];
      }
    }

    const apps = appIds.length
      ? await manager.find(App, {
          where: { id: In(appIds), status: Status.ACTIVE },
          order: { priority: 'ASC' },
        })
      : await manager.find(App, {
          where: { status: Status.ACTIVE },
          order: { priority: 'ASC' },
        });

    if (apps.length === 0) {
      throw new NotFoundException(
        'No active applications found for the selected plan. Setup incomplete.',
      );
    }
    return apps;
  }

  private async provisionOwnerAndDefaultRoles(
    manager: EntityManager,
    params: {
      organizationId: string;
      enterpriseId: string;
      planId: string;
      planApps: App[];
      creatorUserId: string;
    },
  ): Promise<Role> {
    const { organizationId, enterpriseId, planId, planApps, creatorUserId } =
      params;
    const planAppIds = planApps.map((a) => a.id);
    const primaryApp =
      planApps.find((a) => a.name.toUpperCase() === 'ADMIN') ?? planApps[0];

    const platformRoles = await manager.find(Role, {
      where: {
        is_system_role: true,
        status: Status.ACTIVE,
        organization_id: IsNull(),
      },
    });

    const ownerTemplate = platformRoles.find(
      (r) =>
        (r.code ?? '').toUpperCase() === 'OWNER' ||
        r.name.toUpperCase() === 'OWNER',
    );

    const ownerRole = manager.create(Role, {
      name: 'OWNER',
      code: 'OWNER',
      app_id: primaryApp.id,
      enterprise_id: enterpriseId,
      organization_id: organizationId,
      is_system_role: true,
      is_default: false,
      status: Status.ACTIVE,
      description:
        ownerTemplate?.description ||
        'Organization owner with full access to all features included in the chosen plan',
    });
    const savedOwnerRole = await manager.save(ownerRole);

    for (const appId of planAppIds) {
      await manager.save(
        manager.create(RoleApp, {
          role_id: savedOwnerRole.id,
          app_id: appId,
        }),
      );
    }

    await this.grantPlanPermissionsToOwnerRole(
      manager,
      savedOwnerRole.id,
      planId,
      planAppIds,
    );

    await manager.save(
      manager.create(UserRoleMap, {
        user_id: creatorUserId,
        role_id: savedOwnerRole.id,
        organization_id: organizationId,
      }),
    );

    // Clone remaining platform default roles (e.g. EMPLOYEE) for future org members
    const defaultMemberRoles = platformRoles.filter((r) => {
      if (!r.is_default || !planAppIds.includes(r.app_id)) return false;
      const roleKey = (r.code ?? r.name ?? '').toUpperCase();
      return roleKey !== 'OWNER' && roleKey !== 'SUPER_ADMIN';
    });

    for (const platformRole of defaultMemberRoles) {
      const clonedRole = await manager.save(
        manager.create(Role, {
          name: platformRole.name,
          code: platformRole.code ?? platformRole.name,
          app_id: platformRole.app_id,
          enterprise_id: enterpriseId,
          organization_id: organizationId,
          is_system_role: false,
          is_default: false,
          status: Status.ACTIVE,
          description: `Cloned from platform default ${platformRole.name} role`,
        }),
      );

      const platformPermissions = await manager.find(ModuleAccess, {
        where: { role_id: platformRole.id },
      });
      if (platformPermissions.length > 0) {
        const clonedPerms = platformPermissions.map((perm) =>
          manager.create(ModuleAccess, {
            role_id: clonedRole.id,
            module_id: perm.module_id,
            action_id: perm.action_id,
            access_flag: perm.access_flag,
          }),
        );
        await manager.save(ModuleAccess, clonedPerms);
      }

      const platformRoleApps = await manager.find(RoleApp, {
        where: { role_id: platformRole.id },
      });
      for (const ra of platformRoleApps) {
        if (planAppIds.includes(ra.app_id)) {
          await manager.save(
            manager.create(RoleApp, {
              role_id: clonedRole.id,
              app_id: ra.app_id,
            }),
          );
        }
      }
    }

    // Every organisation needs a self-service Employee role: new hires are
    // mapped to it, and without it they cannot sign in.
    await ensureDefaultEmployeeRole(manager, {
      organizationId,
      enterpriseId,
      planId,
    });

    return savedOwnerRole;
  }

  private async grantPlanPermissionsToOwnerRole(
    manager: EntityManager,
    ownerRoleId: string,
    planId: string,
    planAppIds: string[],
  ): Promise<void> {
    if (!planAppIds.length) return;

    const [modules, actions, planModules, planModuleActions] =
      await Promise.all([
        manager.find(AppModule, {
          where: { app_id: In(planAppIds), status: Status.ACTIVE },
        }),
        manager.find(Action, { where: { status: Status.ACTIVE } }),
        manager.find(PlanModule, {
          where: { plan_id: planId, status: Status.ACTIVE },
        }),
        manager.find(PlanModuleAction, {
          where: { plan_id: planId, status: Status.ACTIVE },
        }),
      ]);

    if (!modules.length || !actions.length) return;

    const hasExplicitPlanModules = planModules.length > 0;
    const enabledModuleIds = new Set(
      planModules.filter((pm) => pm.enabled).map((pm) => pm.module_id),
    );

    const actionsByModule = new Map<string, PlanModuleAction[]>();
    for (const pma of planModuleActions) {
      const list = actionsByModule.get(pma.module_id) ?? [];
      list.push(pma);
      actionsByModule.set(pma.module_id, list);
    }

    const activeActionIds = new Set(actions.map((a) => a.id));
    const accessEntities: ModuleAccess[] = [];

    for (const mod of modules) {
      if (hasExplicitPlanModules && !enabledModuleIds.has(mod.id)) {
        continue;
      }

      const modulePlanActions = actionsByModule.get(mod.id) ?? [];
      const targetActionIds =
        modulePlanActions.length > 0
          ? modulePlanActions
              .filter(
                (pma) => pma.enabled && activeActionIds.has(pma.action_id),
              )
              .map((pma) => pma.action_id)
          : actions.map((a) => a.id);

      for (const actionId of new Set(targetActionIds)) {
        accessEntities.push(
          manager.create(ModuleAccess, {
            role_id: ownerRoleId,
            module_id: mod.id,
            action_id: actionId,
            access_flag: true,
          }),
        );
      }
    }

    if (accessEntities.length > 0) {
      await manager.save(ModuleAccess, accessEntities);
    }
  }

  async findAll(user?: LoggedInUser): Promise<Organization[]> {
    this.logger.log('Fetching organizations');
    if (user && !user.isPlatformAdmin) {
      if (user.enterpriseId) {
        return this.organizationRepository.findByEnterpriseId(
          user.enterpriseId,
        );
      }
      if (user.organizationId) {
        const org = await this.organizationRepository.findById(
          user.organizationId,
        );
        return org ? [org] : [];
      }
      return [];
    }
    return this.organizationRepository.findAll();
  }

  async findOne(id: string, user?: LoggedInUser): Promise<Organization> {
    this.logger.log(`Fetching organization: ${id}`);

    const organization = await this.organizationRepository.findById(id);

    if (!organization) {
      throw new NotFoundException(`Organization with ID '${id}' not found`);
    }

    if (user && !user.isPlatformAdmin) {
      const sameEnterprise =
        Boolean(user.enterpriseId) &&
        organization.enterprise_id === user.enterpriseId;
      const sameOrg =
        Boolean(user.organizationId) && organization.id === user.organizationId;
      if (!sameEnterprise && !sameOrg) {
        throw new ForbiddenException(
          'You do not have access to this organization',
        );
      }
    }

    return organization;
  }

  async findByName(name: string, _user?: LoggedInUser): Promise<Organization> {
    this.logger.log(`Fetching organization: ${name}`);

    const organization = await this.organizationRepository.findByName(name);

    if (!organization) {
      throw new NotFoundException(`Organization with name '${name}' not found`);
    }

    return organization;
  }

  async findByEnterpriseId(
    enterpriseId: string,
    user?: LoggedInUser,
  ): Promise<Organization[]> {
    this.logger.log(`Fetching organizations for enterprise: ${enterpriseId}`);

    await this.enterpriseService.findOneById(enterpriseId, user);

    return this.organizationRepository.findByEnterpriseId(enterpriseId);
  }

  async update(
    id: string,
    updateOrganizationDto: UpdateOrganizationDto,
    user?: LoggedInUser,
  ): Promise<Organization> {
    this.logger.log(`Updating organization: ${id}`);

    const existing = await this.findOne(id, user);
    this.auditContext.setPreValue(
      existing as unknown as Record<string, unknown>,
    );

    if (updateOrganizationDto.enterprise_id) {
      await this.enterpriseService.findOneById(
        updateOrganizationDto.enterprise_id,
        user,
      );
    }

    const updatedOrganization = await this.organizationRepository.update(
      id,
      updateOrganizationDto,
    );

    if (!updatedOrganization) {
      throw new NotFoundException(
        `Organization with ID '${id}' not found after update`,
      );
    }

    this.logger.log(`Organization updated successfully: ${id}`);
    return updatedOrganization;
  }

  async remove(id: string, user?: LoggedInUser): Promise<void> {
    this.logger.log(`Deleting organization: ${id}`);

    const existing = await this.findOne(id, user);
    this.auditContext.setPreValue(
      existing as unknown as Record<string, unknown>,
    );

    const deleted = await this.organizationRepository.delete(id);

    if (!deleted) {
      throw new NotFoundException(
        `Failed to delete organization with ID '${id}'`,
      );
    }

    this.logger.log(`Organization deleted successfully: ${id}`);
  }
  async getStats(
    id: string,
    user?: LoggedInUser,
  ): Promise<{ employee_count: number }> {
    await this.findOne(id, user);
    const employee_count = await this.dataSource
      .getRepository(User)
      .count({ where: { organization_id: id } });
    return { employee_count };
  }

  async debugUser(email: string): Promise<any> {
    const user = await this.userRepository.findByEmail(email);
    if (!user) return { error: 'User not found' };

    const org = user.organization_id
      ? await this.organizationRepository.findById(user.organization_id)
      : null;

    return {
      user: {
        id: user.id,
        email: user.email,
        enterprise_id: user.enterprise_id,
        organization_id: user.organization_id,
        is_platform_admin: user.is_platform_admin,
        status: user.status,
      },
      org: org
        ? {
            id: org.id,
            name: org.name,
            enterprise_id: org.enterprise_id,
          }
        : null,
    };
  }

  async repairEnterpriseIds(): Promise<any> {
    const logs: string[] = [];
    const addLog = (msg: string) => {
      this.logger.log(msg);
      logs.push(msg);
    };

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const manager = queryRunner.manager;

      // 1. Log specifically for b10@admin.com
      const targetUser = await manager.findOne(User, {
        where: { email: 'b10@admin.com' },
      });
      if (targetUser) {
        addLog(
          `Target User: ${targetUser.email}, EntID: ${targetUser.enterprise_id}, OrgID: ${targetUser.organization_id}`,
        );
        const targetOrg = await manager.findOne(Organization, {
          where: { id: targetUser.organization_id },
        });
        if (targetOrg) {
          addLog(
            `Target Org: ${targetOrg.name}, EntID: ${targetOrg.enterprise_id}`,
          );
        } else {
          addLog(
            `Target Org NOT FOUND for OrgID: ${targetUser.organization_id}`,
          );
        }
      } else {
        addLog(`Target User b10@admin.com NOT FOUND`);
      }

      // 2. Log all organizations for debugging
      const allOrgs = await manager.find(Organization);
      addLog(`Total organizations in DB: ${allOrgs.length}`);

      // 3. Find organizations missing enterprise_id
      const orgs = await manager.find(Organization, {
        where: { enterprise_id: IsNull() },
      });

      addLog(`Found ${orgs.length} organizations missing enterprise_id`);

      for (const org of orgs) {
        const enterprise = manager.create(Enterprise, {
          name: org.name,
          domain: org.subdomain || org.name.toLowerCase().replace(/ /g, '-'),
          status: Status.ACTIVE,
        });
        const savedEnterprise = await manager.save(enterprise);

        await manager.update(Organization, org.id, {
          enterprise_id: savedEnterprise.id,
        });

        await manager.update(
          User,
          { organization_id: org.id },
          { enterprise_id: savedEnterprise.id },
        );

        await manager.update(
          UserProfile,
          { organization_id: org.id },
          { enterprise_id: savedEnterprise.id },
        );

        addLog(`Linked Org ${org.name} to Enterprise ${savedEnterprise.id}`);
      }

      // 4. Find users missing enterprise_id but have organization_id
      const usersToSync = await manager.find(User, {
        where: {
          enterprise_id: IsNull(),
          organization_id: Not(IsNull()) as any,
        },
      });

      addLog(
        `Found ${usersToSync.length} users missing enterprise_id but have org_id`,
      );

      for (const u of usersToSync) {
        const org = await manager.findOne(Organization, {
          where: { id: u.organization_id },
        });
        if (org && org.enterprise_id) {
          await manager.update(User, u.id, {
            enterprise_id: org.enterprise_id,
          });
          if (u.user_profile_id) {
            await manager.update(UserProfile, u.user_profile_id, {
              enterprise_id: org.enterprise_id,
            });
          }
          addLog(`Synced User ${u.email} with Enterprise ${org.enterprise_id}`);
        }
      }

      await queryRunner.commitTransaction();
      return {
        success: true,
        logs,
        fixedOrgs: orgs.length,
        syncedUsers: usersToSync.length,
      };
    } catch (error) {
      await queryRunner.rollbackTransaction();
      addLog(`Repair failed: ${error.message}`);
      return { success: false, error: error.message, logs };
    } finally {
      await queryRunner.release();
    }
  }
}
