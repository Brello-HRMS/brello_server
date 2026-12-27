import { RestrictedOnExpiry } from '../../billing/decorators/restricted-on-expiry.decorator';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { AttendanceService } from '../services/attendance.service';
import { CheckInDto } from '../dto/check-in.dto';
import { CheckOutDto } from '../dto/check-out.dto';
import { MeHistoryQueryDto } from '../dto/me-history-query.dto';
import { TeamTodayQueryDto } from '../dto/team-today-query.dto';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import {
  preCheckQuerySchema,
  type PreCheckQueryInput,
} from '../schemas/attendance.schemas';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { LoggedInUser } from '../../../common/decorators/logged-in-user.decorator';
import type { LoggedInUser as LoggedInUserInterface } from '../../auth/interfaces/logged-in-user.interface';
import { AuditLog } from '../../audit/decorators/audit-log.decorator';
import { AuditLogModule } from '../../audit/enums/audit-log-module.enum';
import { AuditAction } from '../../audit/enums/audit-action.enum';

@Controller('attendance')
@RestrictedOnExpiry()
@UseGuards(JwtAuthGuard)
export class AttendanceController {
  constructor(private readonly attendanceService: AttendanceService) {}

  @AuditLog(AuditLogModule.ATTENDANCE, AuditAction.CREATE, 'attendance')
  @Post('check-in')
  @HttpCode(HttpStatus.OK)
  checkIn(
    @LoggedInUser() user: LoggedInUserInterface,
    @Body() dto: CheckInDto,
    @Req() req: Request,
  ) {
    return this.attendanceService.checkIn(user, dto, req.ip);
  }

  @Get('check-in/pre-check')
  preCheck(
    @LoggedInUser() user: LoggedInUserInterface,
    @Query(new ZodValidationPipe(preCheckQuerySchema))
    query: PreCheckQueryInput,
  ) {
    return this.attendanceService.preCheckCheckIn(
      user,
      query.latitude,
      query.longitude,
    );
  }

  @AuditLog(AuditLogModule.ATTENDANCE, AuditAction.UPDATE, 'attendance')
  @Post('check-out')
  @HttpCode(HttpStatus.OK)
  checkOut(
    @LoggedInUser() user: LoggedInUserInterface,
    @Body() dto: CheckOutDto,
    @Req() req: Request,
  ) {
    return this.attendanceService.checkOut(user, dto, req.ip);
  }

  @Get('me/today')
  getToday(@LoggedInUser() user: LoggedInUserInterface) {
    return this.attendanceService.getToday(user);
  }

  @Get('me/week')
  getMyWeek(@LoggedInUser() user: LoggedInUserInterface) {
    return this.attendanceService.getMyWeekSummary(user);
  }

  @Get('me/peers/today')
  getPeersToday(@LoggedInUser() user: LoggedInUserInterface) {
    return this.attendanceService.getPeersToday(user);
  }

  @Get('me/team/today')
  getTeamToday(
    @LoggedInUser() user: LoggedInUserInterface,
    @Query() query: TeamTodayQueryDto,
  ) {
    return this.attendanceService.getTeamAttendanceToday(user, query);
  }

  @Get('me/history')
  getMyHistory(
    @LoggedInUser() user: LoggedInUserInterface,
    @Query() query: MeHistoryQueryDto,
  ) {
    return this.attendanceService.getMyHistory(user, query);
  }

  @Get('me/rules')
  getMyRules(@LoggedInUser() user: LoggedInUserInterface) {
    return this.attendanceService.getEffectiveRules(user);
  }

  @Get('rules')
  getRules(@LoggedInUser() user: LoggedInUserInterface) {
    return this.attendanceService.getEffectiveRules(user);
  }
}
