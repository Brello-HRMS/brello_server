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
} from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { AccessGuard } from '../../../core/guards/access.guard';
import { LoggedInUser } from '../../../common/decorators/logged-in-user.decorator';
import type { LoggedInUser as LoggedInUserInterface } from '../../auth/interfaces/logged-in-user.interface';
import { TimesheetService } from '../services/timesheet.service';
import { CreateTimesheetDto } from '../dto/create-timesheet.dto';
import { UpdateTimesheetDto } from '../dto/update-timesheet.dto';
import { TimesheetCalendarQueryDto } from '../dto/timesheet-calendar-query.dto';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import {
  submitTimesheetSchema,
  adminTimesheetQuerySchema,
  rejectTimesheetSchema,
  bulkApproveTimesheetSchema,
  bulkRejectTimesheetSchema,
  type BulkApproveTimesheetInput,
  type BulkRejectTimesheetInput,
  type SubmitTimesheetInput,
  type AdminTimesheetQueryInput,
  type RejectTimesheetInput,
} from '../schemas/timesheet.schemas';
import { RequirePermission } from 'src/core/guards/require-permission.decorator';

@Controller('timesheet')
@RestrictedOnExpiry()
@UseGuards(JwtAuthGuard, AccessGuard)
export class TimesheetController {
  constructor(private readonly timesheetService: TimesheetService) {}

  // ─── Dashboard ──────────────────────────────────────────────────────────────

  @Get('dashboard')
  @RequirePermission(['PROJECT_TIMESHEET', 'EMP_TIMESHEET'], 'view')
  getDashboard(@LoggedInUser() user: LoggedInUserInterface) {
    return this.timesheetService.getDashboard(user);
  }

  // ─── Assigned Projects Dropdown ─────────────────────────────────────────────

  @Get('projects')
  @RequirePermission(['PROJECT_TIMESHEET', 'EMP_TIMESHEET'], 'view')
  getAssignedProjects(@LoggedInUser() user: LoggedInUserInterface) {
    return this.timesheetService.getAssignedProjects(user);
  }

  // ─── Calendar ───────────────────────────────────────────────────────────────

  @Get('calendar')
  @RequirePermission(['PROJECT_TIMESHEET', 'EMP_TIMESHEET'], 'view')
  getCalendarEntries(
    @LoggedInUser() user: LoggedInUserInterface,
    @Query() query: TimesheetCalendarQueryDto,
  ) {
    return this.timesheetService.getCalendarEntries(user, query);
  }

  // ─── Create ─────────────────────────────────────────────────────────────────

  @Post()
  @RequirePermission(['PROJECT_TIMESHEET', 'EMP_TIMESHEET'], 'create')
  @HttpCode(HttpStatus.CREATED)
  createEntry(
    @LoggedInUser() user: LoggedInUserInterface,
    @Body() dto: CreateTimesheetDto,
  ) {
    return this.timesheetService.createEntry(user, dto);
  }

  // ─── Update ─────────────────────────────────────────────────────────────────

  @Patch(':id')
  @RequirePermission(['PROJECT_TIMESHEET', 'EMP_TIMESHEET'], 'update')
  updateEntry(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTimesheetDto,
  ) {
    return this.timesheetService.updateEntry(user, id, dto);
  }

  // ─── Submit & Approval ──────────────────────────────────────────────────────

  @Post('submit')
  @RequirePermission(['PROJECT_TIMESHEET', 'EMP_TIMESHEET'], 'create')
  @HttpCode(HttpStatus.OK)
  submitEntries(
    @LoggedInUser() user: LoggedInUserInterface,
    @Body(new ZodValidationPipe(submitTimesheetSchema))
    dto: SubmitTimesheetInput,
  ) {
    return this.timesheetService.submitEntries(user, dto);
  }

  @Get('admin/entries')
  @RequirePermission(['PROJECT_TIMESHEET', 'ATTENDANCE'], 'approve')
  listAdminEntries(
    @LoggedInUser() user: LoggedInUserInterface,
    @Query(new ZodValidationPipe(adminTimesheetQuerySchema))
    query: AdminTimesheetQueryInput,
  ) {
    return this.timesheetService.listAdminEntries(user, query);
  }

  /** Approves many entries; every id gets its own result. */
  @Post('bulk-approve')
  @RequirePermission(['PROJECT_TIMESHEET', 'ATTENDANCE'], 'approve')
  @HttpCode(HttpStatus.OK)
  bulkApprove(
    @LoggedInUser() user: LoggedInUserInterface,
    @Body(new ZodValidationPipe(bulkApproveTimesheetSchema))
    dto: BulkApproveTimesheetInput,
  ) {
    return this.timesheetService.bulkReview(user, 'approve', dto.ids);
  }

  /** Rejects many entries with one optional reason; per-entry results. */
  @Post('bulk-reject')
  @RequirePermission(['PROJECT_TIMESHEET', 'ATTENDANCE'], 'approve')
  @HttpCode(HttpStatus.OK)
  bulkReject(
    @LoggedInUser() user: LoggedInUserInterface,
    @Body(new ZodValidationPipe(bulkRejectTimesheetSchema))
    dto: BulkRejectTimesheetInput,
  ) {
    return this.timesheetService.bulkReview(
      user,
      'reject',
      dto.ids,
      dto.reason,
    );
  }

  @Post(':id/approve')
  @RequirePermission(['PROJECT_TIMESHEET', 'ATTENDANCE'], 'approve')
  @HttpCode(HttpStatus.OK)
  approveEntry(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.timesheetService.approveEntry(user, id);
  }

  @Post(':id/reject')
  @RequirePermission(['PROJECT_TIMESHEET', 'ATTENDANCE'], 'approve')
  @HttpCode(HttpStatus.OK)
  rejectEntry(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(rejectTimesheetSchema))
    dto?: RejectTimesheetInput,
  ) {
    return this.timesheetService.rejectEntry(user, id, dto?.reason);
  }

  // ─── Delete ─────────────────────────────────────────────────────────────────

  @Delete(':id')
  @RequirePermission(['PROJECT_TIMESHEET', 'EMP_TIMESHEET'], 'delete')
  @HttpCode(HttpStatus.OK)
  deleteEntry(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.timesheetService.deleteEntry(user, id);
  }
}
