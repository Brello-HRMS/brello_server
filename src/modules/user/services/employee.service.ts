import {
  Injectable,
  NotFoundException,
  ConflictException,
  Logger,
  BadRequestException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { DataSource, EntityManager, IsNull } from 'typeorm';
import * as bcrypt from 'bcrypt';

import { UserRepository } from '../repositories/user.repository';
import { UserProfileRepository } from '../repositories/user-profile.repository';
import { UserEducationRepository } from '../repositories/user-education.repository';
import { UserExperienceRepository } from '../repositories/user-experience.repository';
import { UserAssetsRepository } from '../repositories/user-assets.repository';
import { UserGovInfoRepository } from '../repositories/user-gov-info.repository';
import { UserBankInfoRepository } from '../repositories/user-bank-info.repository';
import { UserEmergencyPersonRepository } from '../repositories/user-emergency-person.repository';
import { UserDocumentRepository } from '../repositories/user-document.repository';
import { EmployeeOffboardingRepository } from '../repositories/offboarding.repository';
import { AuditLogRepository } from '../repositories/audit-log.repository';

import {
  CreateEmployeeDto,
  UpdateEmployeeBasicDto,
  UpdateEmployeeProfileDto,
  AddEducationDto,
  AddExperienceDto,
  AddAssetDto,
  UpdateGovInfoDto,
  UpdateBankInfoDto,
  AddDocumentDto,
  UpdateEmergencyContactDto,
  EmployeeExitDto,
  InitiateOffboardingDto,
  UpdateOffboardingDto,
  UploadDocumentsDto,
  UpdatePayrollInfoDto,
  UpdateSystemAccessDto,
} from '../dto';

import { User } from '../entities/user.entity';
import { UserProfile } from '../entities/user-profile.entity';
import { UserEmergencyPerson } from '../entities/user-emergency-person.entity';
import { EmployeeOffboarding } from '../entities/offboarding.entity';
import { LeaveBalance } from '../../leave-balance/entities/leave-balance.entity';
import { LeaveConfig } from '../../leave-config/entities/leave-config.entity';
import { LeaveType } from '../../leave-config/entities/leave-type.entity';
import { AttendanceRecord } from '../../attendance/entities/attendance-record.entity';
import { Holiday } from '../../holiday/entities/holiday.entity';
import { Status } from '../../../common/enums';
import {
  EmployeeStatus,
  ExitType,
  UserType,
  EmergencyRelation,
  DocumentCategory,
} from '../enums/user.enum';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { ListEmployeesDto } from '../dto/list-employees.dto';
import { PaginatedResponse } from '../../../common/dto/pagination.dto';
import { ListingHelper } from '../../../common/utils/listing.helper';
import { SearchIndexingService } from '../../global-search/services/search-indexing.service';
import { DocumentService } from '../../document/services/document.service';
import { FolderType } from '../../document/enums/document.enum';
import { Document } from '../../document/entities/document.entity';
import { NotificationService } from '../../notification/services/notification.service';
import { NotificationType } from '../../../common/enums/notification-type.enum';
import { NotificationEventType } from '../../../common/enums/notification-event-type.enum';
import { ConfigService } from '@nestjs/config';
import { Inject } from '@nestjs/common';
import { AUDIT_SERVICE_TOKEN } from '../../audit/interfaces/audit-service.interface';
import type { IAuditService } from '../../audit/interfaces/audit-service.interface';
import { AuditLogModule } from '../../audit/enums/audit-log-module.enum';
import { AuditAction } from '../../audit/enums/audit-action.enum';
import { AuditContextService } from '../../audit/services/audit-context.service';

import { LeaveBalanceService } from '../../leave-balance/services/leave-balance.service';
import { Role } from '../../role/entities/role.entity';
import { UserRoleMap } from '../../rbac/entities/user-role-map.entity';
import { PermissionResolverService } from '../../rbac/services/permission-resolver.service';

@Injectable()
export class EmployeeService {
  private readonly logger = new Logger(EmployeeService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly userRepository: UserRepository,
    private readonly profileRepository: UserProfileRepository,
    private readonly educationRepository: UserEducationRepository,
    private readonly experienceRepository: UserExperienceRepository,
    private readonly assetsRepository: UserAssetsRepository,
    private readonly govInfoRepository: UserGovInfoRepository,
    private readonly bankInfoRepository: UserBankInfoRepository,
    private readonly emergencyRepository: UserEmergencyPersonRepository,
    private readonly documentRepository: UserDocumentRepository,
    private readonly offboardingRepository: EmployeeOffboardingRepository,
    private readonly auditLogRepository: AuditLogRepository,
    private readonly searchIndexingService: SearchIndexingService,
    private readonly documentService: DocumentService,
    private readonly notificationService: NotificationService,
    private readonly configService: ConfigService,
    @Inject(AUDIT_SERVICE_TOKEN)
    private readonly auditService: IAuditService,
    private readonly auditContext: AuditContextService,
    private readonly leaveBalanceService: LeaveBalanceService,
    @Optional()
    private readonly permissionResolver?: PermissionResolverService,
  ) {}

  private async ensureRoleAssigned(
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

  // Convert blank strings on a unique-constrained payload to null so empty values
  // don't collide on Postgres unique indexes (which treat '' as a distinct value).
  private nullifyBlanks<T extends Record<string, any>>(input: T): T {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(input)) {
      out[k] = typeof v === 'string' && v.trim() === '' ? null : v;
    }
    return out as T;
  }

  private buildDocumentUrl(doc: Document | null | undefined): string | null {
    if (!doc) return null;
    return this.documentService.buildViewUrl(doc);
  }

  private async createAuditLog(
    actorId: string,
    action: string,
    oldValue: any,
    newValue: any,
    targetId: string,
    targetType: string,
  ) {
    await this.auditLogRepository.save({
      actor_id: actorId,
      action,
      old_value: oldValue,
      new_value: newValue,
      target_id: targetId,
      target_type: targetType,
    });
  }

  async createEmployee(
    dto: CreateEmployeeDto,
    enterpriseId?: string,
    organizationId?: string,
    actorId?: string,
  ): Promise<any> {
    this.logger.log(`Creating employee aggregate for: ${dto.email}`);

    // Pre-flight validation
    const emailExistsInUsers = await this.userRepository.emailExists(dto.email);
    if (emailExistsInUsers) {
      throw new ConflictException(
        `User with email '${dto.email}' already exists.`,
      );
    }

    // Phone uniqueness check only if provided
    if (dto.phone) {
      const phoneExistsInUsers = await this.userRepository.phoneExists(
        dto.phone,
      );
      if (phoneExistsInUsers) {
        throw new ConflictException(
          `User with phone '${dto.phone}' already exists.`,
        );
      }
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {

      // 1. Create Profile First
      const profileInstance = queryRunner.manager.create(UserProfile, {
        employee_id: dto.profile?.employeeId,
        type: dto.profile?.type || UserType.EMPLOYEE,
        email: dto.email,
        phone: dto.phone,
        dob: dto.profile?.dob ? new Date(dto.profile.dob) : undefined,
        gender: dto.profile?.gender,
        marital_status: dto.profile?.maritalStatus,
        joining_date: dto.profile?.joiningDate
          ? new Date(dto.profile.joiningDate)
          : undefined,
        employment_type: dto.profile?.employmentType,
        work_location: dto.profile?.workLocation,
        blood_group: dto.profile?.bloodGroup,
        notice_period: dto.profile?.noticePeriod ?? 30,
        current_salary: dto.profile?.currentSalary,
        present_address: dto.profile?.address,
        enterprise_id: enterpriseId || dto.enterprise_id,
        organization_id: organizationId || dto.organization_id,
        employee_status: EmployeeStatus.DRAFT,
        status: Status.ACTIVE,
      });

      const savedProfile = await queryRunner.manager.save(profileInstance);

      // 2. Create User with Profile Link
      const userInstance = queryRunner.manager.create(User, {
        first_name: dto.firstName,
        middle_name: dto.middleName,
        last_name: dto.lastName,
        email: dto.email,
        phone: dto.phone,
        enterprise_id: enterpriseId || dto.enterprise_id,
        organization_id: organizationId || dto.organization_id,
        reports_to_id: dto.reportsTo,
        department_id: dto.departmentId,
        designation_id: dto.designationId,
        user_profile_id: savedProfile.id,
        status: Status.PENDING,
      });

      const savedUser = await queryRunner.manager.save(userInstance);

      // 3. Handle Emergency Contact
      if (dto.profile?.emergencyContact) {
        const emergencyInstance = queryRunner.manager.create(
          UserEmergencyPerson,
          {
            name: 'Primary Contact',
            phone: dto.profile.emergencyContact,
            relation: EmergencyRelation.RELATIVE,
            email: 'unknown@example.com',
            user_profile_id: savedProfile.id,
            enterprise_id: enterpriseId || dto.enterprise_id,
            organization_id: organizationId || dto.organization_id,
            status: Status.ACTIVE,
          },
        );
        await queryRunner.manager.save(emergencyInstance);
      }

      // 4. Assign default EMPLOYEE role so user can log in immediately once invited/active
      await this.ensureRoleAssigned(
        savedUser.id,
        organizationId || dto.organization_id,
        undefined,
        queryRunner.manager,
      );

      await queryRunner.commitTransaction();

      this.logger.log(
        `Created employee aggregate successfully. User ID: ${savedUser.id}`,
      );

      const resolvedEnterpriseId = enterpriseId ?? dto.enterprise_id ?? '';
      const resolvedOrganizationId =
        organizationId ?? dto.organization_id ?? '';
      if (resolvedEnterpriseId) {
        this.searchIndexingService.indexEmployee(
          savedUser,
          resolvedEnterpriseId,
          resolvedOrganizationId,
        );
      }

      if (actorId && resolvedEnterpriseId) {
        void this.auditService.log({
          actor_id: actorId,
          enterprise_id: resolvedEnterpriseId,
          organization_id: resolvedOrganizationId,
          is_platform_admin: false,
          module: AuditLogModule.EMPLOYEE,
          action: AuditAction.CREATE,
          entity_type: 'user',
          entity_id: savedUser.id,
          entity_display_name:
            `${dto.firstName ?? ''} ${dto.lastName ?? ''}`.trim() || dto.email,
          new_value: {
            email: dto.email,
            department_id: dto.departmentId,
            designation_id: dto.designationId,
          },
        });
      }

      return {
        id: savedUser.id,
        employeeId: dto.profile?.employeeId,
        status: savedUser.status,
        createdAt: savedUser.created_at,
      };
    } catch (err) {
      await queryRunner.rollbackTransaction();
      this.logger.error(`Failed to create employee: ${(err as Error).message}`);
      if (err.code === '23505') {
        throw new ConflictException(
          'A unique constraint failed. Check employeeId or other unique fields.',
        );
      }
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  private async canViewEmployeeProfile(
    requester: LoggedInUser,
  ): Promise<boolean> {
    if (requester.isPlatformAdmin) return true;
    if (!this.permissionResolver) return false;
    const checks: [string, string][] = [
      ['ACCESS_USERS', 'view'],
      ['EMP_PROFILE', 'view'],
      ['EMP_PROFILE_ADMIN', 'view'],
      ['EMP_DIRECTORY', 'view'],
    ];
    for (const [mod, act] of checks) {
      if (await this.permissionResolver.hasPermission(requester, mod, act)) {
        return true;
      }
    }
    return false;
  }

  async getEmployeeAggregate(
    id: string,
    requester?: LoggedInUser,
  ): Promise<any> {
    const user = await this.userRepository.findById(id);
    if (!user) {
      throw new NotFoundException(`Employee with ID '${id}' not found`);
    }

    if (requester && !requester.isPlatformAdmin) {
      if (
        requester.organizationId &&
        user.organization_id &&
        user.organization_id !== requester.organizationId
      ) {
        throw new ForbiddenException(
          'You do not have access to this employee.',
        );
      }
      if (
        requester.userId !== id &&
        !(await this.canViewEmployeeProfile(requester))
      ) {
        throw new ForbiddenException(
          'You do not have permission to view this profile.',
        );
      }
    }

    let profileData: UserProfile | null = null;
    if (user.user_profile_id) {
      // Assuming findById on profile repo handles relations
      profileData = await this.profileRepository.findByUserId(user.id);
    }

    let roles: Array<{ id: string; name: string; code?: string | null }> = [];
    try {
      if (this.dataSource?.getRepository) {
        const urmRepo = this.dataSource.getRepository(UserRoleMap);
        const roleMaps = await urmRepo.find({
          where: {
            user_id: user.id,
            ...(user.organization_id
              ? { organization_id: user.organization_id }
              : {}),
          },
          relations: ['role'],
        });
        roles = roleMaps
          .filter((m) => m.role && m.role.status === Status.ACTIVE)
          .map((m) => ({
            id: m.role.id,
            name: m.role.name,
            code: m.role.code ?? null,
          }));
      }
    } catch {
      roles = [];
    }

    return {
      id: user.id,
      firstName: user.first_name,
      middleName: user.middle_name ?? null,
      lastName: user.last_name,
      email: user.email,
      phone: user.phone,
      status: user.status,
      reportsTo: user.reports_to_id,
      departmentId: user.department_id ?? null,
      designationId: user.designation_id ?? null,
      department: user.department
        ? { id: user.department.id, name: user.department.name }
        : null,
      designation: user.designation
        ? { id: user.designation.id, title: user.designation.title }
        : null,
      roles,
      avatar: this.buildDocumentUrl(profileData?.photo),
      profile: profileData
        ? {
            employeeId: profileData.employee_id,
            type: profileData.type,
            employeeStatus: profileData.employee_status,
            dob: profileData.dob,
            gender: profileData.gender,
            maritalStatus: profileData.marital_status,
            bloodGroup: profileData.blood_group,
            employmentType: profileData.employment_type,
            workLocation: profileData.work_location,
            workModel: profileData.work_location,
            address: profileData.present_address,
            presentAddress: profileData.present_address,
            permanentAddress: profileData.permanent_address,
            joiningDate: profileData.joining_date,
            probationPeriod: profileData.probation_period,
            noticePeriod: profileData.notice_period,
            currentSalary: profileData.current_salary,
            annualCtc: profileData.annual_ctc,
            monthlyGross: profileData.monthly_gross,
            allowances: profileData.allowances,
            bonus: profileData.bonus,
            totalCtc: profileData.total_ctc,
            taxRegime: profileData.tax_regime,
          }
        : null,
      education: profileData?.educations || [],
      experience: profileData?.experiences || [],
      assets: profileData?.assets || [],
      documents: (profileData?.documents || []).map((doc) => ({
        ...doc,
        size: doc.document?.size ?? null,
        mimeType: doc.document?.mime_type ?? null,
        url: doc.document ? this.buildDocumentUrl(doc.document) : null,
      })),
      bankInfo: profileData?.bank_info || {},
      govInfo: profileData?.gov_info || {},
      emergencyContact: profileData?.emergency_contacts || [],
    };
  }

  async getProfileCompletion(id: string): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    const sections = [
      {
        name: 'personal_details',
        check: () => !!profile.dob && !!profile.gender,
      },
      {
        name: 'employment_details',
        check: () => !!profile.joining_date && !!profile.employment_type,
      },
      {
        name: 'bank_details',
        check: () => !!profile.bank_info?.account_number,
      },
      {
        name: 'gov_info',
        check: () => !!profile.gov_info?.pan || !!profile.gov_info?.aadhaar,
      },
      {
        name: 'documents',
        check: () => profile.documents && profile.documents.length > 0,
      },
    ];

    const missing_sections = sections
      .filter((s) => !s.check())
      .map((s) => s.name);
    const completion_percentage =
      ((sections.length - missing_sections.length) / sections.length) * 100;

    return {
      completion_percentage: Math.round(completion_percentage),
      missing_sections,
    };
  }

  async listEmployees(
    user: LoggedInUser,
    query: ListEmployeesDto,
  ): Promise<PaginatedResponse<any>> {
    this.logger.log(`User ${user.userId} is listing employees`);

    const qb = this.userRepository.getListingQueryBuilder('user');

    if (query.departmentId) {
      qb.andWhere('user.department_id = :deptId', {
        deptId: query.departmentId,
      });
    }

    if (query.designationId) {
      qb.andWhere('user.designation_id = :desigId', {
        desigId: query.designationId,
      });
    }

    if (query.status) {
      qb.andWhere('user.status = :status', { status: query.status });
    } else {
      qb.andWhere('user.status != :deleted', { deleted: Status.DELETED });
    }

    if (query.employeeStatus) {
      qb.andWhere('profile.employee_status = :empStatus', {
        empStatus: query.employeeStatus,
      });
    }

    const response = await ListingHelper.apply(qb, query, user, {
      searchFields: ['first_name', 'last_name', 'email'],
      filterFields: ['status'],
      alias: 'user',
    });

    const items = response.data.map((userInstance) => {
      const avatarUrl = this.buildDocumentUrl(userInstance.user_profile?.photo);

      return {
        id: userInstance.id,
        firstName: userInstance.first_name,
        middleName: userInstance.middle_name ?? null,
        lastName: userInstance.last_name,
        email: userInstance.email,
        phone: userInstance.phone ?? null,
        department: userInstance.department?.name ?? null,
        departmentId: userInstance.department_id ?? null,
        designation: userInstance.designation?.title ?? null,
        designationId: userInstance.designation_id ?? null,
        status: userInstance.status,
        employeeStatus: userInstance.user_profile?.employee_status ?? null,
        dob: userInstance.user_profile?.dob ?? null,
        reportsToId: userInstance.reports_to_id ?? null,
        avatar: avatarUrl,
        memberAvatars: avatarUrl ? [avatarUrl] : [],
      };
    });

    return {
      ...response,
      data: items,
    };
  }

  async getDropdown(
    user: LoggedInUser,
  ): Promise<{ name: string; id: string; profile: UserProfile | undefined }[]> {
    this.logger.log(`User ${user.userId} is fetching employee dropdown`);

    const employees = await this.userRepository.getDropdownList(
      user.organizationId,
    );

    return employees.map((emp) => ({
      name: [emp.first_name, emp.middle_name, emp.last_name]
        .filter(Boolean)
        .join(' '),
      id: emp.id!,
      profile: emp.user_profile,
    }));
  }

  async updateBasicInfo(id: string, dto: UpdateEmployeeBasicDto): Promise<any> {
    const user = await this.userRepository.findById(id);
    if (!user) throw new NotFoundException('Employee not found');

    const updateData: Partial<User> = {};
    if (dto.firstName) updateData.first_name = dto.firstName;
    if (dto.lastName) updateData.last_name = dto.lastName;
    if (dto.middleName) updateData.middle_name = dto.middleName;
    if (dto.phone) updateData.phone = dto.phone;
    if (dto.reportsTo) updateData.reports_to_id = dto.reportsTo;
    if (dto.departmentId) updateData.department_id = dto.departmentId;
    if (dto.designationId) updateData.designation_id = dto.designationId;

    const updatedUser = await this.userRepository.update(id, updateData);

    if (dto.phone && user.user_profile_id) {
      await this.profileRepository.update(user.user_profile_id, {
        phone: dto.phone,
      });
    }

    const nameChanged = dto.firstName || dto.lastName || dto.middleName;
    if (nameChanged && updatedUser && updatedUser.enterprise_id) {
      this.searchIndexingService.indexEmployee(
        updatedUser,
        updatedUser.enterprise_id,
        updatedUser.organization_id ?? '',
      );
    }

    void this.notifyEmploymentProfileChange(user, updatedUser, dto);

    return { success: true };
  }

  async updateProfile(id: string, dto: UpdateEmployeeProfileDto): Promise<any> {
    const user = await this.userRepository.findById(id);
    if (!user || !user.user_profile_id)
      throw new NotFoundException('Employee or Profile not found');

    const updateData: Partial<UserProfile> = {};
    if (dto.dob) updateData.dob = new Date(dto.dob);
    if (dto.gender) updateData.gender = dto.gender;
    if (dto.maritalStatus) updateData.marital_status = dto.maritalStatus;
    if (dto.joiningDate) updateData.joining_date = new Date(dto.joiningDate);
    if (dto.employmentDate)
      updateData.employment_date = new Date(dto.employmentDate);
    if (dto.employmentType) updateData.employment_type = dto.employmentType;
    if (dto.workLocation) updateData.work_location = dto.workLocation;
    if (dto.bloodGroup) updateData.blood_group = dto.bloodGroup;
    if (dto.probationPeriod) updateData.probation_period = dto.probationPeriod;
    if (dto.notes) updateData.notes = dto.notes;
    if (dto.noticePeriod !== undefined)
      updateData.notice_period = dto.noticePeriod;
    if (dto.currentSalary) updateData.current_salary = dto.currentSalary;

    await this.profileRepository.update(user.user_profile_id, updateData);
    return { success: true };
  }

  async updatePersonalDetails(
    id: string,
    dto: UpdateEmployeeProfileDto,
    actorId: string,
  ): Promise<any> {
    const user = await this.userRepository.findById(id);
    if (!user || !user.user_profile_id)
      throw new NotFoundException('Employee or Profile not found');

    const profile = await this.profileRepository.findByUserId(id);
    const oldValue = JSON.parse(JSON.stringify(profile));
    this.auditContext.setPreValue(
      profile as unknown as Record<string, unknown>,
    );

    const updateData: Partial<UserProfile> = {};
    if (dto.dob) updateData.dob = new Date(dto.dob);
    if (dto.gender) updateData.gender = dto.gender;
    if (dto.maritalStatus) updateData.marital_status = dto.maritalStatus;
    if (dto.bloodGroup) updateData.blood_group = dto.bloodGroup;
    if (dto.phone) updateData.phone = dto.phone;
    if (dto.presentAddress) updateData.present_address = dto.presentAddress;
    if (dto.permanentAddress)
      updateData.permanent_address = dto.permanentAddress;

    if (dto.phone) {
      await this.userRepository.update(id, { phone: dto.phone });
    }

    const updatedProfile = await this.profileRepository.update(
      user.user_profile_id,
      updateData,
    );

    await this.createAuditLog(
      actorId,
      'UPDATE_PERSONAL_DETAILS',
      oldValue,
      updatedProfile,
      id,
      'user',
    );

    return { success: true };
  }

  async updateEmploymentDetails(
    id: string,
    dto: UpdateEmployeeBasicDto & UpdateEmployeeProfileDto,
    actorId: string,
  ): Promise<any> {
    const user = await this.userRepository.findById(id);
    if (!user) throw new NotFoundException('Employee not found');

    const oldValue = JSON.parse(JSON.stringify(user));

    const userUpdate: Partial<User> = {};
    if (dto.departmentId) userUpdate.department_id = dto.departmentId;
    if (dto.designationId) userUpdate.designation_id = dto.designationId;
    if (dto.reportsTo) userUpdate.reports_to_id = dto.reportsTo;

    const updatedUser = await this.userRepository.update(id, userUpdate);

    if (user.user_profile_id) {
      const profileUpdate: any = {};
      if (dto.employmentType)
        profileUpdate.employment_type = dto.employmentType;
      if (dto.workLocation) profileUpdate.work_location = dto.workLocation;
      if (dto.joiningDate)
        profileUpdate.joining_date = new Date(dto.joiningDate);
      if (dto.currentSalary) profileUpdate.current_salary = dto.currentSalary;
      if (dto.employeeId) profileUpdate.employee_id = dto.employeeId;
      if (dto.probationPeriod)
        profileUpdate.probation_period = dto.probationPeriod;
      if (dto.notes) profileUpdate.additional_detail = dto.notes;

      await this.profileRepository.update(user.user_profile_id, profileUpdate);
    }

    await this.createAuditLog(
      actorId,
      'UPDATE_EMPLOYMENT_DETAILS',
      oldValue,
      updatedUser,
      id,
      'user',
    );

    void this.notifyEmploymentProfileChange(user, updatedUser, dto);

    return { success: true };
  }

  async updateSystemAccess(
    id: string,
    dto: UpdateSystemAccessDto,
    actorId: string,
  ): Promise<any> {
    const user = await this.userRepository.findById(id);
    if (!user) throw new NotFoundException('Employee not found');

    const oldValue = {
      assets: await this.assetsRepository.findByUserProfileId(
        user.user_profile_id,
      ),
    };

    let assignedRoleId: string | null = null;
    if (dto.roleId) {
      assignedRoleId = await this.ensureRoleAssigned(
        id,
        user.organization_id,
        dto.roleId,
      );
    }

    if (dto.assignedAssets) {
      // Clear existing assets and add new ones (Simplified)
      // await this.assetsRepository.softDelete({ user_profile_id: user.user_profile_id });
      for (const assetName of dto.assignedAssets) {
        await this.assetsRepository.create({
          name: assetName,
          user_profile_id: user.user_profile_id,
          enterprise_id: user.enterprise_id,
          organization_id: user.organization_id,
          status: Status.ACTIVE,
        });
      }
    }

    await this.createAuditLog(
      actorId,
      'UPDATE_SYSTEM_ACCESS',
      oldValue,
      {
        role_id: assignedRoleId ?? dto.roleId ?? null,
        assets: dto.assignedAssets,
      },
      id,
      'user',
    );

    return { success: true, roleId: assignedRoleId ?? dto.roleId ?? null };
  }

  async updatePayrollInformation(
    id: string,
    dto: UpdatePayrollInfoDto,
    actorId: string,
  ): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    const oldValue = {
      bank_info: profile.bank_info,
      gov_info: profile.gov_info,
      salary: {
        annual_ctc: profile.annual_ctc,
        monthly_gross: profile.monthly_gross,
        allowances: profile.allowances,
        bonus: profile.bonus,
        total_ctc: profile.total_ctc,
        tax_regime: profile.tax_regime,
      },
    };

    if (dto.bank_info) {
      await this.bankInfoRepository.upsert({
        ...this.nullifyBlanks({
          account_number: dto.bank_info.accountNumber,
          ifsc_code: dto.bank_info.ifscCode,
          bank_name: dto.bank_info.bankName,
        }),
        user_profile_id: profile.id,
        enterprise_id: profile.enterprise_id,
        organization_id: profile.organization_id,
        status: Status.ACTIVE,
      });
    }

    if (dto.gov_info) {
      await this.govInfoRepository.upsert({
        ...this.nullifyBlanks({
          pan: dto.gov_info.pan,
          aadhaar: dto.gov_info.aadhaar,
          uan: dto.gov_info.uan,
          esi: dto.gov_info.esi,
          passport: dto.gov_info.passport,
          driving_licence: dto.gov_info.drivingLicence,
        }),
        user_profile_id: profile.id,
        enterprise_id: profile.enterprise_id,
        organization_id: profile.organization_id,
        status: Status.ACTIVE,
      });
    }

    const profileUpdates: Partial<UserProfile> = {};
    if (dto.annualCtc) profileUpdates.annual_ctc = dto.annualCtc;
    if (dto.monthlyGross) profileUpdates.monthly_gross = dto.monthlyGross;
    if (dto.allowances) profileUpdates.allowances = dto.allowances;
    if (dto.bonus) profileUpdates.bonus = dto.bonus;
    if (dto.totalCtc) profileUpdates.total_ctc = dto.totalCtc;
    if (dto.taxRegime) profileUpdates.tax_regime = dto.taxRegime;

    if (Object.keys(profileUpdates).length > 0) {
      await this.profileRepository.update(profile.id, profileUpdates);
    }

    const updatedProfile = await this.validateProfileAccess(id);
    await this.createAuditLog(
      actorId,
      'UPDATE_PAYROLL_INFO',
      oldValue,
      {
        bank_info: updatedProfile.bank_info,
        gov_info: updatedProfile.gov_info,
        salary: {
          annual_ctc: updatedProfile.annual_ctc,
          monthly_gross: updatedProfile.monthly_gross,
          allowances: updatedProfile.allowances,
          bonus: updatedProfile.bonus,
          total_ctc: updatedProfile.total_ctc,
          tax_regime: updatedProfile.tax_regime,
        },
      },
      id,
      'user',
    );

    return { success: true };
  }

  // Education Endpoints
  async addEducation(id: string, dto: AddEducationDto): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    await this.educationRepository.create({
      school_name: dto.schoolName,
      degree: dto.degree,
      field_of_study: dto.fieldOfStudy,
      completion_date: new Date(dto.completionDate),
      completion_year: dto.completionYear,
      additional_detail: dto.additionalDetail,
      user_profile_id: profile.id,
      enterprise_id: profile.enterprise_id,
      organization_id: profile.organization_id,
      status: Status.ACTIVE,
    });
    return { success: true };
  }

  async updateEducation(
    id: string,
    educationId: string,
    dto: AddEducationDto,
  ): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    const existingEdu = await this.educationRepository.findById(educationId);
    if (!existingEdu) {
      throw new NotFoundException('Education record not found.');
    }
    if (existingEdu.user_profile_id !== profile.id) {
      throw new ForbiddenException(
        'You do not have permission to update this education record.',
      );
    }
    this.auditContext.setPreValue(
      existingEdu as unknown as Record<string, unknown>,
    );
    await this.educationRepository.update(educationId, {
      school_name: dto.schoolName,
      degree: dto.degree,
      field_of_study: dto.fieldOfStudy,
      completion_date: new Date(dto.completionDate),
      additional_detail: dto.additionalDetail,
    });
    return { success: true };
  }

  async deleteEducation(id: string, educationId: string): Promise<any> {
    const profile = await this.validateProfileAccess(id); // Ensures user exists
    const education = await this.educationRepository.findById(educationId);
    if (!education) {
      throw new NotFoundException('Education record not found.');
    }
    if (education.user_profile_id !== profile.id) {
      throw new ForbiddenException(
        'You do not have permission to delete this education record.',
      );
    }
    this.auditContext.setPreValue(
      education as unknown as Record<string, unknown>,
    );
    await this.educationRepository.softDelete(educationId);
    return { success: true };
  }

  // Experience Endpoints
  async addExperience(id: string, dto: AddExperienceDto): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    await this.experienceRepository.create({
      designation: dto.designation,
      company: dto.company,
      description: dto.description,
      from_date: new Date(dto.fromDate),
      to_date: dto.toDate ? new Date(dto.toDate) : undefined,
      is_current: dto.isCurrent || false,
      user_profile_id: profile.id,
      enterprise_id: profile.enterprise_id,
      organization_id: profile.organization_id,
      status: Status.ACTIVE,
    });
    return { success: true };
  }

  async updateExperience(
    id: string,
    experienceId: string,
    dto: AddExperienceDto,
  ): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    const existingExp = await this.experienceRepository.findById(experienceId);
    if (!existingExp) {
      throw new NotFoundException('Experience record not found.');
    }
    if (existingExp.user_profile_id !== profile.id) {
      throw new ForbiddenException(
        'You do not have permission to update this experience record.',
      );
    }
    this.auditContext.setPreValue(
      existingExp as unknown as Record<string, unknown>,
    );
    await this.experienceRepository.update(experienceId, {
      designation: dto.designation,
      company: dto.company,
      description: dto.description,
      from_date: new Date(dto.fromDate),
      to_date: dto.toDate ? new Date(dto.toDate) : undefined,
      is_current: dto.isCurrent || false,
    });
    return { success: true };
  }

  async deleteExperience(id: string, experienceId: string): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    const experience = await this.experienceRepository.findById(experienceId);
    if (!experience) {
      throw new NotFoundException('Experience record not found.');
    }
    if (experience.user_profile_id !== profile.id) {
      throw new ForbiddenException(
        'You do not have permission to delete this experience record.',
      );
    }
    this.auditContext.setPreValue(
      experience as unknown as Record<string, unknown>,
    );
    await this.experienceRepository.softDelete(experienceId);
    return { success: true };
  }

  // Asset Endpoints
  async addAsset(id: string, dto: AddAssetDto): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    await this.assetsRepository.create({
      name: dto.name,
      user_profile_id: profile.id,
      enterprise_id: profile.enterprise_id,
      organization_id: profile.organization_id,
      status: Status.ACTIVE,
    });
    return { success: true };
  }

  async deleteAsset(id: string, assetId: string): Promise<any> {
    await this.validateProfileAccess(id);
    await this.assetsRepository.softDelete(assetId);
    return { success: true };
  }

  // Gov Info
  async updateGovInfo(id: string, dto: UpdateGovInfoDto): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    await this.govInfoRepository.upsert({
      uan: dto.uan,
      aadhaar: dto.aadhaar,
      pan: dto.pan,
      esi: dto.esi,
      passport: dto.passport,
      driving_licence: dto.drivingLicence,
      user_profile_id: profile.id,
      enterprise_id: profile.enterprise_id,
      organization_id: profile.organization_id,
      status: Status.ACTIVE,
    });
    return { success: true };
  }

  // Bank Info
  async updateBankInfo(id: string, dto: UpdateBankInfoDto): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    await this.bankInfoRepository.upsert({
      account_number: dto.accountNumber,
      ifsc_code: dto.ifscCode,
      bank_name: dto.bankName,
      user_profile_id: profile.id,
      enterprise_id: profile.enterprise_id,
      organization_id: profile.organization_id,
      status: Status.ACTIVE,
    });
    return { success: true };
  }

  // Documents
  async attachDocument(id: string, dto: AddDocumentDto): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    await this.documentRepository.create({
      name: dto.name,
      doc_id: dto.docId,
      user_profile_id: profile.id,
      enterprise_id: profile.enterprise_id,
      organization_id: profile.organization_id,
      status: Status.ACTIVE,
    });
    return { success: true };
  }

  async uploadDocuments(
    id: string,
    dto: UploadDocumentsDto,
    actorId: string,
  ): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    for (const doc of dto.documents) {
      await this.documentRepository.create({
        name: doc.name,
        doc_id: doc.docId,
        category: doc.category || DocumentCategory.OTHER,
        user_profile_id: profile.id,
        enterprise_id: profile.enterprise_id,
        organization_id: profile.organization_id,
        status: Status.ACTIVE,
      });
    }

    await this.createAuditLog(
      actorId,
      'UPLOAD_DOCUMENTS',
      null,
      dto.documents,
      id,
      'user',
    );

    return { success: true };
  }

  async removeDocument(id: string, docId: string): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    const existing = await this.documentRepository.findById(docId);
    if (!existing) {
      throw new NotFoundException('Document record not found.');
    }
    if (existing.user_profile_id !== profile.id) {
      throw new ForbiddenException(
        'You do not have permission to remove this document.',
      );
    }
    await this.documentRepository.softDelete(docId);
    return { success: true };
  }

  // Emergency Contact
  async updateEmergencyContact(
    id: string,
    dto: UpdateEmergencyContactDto,
  ): Promise<any> {
    const profile = await this.validateProfileAccess(id);
    // Over simplified upsert behavior for demonstration per schema rules
    // Usually these might be 1:N or 1:1, schema showed 1:N array in GET request
    await this.emergencyRepository.create({
      name: dto.name,
      email: dto.email,
      phone: dto.phone,
      relation: dto.relation,
      user_profile_id: profile.id,
      enterprise_id: profile.enterprise_id,
      organization_id: profile.organization_id,
      status: Status.ACTIVE,
    });
    return { success: true };
  }

  // Exit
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

    await this.createAuditLog(
      actorId,
      'INITIATE_OFFBOARDING',
      { status: profile.employee_status },
      { status: EmployeeStatus.OFFBOARDING, ...dto },
      id,
      'user',
    );

    void this.notifyOffboardingStatus({
      employeeId: id,
      status: 'initiated',
      exitType: dto.exit_type,
      lastWorkingDay: lwd,
      reason: dto.reason,
    });

    return { success: true };
  }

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

    await this.createAuditLog(
      actorId,
      'UPDATE_OFFBOARDING',
      oldValue,
      updateData,
      id,
      'user',
    );

    return { success: true };
  }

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

    // Restore user record to ACTIVE when offboarding is cancelled
    await this.userRepository.update(id, { status: Status.ACTIVE });

    await this.createAuditLog(
      actorId,
      'CANCEL_OFFBOARDING',
      { employee_status: EmployeeStatus.OFFBOARDING },
      { employee_status: EmployeeStatus.ACTIVE, user_status: Status.ACTIVE },
      id,
      'user',
    );

    void this.notifyOffboardingStatus({
      employeeId: id,
      status: 'cancelled',
    });

    return { success: true };
  }

  async getOffboardingDetails(id: string): Promise<any> {
    const offboarding = await this.offboardingRepository.findByUserId(id);
    if (!offboarding) throw new NotFoundException('Offboarding not initiated');

    return offboarding;
  }

  async setEmployeePhoto(
    actor: LoggedInUser,
    id: string,
    file: {
      buffer: Buffer;
      originalname: string;
      mimetype: string;
      size: number;
    },
  ): Promise<{ avatar: string | null }> {
    if (!file) {
      throw new BadRequestException('Photo file is required');
    }
    if (!file.mimetype?.startsWith('image/')) {
      throw new BadRequestException('Uploaded file must be an image');
    }

    const profile = await this.validateProfileAccess(id);

    const document = await this.documentService.uploadDocument(
      actor,
      file,
      FolderType.EMPLOYEE_IMAGE,
      id,
    );

    await this.profileRepository.update(profile.id, {
      photo_id: document.id,
    });

    await this.createAuditLog(
      actor.userId,
      'UPDATE_PROFILE_PHOTO',
      { photo_id: profile.photo_id },
      { photo_id: document.id },
      id,
      'user',
    );

    return { avatar: this.buildDocumentUrl(document) };
  }

  async softDeleteEmployee(id: string): Promise<any> {
    const user = await this.userRepository.findById(id);
    if (!user) {
      throw new NotFoundException(`Employee ${id} not found.`);
    }

    // Soft delete the User auth record
    await this.userRepository.softDelete(id);

    if (user.user_profile_id) {
      await this.profileRepository.update(user.user_profile_id, {
        status: Status.DELETED,
      });
    }

    if (user.enterprise_id) {
      this.searchIndexingService.removeEmployee(id, user.enterprise_id);
    }

    return { success: true };
  }

  async assertSameOrgEmployee(
    targetUserId: string,
    actor?: LoggedInUser,
  ): Promise<void> {
    if (!actor || actor.isPlatformAdmin || actor.userId === targetUserId)
      return;
    const target = await this.userRepository.findById(targetUserId);
    if (!target) {
      throw new NotFoundException(
        `Employee with ID '${targetUserId}' not found`,
      );
    }
    if (
      actor.organizationId &&
      target.organization_id &&
      target.organization_id !== actor.organizationId
    ) {
      throw new ForbiddenException(
        'You do not have access to this employee in another organization.',
      );
    }
  }

  private async validateProfileAccess(userId: string): Promise<UserProfile> {
    const user = await this.userRepository.findById(userId);
    if (!user || !user.user_profile_id) {
      throw new NotFoundException('Employee or Profile not found.');
    }
    const profile = await this.profileRepository.findByUserId(userId);
    if (!profile) throw new NotFoundException('Profile record not found.');
    return profile;
  }

  async onboardEmployee(id: string, actorId: string): Promise<any> {
    const profile = await this.validateProfileAccess(id);

    const oldValue = { employee_status: profile.employee_status };

    await this.ensureRoleAssigned(id, profile.organization_id);

    await this.profileRepository.update(profile.id, {
      employee_status: EmployeeStatus.INVITED,
    });

    await this.createAuditLog(
      actorId,
      'ONBOARD_EMPLOYEE_INVITE',
      oldValue,
      { employee_status: EmployeeStatus.INVITED },
      id,
      'user',
    );

    // Fire-and-forget invite email. We don't block the response on delivery —
    // NotificationService logs failures internally.
    void this.sendInviteEmail(id);

    return { success: true, status: EmployeeStatus.INVITED };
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

  private async notifyEmploymentProfileChange(
    beforeUser: User,
    afterUser: User | null,
    dto: UpdateEmployeeBasicDto,
  ): Promise<void> {
    try {
      const managerChanged =
        !!dto.reportsTo && dto.reportsTo !== beforeUser.reports_to_id;
      const departmentChanged =
        !!dto.departmentId && dto.departmentId !== beforeUser.department_id;
      const designationChanged =
        !!dto.designationId && dto.designationId !== beforeUser.designation_id;
      if (!managerChanged && !departmentChanged && !designationChanged) return;

      const target = afterUser ?? beforeUser;
      const fullName =
        [target.first_name, target.last_name]
          .filter(Boolean)
          .join(' ')
          .trim() || target.email;

      const changedFields: string[] = [];
      if (managerChanged) changedFields.push('Reporting Manager');
      if (departmentChanged) changedFields.push('Department');
      if (designationChanged) changedFields.push('Designation');

      const details: { label: string; value: string }[] = [
        { label: 'Updated Fields', value: changedFields.join(', ') },
      ];
      if (managerChanged && dto.reportsTo) {
        const newManager = await this.userRepository
          .findById(dto.reportsTo)
          .catch(() => null);
        if (newManager) {
          const mgrName =
            [newManager.first_name, newManager.last_name]
              .filter(Boolean)
              .join(' ')
              .trim() || newManager.email;
          details.push({ label: 'Reporting Manager', value: mgrName });

          await this.notificationService.broadcastAllChannels({
            user_id: newManager.id,
            target_email: newManager.email,
            organization_id: target.organization_id ?? undefined,
            event_type: NotificationEventType.EMPLOYEE_UPDATED,
            title: `New team member reporting to you: ${fullName}`,
            message: `${fullName} now reports to you in Brello.`,
            metadata: {
              category: 'Team Update',
              details: [{ label: 'Employee', value: fullName }],
            },
          });
        }
      }

      await this.notificationService.broadcastAllChannels({
        user_id: target.id,
        target_email: target.email,
        organization_id: target.organization_id ?? undefined,
        event_type: NotificationEventType.EMPLOYEE_UPDATED,
        title: 'Your employment profile was updated',
        message: `Your HR administrator updated your ${changedFields.join(', ').toLowerCase()} in Brello.`,
        metadata: {
          category: 'Profile Update',
          greeting: `Hi ${target.first_name || 'there'},`,
          details,
          ctaLabel: 'View Profile',
          ctaUrl: `${this.notificationService.getFrontendUrl()}/profile`,
        },
      });
    } catch (err) {
      this.logger.warn(
        `Profile update notification failed for user ${beforeUser.id}: ${(err as Error).message}`,
      );
    }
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

  /** Public accessor for the auth flow to check an employee's lifecycle state. */
  async findProfileByUserId(userId: string): Promise<UserProfile | null> {
    return this.profileRepository.findByUserId(userId);
  }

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

    await this.createAuditLog(
      actorId,
      'ACTIVATE_EMPLOYEE',
      {
        employee_status: EmployeeStatus.INVITED,
        user_status: Status.PENDING,
      },
      {
        employee_status: EmployeeStatus.ACTIVE,
        user_status: Status.ACTIVE,
      },
      id,
      'user',
    );

    this.logger.log(`Employee activated successfully: ${id}`);
    void this.sendActivationWelcomeEmail(user);
    return { success: true, status: EmployeeStatus.ACTIVE };
  }

  async getDashboardStats(organizationId: string) {
    if (!organizationId) {
      return {
        total_employees: 0,
        employee_trend: '+0.0%',
        attendance_percent: '0%',
        attendance_trend: '+0.0%',
      };
    }

    const now = new Date();
    const schema = (this.dataSource.options as any).schema ?? 'public';

    // --- Employee stats ---
    const totalEmployees =
      await this.userRepository.countActive(organizationId);
    const newHiresThisMonth =
      await this.userRepository.findNewHiresThisMonth(organizationId);
    const previousCount = totalEmployees - newHiresThisMonth.length;
    const employeeTrendNum =
      previousCount > 0 ? (newHiresThisMonth.length / previousCount) * 100 : 0;
    const employeeTrend = `${employeeTrendNum >= 0 ? '+' : ''}${employeeTrendNum.toFixed(1)}%`;

    // --- Attendance stats ---
    // Use local date to avoid UTC-shift issues when the server runs in a non-UTC timezone
    const localDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

    const [todayRow] = await this.dataSource.query<
      { attended: string; total: string }[]
    >(
      `SELECT
        SUM(CASE WHEN attendance_status IN ('PRESENT','LATE','HALF_DAY') THEN 1 ELSE 0 END)::int AS attended,
        COUNT(*)::int AS total
       FROM "${schema}".attendance_records
       WHERE organization_id = $1 AND date = $2 AND is_deleted = false`,
      [organizationId, localDate],
    );

    const attended = Number(todayRow?.attended ?? 0);
    const attendancePercent =
      totalEmployees > 0
        ? ((attended / totalEmployees) * 100).toFixed(1) + '%'
        : '0%';

    // Last month average attendance
    const firstOfLastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const lastOfLastMonth = new Date(now.getFullYear(), now.getMonth(), 0);
    const lastMonthStart = `${firstOfLastMonth.getFullYear()}-${String(firstOfLastMonth.getMonth() + 1).padStart(2, '0')}-01`;
    const lastMonthEnd = `${lastOfLastMonth.getFullYear()}-${String(lastOfLastMonth.getMonth() + 1).padStart(2, '0')}-${String(lastOfLastMonth.getDate()).padStart(2, '0')}`;

    const [lastMonthRow] = await this.dataSource.query<
      { avg_percent: string }[]
    >(
      `SELECT AVG(daily_pct) AS avg_percent
       FROM (
         SELECT date,
           100.0 * SUM(CASE WHEN attendance_status IN ('PRESENT','LATE','HALF_DAY') THEN 1 ELSE 0 END)
           / NULLIF($1::int, 0) AS daily_pct
         FROM "${schema}".attendance_records
         WHERE organization_id = $2 AND date >= $3 AND date <= $4 AND is_deleted = false
         GROUP BY date
       ) sub`,
      [totalEmployees, organizationId, lastMonthStart, lastMonthEnd],
    );

    const lastMonthAvg = Number(lastMonthRow?.avg_percent ?? 0);
    const todayNum = totalEmployees > 0 ? (attended / totalEmployees) * 100 : 0;
    const attendanceTrendNum = todayNum - lastMonthAvg;
    const attendanceTrend = `${attendanceTrendNum >= 0 ? '+' : ''}${attendanceTrendNum.toFixed(1)}%`;

    return {
      total_employees: totalEmployees,
      employee_trend: employeeTrend,
      attendance_percent: attendancePercent,
      attendance_trend: attendanceTrend,
    };
  }

  async getEmployeeDashboardStats(user: LoggedInUser) {
    if (!user || !user.organizationId || !user.userId) {
      return {
        leaves_remaining: 0,
        days_worked_this_month: 0,
        total_team_members: 0,
        upcoming_holidays: 0,
      };
    }

    const { organizationId, userId } = user;
    const now = new Date();
    const startOfMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
    const endOfMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()).padStart(2, '0')}`;
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

    // Leaves Left (Using central LeaveBalanceService)
    let leavesRemaining = 0;
    try {
      const balanceRes = await this.leaveBalanceService.getBalanceForEmployee(
        user,
        userId,
      );
      leavesRemaining = balanceRes.total_available;
    } catch (err) {
      this.logger.warn(
        `Failed to fetch employee leave balance for dashboard: ${err}`,
      );
    }

    // Days Worked This Month
    const workedCount = await this.dataSource.manager
      .createQueryBuilder(AttendanceRecord, 'ar')
      .where('ar.employee_id = :userId', { userId })
      .andWhere('ar.organization_id = :organizationId', { organizationId })
      .andWhere('ar.date >= :startOfMonth', { startOfMonth })
      .andWhere('ar.date <= :endOfMonth', { endOfMonth })
      .andWhere('ar.attendance_status IN (:...statuses)', {
        statuses: ['PRESENT', 'HALF_DAY', 'LATE'],
      })
      .andWhere('ar.is_deleted = false')
      .getCount();

    // Total Team Members (active users in the organization)
    const teamCount = await this.dataSource.manager
      .createQueryBuilder(User, 'u')
      .where('u.organization_id = :organizationId', { organizationId })
      .andWhere('u.status = :status', { status: Status.ACTIVE })
      .getCount();

    // Holidays Ahead (Upcoming holidays this year)
    const holidaysCount = await this.dataSource.manager
      .createQueryBuilder(Holiday, 'h')
      .where('h.organization_id = :organizationId', { organizationId })
      .andWhere('h.date >= :todayStr', { todayStr })
      .andWhere('h.is_deleted = false')
      .getCount();

    return {
      leaves_remaining: leavesRemaining,
      days_worked_this_month: workedCount,
      total_team_members: teamCount,
      upcoming_holidays: holidaysCount,
    };
  }

  async getNewHires(organizationId: string) {
    const employees =
      await this.userRepository.findNewHiresThisMonth(organizationId);

    return employees.map((emp) => {
      const name = [emp.first_name, emp.middle_name, emp.last_name]
        .filter(Boolean)
        .join(' ');
      const joiningDate = emp.user_profile?.joining_date
        ? new Date(emp.user_profile.joining_date).toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
          })
        : null;
      return {
        id: emp.id,
        name,
        employee_id: emp.user_profile?.employee_id ?? null,
        department: emp.department?.name ?? null,
        joining_date: joiningDate,
      };
    });
  }

  async getBirthdays(organizationId: string, month?: number) {
    const targetMonth = month ?? new Date().getMonth() + 1;
    const employees = await this.userRepository.findBirthdaysThisMonth(
      organizationId,
      targetMonth,
    );

    return employees.map((emp) => {
      const name = [emp.first_name, emp.middle_name, emp.last_name]
        .filter(Boolean)
        .join(' ');
      const dob = emp.user_profile?.dob ? new Date(emp.user_profile.dob) : null;
      return {
        id: emp.id,
        name,
        employee_id: emp.user_profile?.employee_id ?? null,
        birth_day: dob ? dob.getUTCDate() : null,
      };
    });
  }
}
