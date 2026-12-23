import {
  Injectable,
  NotFoundException,
  ConflictException,
  ForbiddenException,
  Logger,
  Inject,
  Optional,
  forwardRef,
} from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { NotificationService } from '../../notification/services/notification.service';
import { NotificationType } from '../../../common/enums/notification-type.enum';
import { NotificationEventType } from '../../../common/enums/notification-event-type.enum';
import { DocumentService } from '../../document/services/document.service';
import { UserRepository } from '../repositories/user.repository';
import { UserDepartmentRepository } from '../repositories/department.repository';
import { UserDesignationRepository } from '../repositories/designation.repository';
import { EnterpriseService } from '../../enterprise/services/enterprise.service';
import { OrganizationService } from '../../organization/services/organization.service';
import { CreateUserDto } from '../dto/create-user.dto';
import { UpdateUserDto } from '../dto/update-user.dto';
import { User } from '../entities/user.entity';
import { Status } from '../../../common/enums';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { ListEmployeesDto } from '../dto/list-employees.dto';
import { MapDepartmentDesignationDto } from '../dto/map-department-designation.dto';
import { UnmapDepartmentDesignationDto } from '../dto/unmap-department-designation.dto';
import { PaginatedResponse } from '../../../common/dto/pagination.dto';
import { ListingHelper } from '../../../common/utils/listing.helper';

// User Service - Implements business logic for user management
@Injectable()
export class UserService {
  private readonly logger = new Logger(UserService.name);
  private readonly SALT_ROUNDS = 10;

  constructor(
    private readonly userRepository: UserRepository,
    private readonly departmentRepository: UserDepartmentRepository,
    private readonly designationRepository: UserDesignationRepository,
    private readonly enterpriseService: EnterpriseService,
    @Inject(forwardRef(() => OrganizationService))
    private readonly organizationService: OrganizationService,
    @Optional()
    private readonly notificationService?: NotificationService,
    @Optional()
    private readonly documentService?: DocumentService,
  ) {}

  // Hash password using bcrypt
  private async hashPassword(password: string): Promise<string> {
    return bcrypt.hash(password, this.SALT_ROUNDS);
  }

  // Verify password against hash
  async verifyPassword(password: string, hash: string): Promise<boolean> {
    return bcrypt.compare(password, hash);
  }

  // Create a new user
  async create(
    createUserDto: CreateUserDto,
    loggedInUser?: LoggedInUser,
  ): Promise<User> {
    this.logger.log(`Creating user: ${createUserDto.email}`);

    if (loggedInUser && !loggedInUser.isPlatformAdmin) {
      createUserDto.enterprise_id = loggedInUser.enterpriseId;
      createUserDto.organization_id = loggedInUser.organizationId;
    }

    // Validate enterprise exists
    await this.enterpriseService.findOneById(
      createUserDto.enterprise_id,
      loggedInUser,
    );

    // Validate organization exists
    await this.organizationService.findOne(
      createUserDto.organization_id,
      loggedInUser,
    );

    // Check email uniqueness
    const emailExists = await this.userRepository.emailExists(
      createUserDto.email,
    );
    if (emailExists) {
      throw new ConflictException(
        `User with email '${createUserDto.email}' already exists`,
      );
    }

    // Check phone uniqueness
    const phoneExists = await this.userRepository.phoneExists(
      createUserDto.phone,
    );
    if (phoneExists) {
      throw new ConflictException(
        `User with phone '${createUserDto.phone}' already exists`,
      );
    }

    // Create user (OTP-only authentication)
    const user = await this.userRepository.create({
      ...createUserDto,
      status: Status.ACTIVE,
    });

    this.logger.log(`User created successfully: ${user.id}`);
    return user;
  }

  // Create a new platform admin user (No enterprise required, starts PENDING)
  async createPlatformAdmin(
    registerDto: any,
    password_hash: string,
    _loggedInUser?: LoggedInUser,
  ): Promise<User> {
    this.logger.log(`Creating platform admin: ${registerDto.email}`);

    // Check email uniqueness
    const emailExists = await this.userRepository.emailExists(
      registerDto.email,
    );
    if (emailExists) {
      throw new ConflictException(
        `User with email '${registerDto.email}' already exists`,
      );
    }

    // Check phone uniqueness
    const phoneExists = await this.userRepository.phoneExists(
      registerDto.phone_number,
    );
    if (phoneExists) {
      throw new ConflictException(
        `User with phone '${registerDto.phone_number}' already exists`,
      );
    }

    // Create user
    const { password, ...userData } = registerDto;
    const user = await this.userRepository.create({
      ...userData,
      phone: registerDto.phone_number,
      password_hash,
      is_platform_admin: true,
      status: Status.PENDING, // Will be activated via OTP
    });

    this.logger.log(`Platform admin created successfully: ${user.id}`);
    return user;
  }

  // Get all employees (users with both department and designation mapped)
  // Routes to department or designation repository based on which context ID is provided.
  async findAll(
    loggedInUser: LoggedInUser,
    query: ListEmployeesDto,
  ): Promise<PaginatedResponse<any>> {
    this.logger.log('Fetching employee users (fully mapped)');

    const qb = query.designationId
      ? this.designationRepository.getEmployeeListingQueryBuilder(query)
      : this.departmentRepository.getEmployeeListingQueryBuilder(query);

    const response = await ListingHelper.apply(qb, query, loggedInUser, {
      searchFields: ['first_name', 'last_name', 'email'],
      filterFields: ['status'],
      alias: 'user',
    });

    return {
      ...response,
      data: response.data.map((userInstance) =>
        this.mapUserToListItem(userInstance),
      ),
    };
  }

  // Get general users (users missing department or designation mapping)
  // Routes to department or designation repository based on which context ID is provided.
  async findGeneralUsers(
    loggedInUser: LoggedInUser,
    query: ListEmployeesDto,
  ): Promise<PaginatedResponse<any>> {
    this.logger.log('Fetching general users (unmapped or partially mapped)');

    let qb: any;
    if (query.departmentId) {
      qb = this.departmentRepository.getGeneralListingQueryBuilder(query);
    } else if (query.designationId) {
      qb = this.designationRepository.getGeneralListingQueryBuilder(query);
    } else {
      const baseQb = this.userRepository.getListingQueryBuilder('user');
      baseQb
        .andWhere('(user.department_id IS NULL OR user.designation_id IS NULL)')
        .andWhere('user.status != :deleted', { deleted: Status.DELETED });
      qb = baseQb;
    }

    const response = await ListingHelper.apply(qb, query, loggedInUser, {
      searchFields: ['first_name', 'last_name', 'email'],
      filterFields: ['status'],
      alias: 'user',
    });

    return {
      ...response,
      data: response.data.map((userInstance) =>
        this.mapUserToListItem(userInstance),
      ),
    };
  }

  // Map a user entity to the standard list-item response shape
  private mapUserToListItem(userInstance: any): object {
    const photo = userInstance.user_profile?.photo;
    let avatarUrl: string | null = null;
    if (photo) {
      if (this.documentService) {
        avatarUrl = this.documentService.buildViewUrl(photo);
      } else if (photo.bucket && photo.object_key) {
        const region = 'us-east-1';
        avatarUrl = `https://${photo.bucket}.s3.${region}.amazonaws.com/${photo.object_key}`;
      }
    }

    return {
      id: userInstance.id,
      firstName: userInstance.first_name,
      lastName: userInstance.last_name,
      email: userInstance.email,
      status: userInstance.status,
      departmentId: userInstance.department_id ?? null,
      designationId: userInstance.designation_id ?? null,
      avatar: avatarUrl,
      memberAvatars: avatarUrl ? [avatarUrl] : [],
    };
  }

  // Get a flat list of all non-deleted users scoped to the caller's org and enterprise (excluding caller)
  async listAllUsers(loggedInUser: LoggedInUser): Promise<object[]> {
    this.logger.log(
      `Fetching users for org=${loggedInUser.organizationId} enterprise=${loggedInUser.enterpriseId}`,
    );

    const users = await this.userRepository.findAllUsers(
      loggedInUser.organizationId,
      loggedInUser.enterpriseId,
      loggedInUser.userId,
    );

    return users.map((user) => ({
      id: user.id,
      firstName: user.first_name,
      middleName: user.middle_name ?? null,
      lastName: user.last_name,
      email: user.email,
      phone: user.phone,
      status: user.status,
      designationId: user.designation_id ?? null,
      departmentId: user.department_id ?? null,
    }));
  }

  // Map missing departmentId and/or designationId for a user
  async mapDepartmentAndDesignation(
    dto: MapDepartmentDesignationDto,
    loggedInUser: LoggedInUser,
  ): Promise<User> {
    this.logger.log(`Mapping department/designation for user: ${dto.userId}`);

    const user = await this.findOne(dto.userId, loggedInUser);

    const overwrite = dto.overwrite === true;

    if (
      dto.departmentId &&
      !(await this.departmentRepository.departmentBelongsToOrg(
        dto.departmentId,
        loggedInUser.organizationId,
      ))
    ) {
      throw new NotFoundException(
        `Department with ID '${dto.departmentId}' not found`,
      );
    }

    if (
      dto.designationId &&
      !(await this.designationRepository.designationBelongsToOrg(
        dto.designationId,
        loggedInUser.organizationId,
      ))
    ) {
      throw new NotFoundException(
        `Designation with ID '${dto.designationId}' not found`,
      );
    }

    if (dto.departmentId && (overwrite || !user.department_id)) {
      await this.departmentRepository.mapDepartment(
        dto.userId,
        dto.departmentId,
      );
    }

    if (dto.designationId && (overwrite || !user.designation_id)) {
      await this.designationRepository.mapDesignation(
        dto.userId,
        dto.designationId,
      );
    }

    const updatedUser = await this.userRepository.findById(dto.userId);
    if (!updatedUser) {
      throw new NotFoundException(
        `User with ID '${dto.userId}' not found after update`,
      );
    }

    this.logger.log(`Successfully mapped fields for user: ${dto.userId}`);
    return updatedUser;
  }

  // Unmap departmentId and/or designationId for a user
  async unmapDepartmentAndDesignation(
    dto: UnmapDepartmentDesignationDto,
    loggedInUser: LoggedInUser,
  ): Promise<User> {
    this.logger.log(`Unmapping department/designation for user: ${dto.userId}`);

    await this.findOne(dto.userId, loggedInUser);

    if (dto.unmapDepartment) {
      await this.departmentRepository.unmapDepartment(dto.userId);
    }

    if (dto.unmapDesignation) {
      await this.designationRepository.unmapDesignation(dto.userId);
    }

    const updatedUser = await this.userRepository.findById(dto.userId);
    if (!updatedUser) {
      throw new NotFoundException(
        `User with ID '${dto.userId}' not found after update`,
      );
    }

    this.logger.log(`Successfully unmapped fields for user: ${dto.userId}`);
    return updatedUser;
  }

  // Get user by ID
  async findOne(id: string, loggedInUser?: LoggedInUser): Promise<User> {
    this.logger.log(`Fetching user: ${id}`);

    const user = await this.userRepository.findById(id);

    if (!user) {
      throw new NotFoundException(`User with ID '${id}' not found`);
    }

    if (
      loggedInUser &&
      !loggedInUser.isPlatformAdmin &&
      loggedInUser.organizationId &&
      user.organization_id &&
      user.organization_id !== loggedInUser.organizationId
    ) {
      throw new ForbiddenException('You do not have access to this user.');
    }

    return user;
  }

  // Get user by ID with password_hash explicitly selected (for password verification only)
  async findOneWithPassword(
    id: string,
    loggedInUser?: LoggedInUser,
  ): Promise<User> {
    const user = await this.userRepository.findByIdWithPassword(id);
    if (!user) {
      throw new NotFoundException(`User with ID '${id}' not found`);
    }
    if (
      loggedInUser &&
      !loggedInUser.isPlatformAdmin &&
      loggedInUser.organizationId &&
      user.organization_id &&
      user.organization_id !== loggedInUser.organizationId
    ) {
      throw new ForbiddenException('You do not have access to this user.');
    }
    return user;
  }

  // Get user by email
  async findByEmail(
    email: string,
    _loggedInUser?: LoggedInUser,
  ): Promise<User | null> {
    return this.userRepository.findByEmail(email);
  }

  // Update a user
  async update(
    id: string,
    updateUserDto: UpdateUserDto,
    loggedInUser?: LoggedInUser,
  ): Promise<User> {
    this.logger.log(`Updating user: ${id}`);

    // Verify user exists
    const existingUser = await this.findOne(id, loggedInUser);

    // Prevent non-platform-admins from reassigning tenant IDs
    if (loggedInUser && !loggedInUser.isPlatformAdmin) {
      delete updateUserDto.enterprise_id;
      delete updateUserDto.organization_id;
    }

    // Validate enterprise if being updated
    if (updateUserDto.enterprise_id) {
      await this.enterpriseService.findOneById(
        updateUserDto.enterprise_id,
        loggedInUser,
      );
    }

    // Validate organization if being updated
    if (updateUserDto.organization_id) {
      await this.organizationService.findOne(
        updateUserDto.organization_id,
        loggedInUser,
      );
    }

    // Check email uniqueness if being updated
    if (updateUserDto.email) {
      const emailExists = await this.userRepository.emailExists(
        updateUserDto.email,
        id,
      );
      if (emailExists) {
        throw new ConflictException(
          `User with email '${updateUserDto.email}' already exists`,
        );
      }
    }

    // Check phone uniqueness if being updated
    if (updateUserDto.phone) {
      const phoneExists = await this.userRepository.phoneExists(
        updateUserDto.phone,
        id,
      );
      if (phoneExists) {
        throw new ConflictException(
          `User with phone '${updateUserDto.phone}' already exists`,
        );
      }
    }

    const updatedUser = await this.userRepository.update(id, updateUserDto);

    if (!updatedUser) {
      throw new NotFoundException(
        `User with ID '${id}' not found after update`,
      );
    }

    this.logger.log(`User updated successfully: ${id}`);

    if (
      this.notificationService &&
      updateUserDto.email &&
      existingUser.email &&
      existingUser.email.toLowerCase() !== updatedUser.email.toLowerCase()
    ) {
      const details = [
        { label: 'Previous Email', value: existingUser.email },
        { label: 'New Work Email', value: updatedUser.email },
      ];
      void Promise.allSettled([
        this.notificationService.send({
          target_email: existingUser.email,
          organization_id: updatedUser.organization_id ?? undefined,
          event_type: NotificationEventType.EMPLOYEE_UPDATED,
          type: NotificationType.EMAIL,
          title: 'Security Notice: Your Brello work email was changed',
          message: `The work email on your Brello account was changed from ${existingUser.email} to ${updatedUser.email}. If you did not expect this change, contact your administrator immediately.`,
          metadata: {
            category: 'Security Notice',
            details,
            highlightText:
              'Future sign-in OTPs will be sent to the new work email.',
            highlightTone: 'warning',
          },
        }),
        this.notificationService.broadcastAllChannels({
          user_id: updatedUser.id,
          target_email: updatedUser.email,
          organization_id: updatedUser.organization_id ?? undefined,
          event_type: NotificationEventType.EMPLOYEE_UPDATED,
          title: 'Your Brello work email has been updated',
          message: `Your Brello work email has been updated to ${updatedUser.email}. Use this email address next time you sign in.`,
          metadata: {
            category: 'Account Update',
            details,
          },
        }),
      ]);
    }

    return updatedUser;
  }

  // Delete a user (soft delete)
  async remove(id: string, loggedInUser?: LoggedInUser): Promise<void> {
    this.logger.log(`Deleting user: ${id}`);

    // Verify user exists
    const _existingUser = await this.findOne(id, loggedInUser);

    await this.userRepository.softDelete(id);

    this.logger.log(`User deleted successfully: ${id}`);
  }
}
