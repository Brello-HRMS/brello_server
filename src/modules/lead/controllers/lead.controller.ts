import { RequirePermission } from '../../../core/guards/require-permission.decorator';
import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Query,
  HttpCode,
  HttpStatus,
  UseGuards,
  ParseUUIDPipe,
  Res,
  Req,
} from '@nestjs/common';
import * as express from 'express';

import { ThrottlerGuard } from '@nestjs/throttler';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { PlatformAdminGuard } from '../../../core/guards/platform-admin.guard';
import { Public } from '../../../common/decorators/public.decorator';
import { LoggedInUser } from '../../../common/decorators/logged-in-user.decorator';
import { LeadService } from '../services/lead.service';
import { AuthService } from '../../auth/services/auth.service';
import { CookieService } from '../../auth/services/cookie.service';
import { CreateLeadDto } from '../dto/create-lead.dto';
import { VerifyLeadOtpDto } from '../dto/verify-lead-otp.dto';
import { UpdateLeadStatusDto } from '../dto/update-lead-status.dto';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import {
  listLeadsQuerySchema,
  type ListLeadsQueryInput,
} from '../schemas/lead.schemas';

import type { LoggedInUser as LoggedInUserInterface } from '../../auth/interfaces/logged-in-user.interface';

@Controller('leads')
@UseGuards(JwtAuthGuard)
export class LeadController {
  constructor(
    private readonly leadService: LeadService,
    private readonly authService: AuthService,
    private readonly cookieService: CookieService,
  ) {}

  @Post('register')
  @Public()
  @UseGuards(ThrottlerGuard)
  @HttpCode(HttpStatus.CREATED)
  registerLead(
    @Body() createLeadDto: CreateLeadDto,
    @LoggedInUser() user: LoggedInUserInterface,
  ) {
    return this.leadService.registerLead(createLeadDto, user);
  }

  @Post('verify-otp')
  @Public()
  @UseGuards(ThrottlerGuard)
  @HttpCode(HttpStatus.OK)
  async verifyLeadOtp(
    @Body() verifyLeadOtpDto: VerifyLeadOtpDto,
    @LoggedInUser() user: LoggedInUserInterface,
    @Res({ passthrough: true }) res: express.Response,
    @Req() req: express.Request,
  ) {
    const created = await this.leadService.verifyLeadOtp(
      verifyLeadOtpDto,
      user,
    );

    // The code proved they own the email: log them in straight away, through
    // the same session/token path as the OTP login.
    const result = await this.authService.loginAfterSignupVerification(
      created.email,
      verifyLeadOtpDto.device_fingerprint,
      { ip: req.ip, userAgent: req.headers['user-agent'] as string },
    );
    if (result.refresh_token) {
      this.cookieService.setRefreshTokenCookie(res, result.refresh_token);
    }
    const { refresh_token: _refreshToken, ...responseBody } = result;
    return responseBody;
  }

  @Get()
  @RequirePermission('LEAD', 'view')
  @UseGuards(PlatformAdminGuard)
  @HttpCode(HttpStatus.OK)
  findAll(
    @Query(new ZodValidationPipe(listLeadsQuerySchema))
    query: ListLeadsQueryInput,
    @LoggedInUser() user?: LoggedInUserInterface,
  ) {
    return this.leadService.findAll(
      { status: query.status, source: query.source },
      user,
    );
  }

  @Get(':id')
  @RequirePermission('LEAD', 'view')
  @UseGuards(PlatformAdminGuard)
  @HttpCode(HttpStatus.OK)
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @LoggedInUser() user?: LoggedInUserInterface,
  ) {
    return this.leadService.findOne(id, user);
  }

  @Patch(':id/status')
  @RequirePermission('LEAD', 'update')
  @UseGuards(PlatformAdminGuard)
  @HttpCode(HttpStatus.OK)
  updateStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateLeadStatusDto,
    @LoggedInUser() user?: LoggedInUserInterface,
  ) {
    return this.leadService.updateStatus(id, dto.status, user);
  }
}
