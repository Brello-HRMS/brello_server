import {
  Injectable,
  BadRequestException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  OrganizationSubscription,
  SubscriptionStatus,
} from '../entities/organization-subscription.entity';
import { OrganizationSubscriptionRepository } from '../repositories/organization-subscription.repository';
import {
  CreateOrganizationSubscriptionDto,
  UpdateOrganizationSubscriptionDto,
} from '../dto/organization-subscription.dto';
import { OrganizationService } from '../../organization/services/organization.service';
import { EnterpriseService } from '../../enterprise/services/enterprise.service';
import { PlanAppRepository } from '../repositories/plan-app.repository';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

@Injectable()
export class OrganizationSubscriptionService {
  private readonly logger = new Logger(OrganizationSubscriptionService.name);

  constructor(
    private readonly orgSubRepository: OrganizationSubscriptionRepository,
    private readonly organizationService: OrganizationService,
    private readonly enterpriseService: EnterpriseService,
    private readonly planAppRepository: PlanAppRepository,
  ) {}

  async create(
    dto: CreateOrganizationSubscriptionDto,
    user?: LoggedInUser,
  ): Promise<OrganizationSubscription> {
    // Business Rule: An organization cannot have two ACTIVE subscriptions at once.
    // This is a naive check; real logic might upgrade/cancel the existing one first.
    const existingActive = await this.orgSubRepository.findActiveByOrganization(
      dto.organization_id,
    );

    if (existingActive && dto.sub_status === SubscriptionStatus.ACTIVE) {
      throw new BadRequestException(
        'Organization Already has an Active Subscription. Please Cancel or Expire it first.',
      );
    }

    const startDate = new Date(dto.start_date);
    const endDate = dto.end_date ? new Date(dto.end_date) : undefined;
    if (endDate && endDate.getTime() < startDate.getTime()) {
      throw new BadRequestException(
        'end_date must not be earlier than start_date.',
      );
    }

    const subscription = this.orgSubRepository.create({
      ...dto,
      start_date: startDate,
      end_date: endDate,
    });
    const savedSubscription = await this.orgSubRepository.save(subscription);

    // Business Logic: Assign Apps to Enterprise
    const organization = await this.organizationService.findOne(
      dto.organization_id,
      user,
    );
    const enterpriseId = organization.enterprise_id;

    if (enterpriseId) {
      const planApps = await this.planAppRepository.getAppsForPlan(dto.plan_id);
      const appIds = planApps.map((pa) => pa.app_id);

      if (appIds.length > 0) {
        await this.enterpriseService.assignAppsToEnterprise(
          enterpriseId,
          appIds,
          user,
        );
      }
    }

    return savedSubscription;
  }

  async findAll(_user?: LoggedInUser): Promise<OrganizationSubscription[]> {
    return this.orgSubRepository.findAll();
  }

  async findOne(
    id: string,
    _user?: LoggedInUser,
  ): Promise<OrganizationSubscription> {
    const sub = await this.orgSubRepository.findOneById(id);
    if (!sub) {
      throw new NotFoundException(`Subscription with ID "${id}" not found`);
    }
    return sub;
  }

  async update(
    id: string,
    dto: UpdateOrganizationSubscriptionDto,
    user?: LoggedInUser,
  ): Promise<OrganizationSubscription> {
    const subscription = await this.findOne(id, user);

    if (dto.end_date) {
      const nextEnd = new Date(dto.end_date);
      if (
        subscription.start_date &&
        nextEnd.getTime() < new Date(subscription.start_date).getTime()
      ) {
        throw new BadRequestException(
          'end_date must not be earlier than start_date.',
        );
      }
      subscription.end_date = nextEnd;
    }
    if (dto.sub_status) {
      subscription.sub_status = dto.sub_status;
    }

    return this.orgSubRepository.save(subscription);
  }

  async findByOrganizationId(
    organizationId: string,
  ): Promise<OrganizationSubscription[]> {
    return this.orgSubRepository.findByOrganizationId(organizationId);
  }

  async remove(id: string, user?: LoggedInUser): Promise<void> {
    await this.findOne(id, user);
    await this.orgSubRepository.softDelete(id);
  }
}
