import { RestrictedOnExpiry } from '../../billing/decorators/restricted-on-expiry.decorator';
import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  ParseUUIDPipe,
  Query,
  HttpCode,
  UseGuards,
} from '@nestjs/common';
import { AnnouncementService } from '../services/announcement.service';
import { CreateAnnouncementDto } from '../dto/create-announcement.dto';
import { UpdateAnnouncementDto } from '../dto/update-announcement.dto';
import { AdminAnnouncementQueryDto } from '../dto/admin-query.dto';
import { JwtAuthGuard } from '../../../core/guards/jwt-auth.guard';
import { AccessGuard } from '../../../core/guards/access.guard';
import { RequirePermission } from '../../../core/guards/require-permission.decorator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { AuditLog } from '../../audit/decorators/audit-log.decorator';
import { AuditLogModule } from '../../audit/enums/audit-log-module.enum';
import { AuditAction } from '../../audit/enums/audit-action.enum';

interface AuthPayload {
  userId: string;
  enterpriseId: string;
  organizationId: string;
}

@UseGuards(JwtAuthGuard, AccessGuard)
@Controller('announcements')
@RestrictedOnExpiry()
export class AnnouncementController {
  constructor(private readonly announcementService: AnnouncementService) {}

  @AuditLog(AuditLogModule.ANNOUNCEMENT, AuditAction.CREATE, 'announcement')
  @RequirePermission('ANNOUNCEMENT', 'create')
  @Post()
  async create(
    @CurrentUser() user: AuthPayload,
    @Body() dto: CreateAnnouncementDto,
  ) {
    return this.announcementService.create(
      user.enterpriseId,
      user.organizationId,
      user.userId,
      dto,
    );
  }

  @RequirePermission('ANNOUNCEMENT', 'view')
  @Get()
  async findAll(
    @CurrentUser() user: AuthPayload,
    @Query() query: AdminAnnouncementQueryDto,
  ) {
    return this.announcementService.findAll(
      user.enterpriseId,
      user.organizationId,
      query,
    );
  }

  @RequirePermission('ANNOUNCEMENT', 'view')
  @Get(':id')
  async findOne(
    @CurrentUser() user: AuthPayload,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.announcementService.findOne(id, user.organizationId);
  }

  @RequirePermission('ANNOUNCEMENT', 'view')
  @Get(':id/readers')
  async getReaders(
    @CurrentUser() user: AuthPayload,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.announcementService.getReaders(id, user.organizationId);
  }

  @AuditLog(AuditLogModule.ANNOUNCEMENT, AuditAction.UPDATE, 'announcement')
  @RequirePermission('ANNOUNCEMENT', 'update')
  @Put(':id')
  async update(
    @CurrentUser() user: AuthPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAnnouncementDto,
  ) {
    return this.announcementService.update(
      id,
      user.userId,
      dto,
      user.organizationId,
    );
  }

  @AuditLog(AuditLogModule.ANNOUNCEMENT, AuditAction.DELETE, 'announcement')
  @RequirePermission('ANNOUNCEMENT', 'delete')
  @Delete(':id')
  @HttpCode(200)
  async remove(
    @CurrentUser() user: AuthPayload,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.announcementService.remove(
      id,
      user.userId,
      user.organizationId,
    );
  }

  @AuditLog(AuditLogModule.ANNOUNCEMENT, AuditAction.PUBLISH, 'announcement')
  @RequirePermission('ANNOUNCEMENT', 'publish')
  @Post(':id/publish')
  @HttpCode(200)
  async publish(
    @CurrentUser() user: AuthPayload,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.announcementService.publish(
      id,
      user.userId,
      user.organizationId,
    );
  }

  @AuditLog(AuditLogModule.ANNOUNCEMENT, AuditAction.ARCHIVE, 'announcement')
  @RequirePermission('ANNOUNCEMENT', 'archive')
  @Post(':id/archive')
  @HttpCode(200)
  async archive(
    @CurrentUser() user: AuthPayload,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.announcementService.archive(
      id,
      user.userId,
      user.organizationId,
    );
  }
}
