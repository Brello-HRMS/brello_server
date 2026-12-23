import { RestrictedOnExpiry } from '../../billing/decorators/restricted-on-expiry.decorator';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
  Optional,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { AccessGuard } from '../../../core/guards/access.guard';
import { RequirePermission } from '../../../core/guards/require-permission.decorator';
import { LoggedInUser } from '../../../common/decorators/logged-in-user.decorator';
import type { LoggedInUser as LoggedInUserInterface } from '../../auth/interfaces/logged-in-user.interface';
import { LeaveRequestService } from '../services/leave-request.service';
import { CreateLeaveRequestDto } from '../dto/create-leave-request.dto';
import { UpdateLeaveRequestDto } from '../dto/update-leave-request.dto';
import { ApproveRequestDto } from '../dto/approve-request.dto';
import { RejectRequestDto } from '../dto/reject-request.dto';
import { CancelRequestDto } from '../dto/cancel-request.dto';
import { AdminCancelRequestDto } from '../dto/admin-cancel-request.dto';
import { ListLeaveRequestQueryDto } from '../dto/list-leave-request-query.dto';
import { AuditLog } from '../../audit/decorators/audit-log.decorator';
import { AuditLogModule } from '../../audit/enums/audit-log-module.enum';
import { AuditAction } from '../../audit/enums/audit-action.enum';
import { PermissionResolverService } from '../../rbac/services/permission-resolver.service';

@Controller('leave-requests')
@RestrictedOnExpiry()
export class LeaveRequestController {
  constructor(
    private readonly service: LeaveRequestService,
    @Optional() private readonly permissionResolver?: PermissionResolverService,
  ) {}

  private async isLeaveAdmin(user: LoggedInUserInterface): Promise<boolean> {
    if (user?.isPlatformAdmin) return true;
    if (!this.permissionResolver) return false;
    return (
      (await this.permissionResolver.hasPermission(
        user,
        'LEAVE_REQUESTS',
        'view',
      )) ||
      (await this.permissionResolver.hasPermission(
        user,
        'LEAVE_REQUESTS',
        'approve',
      ))
    );
  }

  @AuditLog(AuditLogModule.LEAVE_REQUEST, AuditAction.CREATE, 'leave_request')
  @Post()
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.CREATED)
  create(
    @LoggedInUser() user: LoggedInUserInterface,
    @Body() dto: CreateLeaveRequestDto,
  ) {
    return this.service.create(user, dto);
  }

  @Post('validate')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  validate(
    @LoggedInUser() user: LoggedInUserInterface,
    @Body() dto: CreateLeaveRequestDto,
  ) {
    return this.service.validate(user, dto);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  listMine(
    @LoggedInUser() user: LoggedInUserInterface,
    @Query() query: ListLeaveRequestQueryDto,
  ) {
    return this.service.listMine(user, query);
  }

  @Get('pending-approval')
  @UseGuards(JwtAuthGuard, AccessGuard)
  @RequirePermission('LEAVE_REQUESTS', 'approve')
  @HttpCode(HttpStatus.OK)
  pendingApproval(
    @LoggedInUser() user: LoggedInUserInterface,
    @Query() query: ListLeaveRequestQueryDto,
  ) {
    return this.service.pendingApprovals(user, query);
  }

  @Get()
  @UseGuards(JwtAuthGuard, AccessGuard)
  @RequirePermission('LEAVE_REQUESTS', 'view')
  @HttpCode(HttpStatus.OK)
  list(
    @LoggedInUser() user: LoggedInUserInterface,
    @Query() query: ListLeaveRequestQueryDto,
  ) {
    return this.service.listAll(user, query);
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async getOne(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const restrictToEmployee = !(await this.isLeaveAdmin(user));
    return this.service.getById(user, id, restrictToEmployee);
  }

  @Get(':id/history')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async history(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const restrictToEmployee = !(await this.isLeaveAdmin(user));
    return this.service.getHistory(user, id, restrictToEmployee);
  }

  @AuditLog(AuditLogModule.LEAVE_REQUEST, AuditAction.UPDATE, 'leave_request')
  @Patch(':id')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  update(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateLeaveRequestDto,
  ) {
    return this.service.updateMine(user, id, dto);
  }

  @AuditLog(AuditLogModule.LEAVE_REQUEST, AuditAction.SUBMIT, 'leave_request')
  @Post(':id/submit')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  submit(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.submitDraft(user, id);
  }

  @AuditLog(AuditLogModule.LEAVE_REQUEST, AuditAction.CANCEL, 'leave_request')
  @Post(':id/cancel')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  cancel(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelRequestDto,
  ) {
    return this.service.cancelMine(user, id, dto);
  }

  @AuditLog(AuditLogModule.LEAVE_REQUEST, AuditAction.DELETE, 'leave_request')
  @Delete(':id')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  delete(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.deleteDraft(user, id);
  }

  @AuditLog(AuditLogModule.LEAVE_REQUEST, AuditAction.APPROVE, 'leave_request')
  @Post(':id/approve')
  @UseGuards(JwtAuthGuard, AccessGuard)
  @RequirePermission('LEAVE_REQUESTS', 'approve')
  @HttpCode(HttpStatus.OK)
  approve(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApproveRequestDto,
  ) {
    return this.service.approve(user, id, dto);
  }

  @AuditLog(AuditLogModule.LEAVE_REQUEST, AuditAction.REJECT, 'leave_request')
  @Post(':id/reject')
  @UseGuards(JwtAuthGuard, AccessGuard)
  @RequirePermission('LEAVE_REQUESTS', 'approve')
  @HttpCode(HttpStatus.OK)
  reject(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RejectRequestDto,
  ) {
    return this.service.reject(user, id, dto);
  }

  /** Undo an approve/reject within 2 minutes (same approver). */
  @AuditLog(AuditLogModule.LEAVE_REQUEST, AuditAction.UPDATE, 'leave_request')
  @Post(':id/revert')
  @UseGuards(JwtAuthGuard, AccessGuard)
  @RequirePermission('LEAVE_REQUESTS', 'approve')
  @HttpCode(HttpStatus.OK)
  revert(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.revertDecision(user, id);
  }

  @AuditLog(AuditLogModule.LEAVE_REQUEST, AuditAction.CANCEL, 'leave_request')
  @Post(':id/admin-cancel')
  @UseGuards(JwtAuthGuard, AccessGuard)
  @RequirePermission('LEAVE_REQUESTS', 'delete')
  @HttpCode(HttpStatus.OK)
  adminCancel(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdminCancelRequestDto,
  ) {
    return this.service.adminCancel(user, id, dto);
  }
}
