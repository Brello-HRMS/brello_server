import {
  BadRequestException,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../../core/guards/jwt-auth.guard';
import { PlatformAdminGuard } from '../../../core/guards/platform-admin.guard';
import { AuditService } from '../services/audit.service';
import { PlatformAuditLogQueryDto } from '../dto/audit-log-query.dto';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import {
  platformAuditFilterQuerySchema,
  platformAuditStatsQuerySchema,
  platformEntityHistoryQuerySchema,
  type PlatformAuditFilterQueryInput,
  type PlatformAuditStatsQueryInput,
  type PlatformEntityHistoryQueryInput,
} from '../schemas/audit.schemas';

@UseGuards(JwtAuthGuard, PlatformAdminGuard)
@Controller('platform/audit-logs')
export class PlatformAuditController {
  constructor(private readonly auditService: AuditService) {}

  @Get()
  findAll(@Query() query: PlatformAuditLogQueryDto) {
    return this.auditService.findByPlatform(query);
  }

  @Get('filter-options')
  getFilterOptions(
    @Query(new ZodValidationPipe(platformAuditFilterQuerySchema))
    query: PlatformAuditFilterQueryInput,
  ) {
    return this.auditService.getFilterOptions(query.organization_id);
  }

  @Get('stats')
  getStats(
    @Query(new ZodValidationPipe(platformAuditStatsQuerySchema))
    query: PlatformAuditStatsQueryInput,
  ) {
    if (query.organization_id) {
      return this.auditService.getStatsByOrg(
        query.organization_id,
        query.date_from,
        query.date_to,
      );
    }
    return this.auditService.getPlatformStats(query.date_from, query.date_to);
  }

  @Get('entity/:entityType/:entityId')
  getEntityHistory(
    @Query(new ZodValidationPipe(platformEntityHistoryQuerySchema))
    query: PlatformEntityHistoryQueryInput,
    @Param('entityType') entityType: string,
    @Param('entityId', ParseUUIDPipe) entityId: string,
  ) {
    return this.auditService.findEntityHistory(
      query.organization_id,
      entityType,
      entityId,
    );
  }
}
