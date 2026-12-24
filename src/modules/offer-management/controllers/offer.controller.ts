import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
  ParseUUIDPipe,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { AccessGuard } from '../../../core/guards/access.guard';
import { RequirePermission } from '../../../core/guards/require-permission.decorator';
import { LoggedInUser } from '../../../common/decorators/logged-in-user.decorator';
import { RestrictedOnExpiry } from '../../billing/decorators/restricted-on-expiry.decorator';
import { AuditLog } from '../../audit/decorators/audit-log.decorator';
import { AuditLogModule } from '../../audit/enums/audit-log-module.enum';
import { AuditAction } from '../../audit/enums/audit-action.enum';
import { OfferLifecycleService } from '../services/offer-lifecycle.service';
import { OfferSyncService } from '../services/offer-sync.service';
import { OfferApprovalService } from '../services/offer-approval.service';
import { OfferTimelineRepository } from '../repositories/offer-timeline.repository';
import { OfferVersionRepository } from '../repositories/offer-version.repository';
import {
  CreateOfferDto,
  UpdateOfferDto,
  SendOfferDto,
  WithdrawOfferDto,
  ExtendExpiryDto,
  FilterOffersDto,
  LinkEmployeeDto,
  PreviewOfferLetterDto,
} from '../dto/offer.dto';
import type { LoggedInUser as LoggedInUserInterface } from '../../auth/interfaces/logged-in-user.interface';

@Controller('offer-management/offers')
@UseGuards(JwtAuthGuard, AccessGuard)
@RestrictedOnExpiry()
export class OfferController {
  constructor(
    private readonly lifecycleService: OfferLifecycleService,
    private readonly timelineRepo: OfferTimelineRepository,
    private readonly versionRepo: OfferVersionRepository,
    private readonly syncService: OfferSyncService,
    private readonly approvalService: OfferApprovalService,
  ) {}

  @AuditLog(AuditLogModule.OFFER_MANAGEMENT, AuditAction.CREATE, 'offer')
  @Post()
  @RequirePermission('OFFER_CANDIDATES', 'create')
  @HttpCode(HttpStatus.CREATED)
  createDraft(
    @LoggedInUser() user: LoggedInUserInterface,
    @Body() dto: CreateOfferDto,
  ) {
    return this.lifecycleService.createDraft(user, dto);
  }

  @Get()
  @RequirePermission('OFFER_CANDIDATES', 'view')
  findAll(
    @LoggedInUser() user: LoggedInUserInterface,
    @Query() filters: FilterOffersDto,
  ) {
    return this.lifecycleService.findAll(user, filters);
  }

  /**
   * Preview a letter template filled with an unsaved wizard draft's values
   * (candidate + template + details/compensation) — same model as the PDF.
   */
  @Post('preview-letter')
  @RequirePermission('OFFER_CANDIDATES', ['create', 'edit'])
  @HttpCode(HttpStatus.OK)
  previewDraftLetter(
    @LoggedInUser() user: LoggedInUserInterface,
    @Body() dto: PreviewOfferLetterDto,
  ) {
    return this.lifecycleService.previewLetter(user, dto);
  }

  /** Lists only the caller's own pending steps, so approvers who can't browse all offers can still see them. */
  @Get('approvals/pending')
  @RequirePermission(
    ['OFFER_CANDIDATES', 'OFFER_APPROVALS'],
    ['view', 'approve'],
  )
  getPendingApprovals(@LoggedInUser() user: LoggedInUserInterface) {
    return this.approvalService.getPendingForApprover(user);
  }

  @Get(':id')
  @RequirePermission('OFFER_CANDIDATES', 'view')
  findOne(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.lifecycleService.findOne(user, id);
  }

  /** Preview the letter with this offer's stored values, optionally overridden by unsaved edits in the body. */
  @Post(':id/preview-letter')
  @RequirePermission('OFFER_CANDIDATES', 'view')
  @HttpCode(HttpStatus.OK)
  previewOfferLetter(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PreviewOfferLetterDto,
  ) {
    return this.lifecycleService.previewLetter(user, dto, id);
  }

  @Get(':id/timeline')
  @RequirePermission('OFFER_CANDIDATES', 'view')
  async getTimeline(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.lifecycleService.assertExists(user, id);
    return this.timelineRepo.findByOfferAndOrg(id, user.organizationId);
  }

  @Get(':id/versions')
  @RequirePermission('OFFER_CANDIDATES', 'view')
  async getVersions(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.lifecycleService.assertExists(user, id);
    return this.versionRepo.findAllByOfferAndOrg(id, user.organizationId);
  }

  @Patch(':id')
  @RequirePermission('OFFER_CANDIDATES', 'edit')
  update(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateOfferDto,
  ) {
    return this.lifecycleService.updateDraft(user, id, dto);
  }

  @AuditLog(AuditLogModule.OFFER_MANAGEMENT, AuditAction.GENERATE, 'offer')
  @Post(':id/send')
  @RequirePermission('OFFER_CANDIDATES', 'create')
  @HttpCode(HttpStatus.OK)
  send(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SendOfferDto,
  ) {
    return this.lifecycleService.sendOffer(user, id, dto);
  }

  @AuditLog(AuditLogModule.OFFER_MANAGEMENT, AuditAction.WITHDRAW, 'offer')
  @Post(':id/withdraw')
  @RequirePermission('OFFER_CANDIDATES', 'edit')
  @HttpCode(HttpStatus.OK)
  withdraw(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: WithdrawOfferDto,
  ) {
    return this.lifecycleService.withdrawOffer(user, id, dto);
  }

  @Post(':id/extend-expiry')
  @RequirePermission('OFFER_CANDIDATES', 'edit')
  @HttpCode(HttpStatus.OK)
  extendExpiry(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ExtendExpiryDto,
  ) {
    return this.lifecycleService.extendExpiry(user, id, dto);
  }

  @Post(':id/sync')
  @RequirePermission('OFFER_CANDIDATES', 'edit')
  @HttpCode(HttpStatus.OK)
  syncToEmployee(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.syncService.syncToEmployee(
      id,
      user.organizationId,
      user.userId,
    );
  }

  /**
   * Links an employee already created via the full Add Employee wizard (prefilled from this
   * offer) back to the offer and assigns the offer's salary structure to them. Used by the
   * "Sync to Employee" flow on the offer detail page, which opens that wizard instead of
   * syncToEmployee()'s one-click auto-mapped creation, so HR can review/complete every field.
   */
  @Post(':id/link-employee')
  @RequirePermission('OFFER_CANDIDATES', 'edit')
  @HttpCode(HttpStatus.OK)
  linkEmployee(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: LinkEmployeeDto,
  ) {
    return this.syncService.linkEmployeeAndAssignSalary(
      id,
      user.organizationId,
      dto.employee_id,
    );
  }
}
