import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { PayslipService } from '../services/payslip.service';
import { PayslipPdfService } from '../services/payslip-pdf.service';
import { JwtAuthGuard } from '../../../core/guards/jwt-auth.guard';
import { AccessGuard } from '../../../core/guards/access.guard';
import { RequirePermission } from '../../../core/guards/require-permission.decorator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import type { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

@Controller('payroll')
export class PayrollPayslipController {
  constructor(
    private readonly payslipService: PayslipService,
    private readonly payslipPdfService: PayslipPdfService,
  ) {}

  // ─── Admin: payslip & report (post-lock outputs) ─────────────────────────────

  @Get('runs/:id/payslips/:itemId')
  @UseGuards(JwtAuthGuard, AccessGuard)
  @RequirePermission('PAYROLL_OVERVIEW', 'view')
  getPayslip(
    @CurrentUser() user: LoggedInUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ) {
    return this.payslipService.getPayslip(user, id, itemId);
  }

  @Get('runs/:id/report')
  @UseGuards(JwtAuthGuard, AccessGuard)
  @RequirePermission('PAYROLL_OVERVIEW', 'view')
  getReport(
    @CurrentUser() user: LoggedInUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.payslipService.getReport(user, id);
  }

  @Get('runs/:id/payslips/:itemId/pdf')
  @UseGuards(JwtAuthGuard, AccessGuard)
  @RequirePermission('PAYROLL_OVERVIEW', 'view')
  getPayslipPdf(
    @CurrentUser() user: LoggedInUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ) {
    return this.payslipPdfService.getDownloadUrl(user, id, itemId);
  }

  @Get('runs/:id/payslips/:itemId/pdf/download')
  @UseGuards(JwtAuthGuard, AccessGuard)
  @RequirePermission('PAYROLL_OVERVIEW', 'view')
  async downloadPayslipPdf(
    @CurrentUser() user: LoggedInUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Res() res: Response,
  ) {
    const { buffer, fileName } = await this.payslipPdfService.getPdfBuffer(
      user,
      id,
      itemId,
    );
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(buffer);
  }

  // ─── Employee self-service: own payslips ─────────────────────────────────────

  @Get('me/payslips')
  @UseGuards(JwtAuthGuard)
  getMyPayslips(@CurrentUser() user: LoggedInUser) {
    return this.payslipService.getMyPayslips(user);
  }

  @Get('me/payslips/:itemId')
  @UseGuards(JwtAuthGuard)
  getMyPayslip(
    @CurrentUser() user: LoggedInUser,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ) {
    return this.payslipService.getMyPayslip(user, itemId);
  }

  @Get('me/payslips/:itemId/pdf')
  @UseGuards(JwtAuthGuard)
  getMyPayslipPdf(
    @CurrentUser() user: LoggedInUser,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ) {
    return this.payslipPdfService.getMyDownloadUrl(user, itemId);
  }

  @Get('me/payslips/:itemId/pdf/download')
  @UseGuards(JwtAuthGuard)
  async downloadMyPayslipPdf(
    @CurrentUser() user: LoggedInUser,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Res() res: Response,
  ) {
    const { buffer, fileName } = await this.payslipPdfService.getMyPdfBuffer(
      user,
      itemId,
    );
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(buffer);
  }
}
