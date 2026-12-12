import {
  Controller,
  Post,
  Get,
  Body,
  Param,
  Query,
  UseGuards,
  ParseUUIDPipe,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../../core/guards/jwt-auth.guard';
import { AccessGuard } from '../../../core/guards/access.guard';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { FeedbackService } from '../services/feedback.service';
import { CreateFeedbackTicketDto } from '../dto/create-feedback-ticket.dto';
import { AddCommentDto } from '../dto/add-comment.dto';
import { OrgQueryFeedbackDto } from '../dto/org-query-feedback.dto';
import { PermissionResolverService } from '../../rbac/services/permission-resolver.service';
import type { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

@UseGuards(JwtAuthGuard, AccessGuard)
@Controller('feedback-tickets')
export class FeedbackController {
  constructor(
    private readonly feedbackService: FeedbackService,
    private readonly permissionResolver: PermissionResolverService,
  ) {}

  private async canManageAllTickets(user: LoggedInUser): Promise<boolean> {
    if (user?.isPlatformAdmin) return true;
    return (
      (await this.permissionResolver.hasPermission(
        user,
        'SUPPORT_FEEDBACK',
        'view',
      )) ||
      (await this.permissionResolver.hasPermission(
        user,
        'ACCESS_USERS',
        'view',
      ))
    );
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(
    @CurrentUser() user: LoggedInUser,
    @Body() dto: CreateFeedbackTicketDto,
  ) {
    return this.feedbackService.create(
      user.userId,
      user.enterpriseId,
      user.organizationId,
      dto,
    );
  }

  @Get()
  async findAll(
    @CurrentUser() user: LoggedInUser,
    @Query() query: OrgQueryFeedbackDto,
  ) {
    const canManageAll = await this.canManageAllTickets(user);
    return this.feedbackService.findAll(
      user.organizationId,
      user.enterpriseId,
      query,
      canManageAll ? undefined : user.userId,
    );
  }

  @Get(':id')
  async findOne(
    @CurrentUser() user: LoggedInUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const canManageAll = await this.canManageAllTickets(user);
    return this.feedbackService.findOne(
      id,
      user.organizationId,
      canManageAll ? undefined : user.userId,
    );
  }

  @Post(':id/comments')
  @HttpCode(HttpStatus.CREATED)
  async addComment(
    @CurrentUser() user: LoggedInUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AddCommentDto,
  ) {
    const canManageAll = await this.canManageAllTickets(user);
    return this.feedbackService.addComment(
      id,
      user.userId,
      user.organizationId,
      dto,
      !canManageAll,
    );
  }
}
