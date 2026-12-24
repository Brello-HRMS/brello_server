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
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../../core/guards/jwt-auth.guard';
import { AccessGuard } from '../../../core/guards/access.guard';
import { RequirePermission } from '../../../core/guards/require-permission.decorator';
import { LoggedInUser } from '../../../common/decorators/logged-in-user.decorator';
import type { LoggedInUser as LoggedInUserInterface } from '../../auth/interfaces/logged-in-user.interface';
import { WorkService } from '../services/work.service';
import { WorkExtrasService } from '../services/work-extras.service';
import { WorkTemplatesService } from '../services/work-templates.service';
import { WorkCustomizationService } from '../services/work-customization.service';
import {
  AddWatcherDto,
  AddWorkCommentDto,
  CreateTaskTemplateDto,
  SaveTaskAsTemplateDto,
  UpdateTaskTemplateDto,
  BulkDeleteWorkTasksDto,
  BulkUpdateWorkTasksDto,
  CreateAutomationRuleDto,
  CreateCustomFieldDto,
  CreateSavedFilterDto,
  UpdateSavedFilterDto,
  CreateSpacePageDto,
  CreateSprintDto,
  CreateTaskAttachmentDto,
  CreateTaskLinkDto,
  CreateWorkProjectDto,
  CreateWorkStatusDto,
  CreateWorkTaskDto,
  LogWorkTimeDto,
  UpdateAutomationRuleDto,
  UpdateSpacePageDto,
  UpdateSprintDto,
  UpdateWorkCommentDto,
  UpdateWorkProjectDto,
  UpdateWorkStatusDto,
  UpdateWorkTaskDto,
  UpdateWorkCustomizationDto,
  WorkUserPreferencesDto,
} from '../dto/work.dto';

const WORK = 'WORK_BOARD';
/** Roles may be granted either the "Edit" or the "Update" action; both mean edit. */
const EDIT = ['update', 'edit'];

/**
 * Every route requires a valid JWT plus the matching WORK_BOARD action.
 * Comment, time-entry and saved-filter changes are further limited to their
 * author inside the service. The public email webhook lives in
 * WorkInboundController.
 */
@Controller('work')
@UseGuards(JwtAuthGuard, AccessGuard)
export class WorkController {
  constructor(
    private readonly workService: WorkService,
    private readonly extrasService: WorkExtrasService,
    private readonly templatesService: WorkTemplatesService,
    private readonly customizationService: WorkCustomizationService,
  ) {}

  @Get('projects')
  @RequirePermission(WORK, 'view')
  listProjects(@LoggedInUser() user: LoggedInUserInterface) {
    return this.workService.listProjects(user);
  }

  @Post('projects')
  @RequirePermission(WORK, 'create')
  @HttpCode(HttpStatus.CREATED)
  createProject(
    @LoggedInUser() user: LoggedInUserInterface,
    @Body() dto: CreateWorkProjectDto,
  ) {
    return this.workService.createProject(user, dto);
  }

  /** Client projects a WORK project can feed its logged time into. */
  @Get('client-projects')
  @RequirePermission(WORK, 'view')
  listClientProjects(@LoggedInUser() user: LoggedInUserInterface) {
    return this.workService.listClientProjects(user);
  }

  @Get('my-focus')
  @RequirePermission(WORK, 'view')
  getMyFocus(@LoggedInUser() user: LoggedInUserInterface) {
    return this.workService.getMyFocus(user);
  }

  @Get('projects/:projectId/board')
  @RequirePermission(WORK, 'view')
  getBoard(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ) {
    return this.workService.getProjectBoard(user, projectId);
  }

  @Post('projects/:projectId/statuses')
  @RequirePermission(WORK, 'create')
  @HttpCode(HttpStatus.CREATED)
  createStatus(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: CreateWorkStatusDto,
  ) {
    return this.workService.createStatus(user, projectId, dto);
  }

  @Patch('statuses/:id')
  @RequirePermission(WORK, EDIT)
  updateStatus(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateWorkStatusDto,
  ) {
    return this.workService.updateStatus(user, id, dto);
  }

  @Delete('statuses/:id')
  @RequirePermission(WORK, 'delete')
  deleteStatus(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.workService.deleteStatus(user, id);
  }

  @Post('projects/:projectId/fields')
  @RequirePermission(WORK, 'create')
  @HttpCode(HttpStatus.CREATED)
  createCustomField(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: CreateCustomFieldDto,
  ) {
    return this.workService.createCustomField(user, projectId, dto);
  }

  @Delete('fields/:id')
  @RequirePermission(WORK, 'delete')
  deleteCustomField(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.workService.deleteCustomField(user, id);
  }

  @Post('projects/:projectId/tasks')
  @RequirePermission(WORK, 'create')
  @HttpCode(HttpStatus.CREATED)
  createTask(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: CreateWorkTaskDto,
  ) {
    return this.workService.createTask(user, projectId, dto);
  }

  @Post('projects/:projectId/tasks/bulk-update')
  @RequirePermission(WORK, EDIT)
  @HttpCode(HttpStatus.OK)
  bulkUpdateTasks(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: BulkUpdateWorkTasksDto,
  ) {
    return this.workService.bulkUpdateTasks(user, projectId, dto);
  }

  @Post('projects/:projectId/tasks/bulk-delete')
  @RequirePermission(WORK, 'delete')
  @HttpCode(HttpStatus.OK)
  bulkDeleteTasks(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: BulkDeleteWorkTasksDto,
  ) {
    return this.workService.bulkDeleteTasks(user, projectId, dto);
  }

  /** Undo for a delete: same permission as deleting. */
  @Post('projects/:projectId/tasks/:id/restore')
  @RequirePermission(WORK, 'delete')
  @HttpCode(HttpStatus.OK)
  restoreTask(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.workService.restoreTask(user, projectId, id);
  }

  /** Open a task by its key, e.g. WEB-12 (former project keys work too). */
  @Get('tasks/by-key/:key')
  @RequirePermission(WORK, 'view')
  findTaskByKey(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('key') key: string,
  ) {
    return this.workService.findTaskByKey(user, key);
  }

  /** Whether a project key is free; project_id excludes that project's own key. */
  @Get('project-keys/check')
  @RequirePermission(WORK, 'view')
  checkKeyPrefix(
    @LoggedInUser() user: LoggedInUserInterface,
    @Query('key') key: string,
    @Query('project_id', new ParseUUIDPipe({ optional: true }))
    projectId?: string,
  ) {
    return this.workService.checkKeyPrefix(user, key, projectId);
  }

  @Get('tasks/:id')
  @RequirePermission(WORK, 'view')
  getTaskDetail(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.workService.getTaskDetail(user, id);
  }

  @Patch('tasks/:id')
  @RequirePermission(WORK, EDIT)
  updateTask(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateWorkTaskDto,
  ) {
    return this.workService.updateTask(user, id, dto);
  }

  @Delete('tasks/:id')
  @RequirePermission(WORK, 'delete')
  deleteTask(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.workService.deleteTask(user, id);
  }

  @Post('tasks/:id/comments')
  @RequirePermission(WORK, 'create')
  @HttpCode(HttpStatus.CREATED)
  addComment(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AddWorkCommentDto,
  ) {
    return this.workService.addComment(user, id, dto);
  }

  @Post('tasks/:id/clone')
  @RequirePermission(WORK, 'create')
  @HttpCode(HttpStatus.CREATED)
  cloneTask(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.workService.cloneTask(user, id);
  }

  // ─── Sprints / Cycles ──────────────────────────────────────────────────────

  @Get('projects/:projectId/sprints')
  @RequirePermission(WORK, 'view')
  listSprints(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ) {
    return this.extrasService.listSprints(user, projectId);
  }

  @Post('projects/:projectId/sprints')
  @RequirePermission(WORK, 'create')
  @HttpCode(HttpStatus.CREATED)
  createSprint(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: CreateSprintDto,
  ) {
    return this.extrasService.createSprint(user, projectId, dto);
  }

  @Post('sprints/:id/start')
  @RequirePermission(WORK, EDIT)
  @HttpCode(HttpStatus.OK)
  startSprint(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.extrasService.startSprint(user, id);
  }

  @Post('sprints/:id/complete')
  @RequirePermission(WORK, EDIT)
  @HttpCode(HttpStatus.OK)
  completeSprint(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.extrasService.completeSprint(user, id);
  }

  // ─── Task Links / Dependencies ─────────────────────────────────────────────

  @Get('projects/:projectId/links')
  @RequirePermission(WORK, 'view')
  listLinks(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ) {
    return this.extrasService.listProjectLinks(user, projectId);
  }

  @Post('tasks/:id/links')
  @RequirePermission(WORK, 'create')
  @HttpCode(HttpStatus.CREATED)
  addTaskLink(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateTaskLinkDto,
  ) {
    return this.extrasService.addTaskLink(user, id, dto);
  }

  @Delete('links/:id')
  @RequirePermission(WORK, 'delete')
  deleteTaskLink(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.extrasService.deleteTaskLink(user, id);
  }

  // ─── Automations ───────────────────────────────────────────────────────────

  @Get('projects/:projectId/automations')
  @RequirePermission(WORK, 'view')
  listAutomations(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ) {
    return this.extrasService.listAutomations(user, projectId);
  }

  @Post('projects/:projectId/automations')
  @RequirePermission(WORK, 'create')
  @HttpCode(HttpStatus.CREATED)
  createAutomation(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: CreateAutomationRuleDto,
  ) {
    return this.extrasService.createAutomation(user, projectId, dto);
  }

  @Delete('automations/:id')
  @RequirePermission(WORK, 'delete')
  deleteAutomation(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.extrasService.deleteAutomation(user, id);
  }

  // ─── Knowledge Spaces (Docs) ───────────────────────────────────────────────

  @Get('projects/:projectId/pages')
  @RequirePermission(WORK, 'view')
  listSpacePages(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ) {
    return this.extrasService.listSpacePages(user, projectId);
  }

  @Post('projects/:projectId/pages')
  @RequirePermission(WORK, 'create')
  @HttpCode(HttpStatus.CREATED)
  createSpacePage(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: CreateSpacePageDto,
  ) {
    return this.extrasService.createSpacePage(user, projectId, dto);
  }

  @Patch('pages/:id')
  @RequirePermission(WORK, EDIT)
  updateSpacePage(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSpacePageDto,
  ) {
    return this.extrasService.updateSpacePage(user, id, dto);
  }

  // ─── Time Logs & Insights ──────────────────────────────────────────────────

  @Post('tasks/:id/time-logs')
  @RequirePermission(WORK, 'create')
  @HttpCode(HttpStatus.CREATED)
  logTime(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: LogWorkTimeDto,
  ) {
    return this.extrasService.logTime(user, id, dto);
  }

  @Get('projects/:projectId/insights')
  @RequirePermission(WORK, 'view')
  getInsights(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ) {
    return this.extrasService.getProjectInsights(user, projectId);
  }

  // ─── Saved Filters ─────────────────────────────────────────────────────────

  @Get('projects/:projectId/filters')
  @RequirePermission(WORK, 'view')
  listFilters(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ) {
    return this.extrasService.listFilters(user, projectId);
  }

  @Post('projects/:projectId/filters')
  @RequirePermission(WORK, 'create')
  @HttpCode(HttpStatus.CREATED)
  createFilter(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: CreateSavedFilterDto,
  ) {
    return this.extrasService.createFilter(user, projectId, dto);
  }

  @Patch('filters/:id')
  @RequirePermission(WORK, EDIT)
  updateFilter(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSavedFilterDto,
  ) {
    return this.extrasService.updateFilter(user, id, dto);
  }

  @Delete('filters/:id')
  @RequirePermission(WORK, 'delete')
  deleteFilter(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.extrasService.deleteFilter(user, id);
  }

  // ─── Task File Attachments ─────────────────────────────────────────────────

  @Get('tasks/:id/attachments')
  @RequirePermission(WORK, 'view')
  listAttachments(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.extrasService.listAttachments(user, id);
  }

  @Post('tasks/:id/attachments')
  @RequirePermission(WORK, 'create')
  @HttpCode(HttpStatus.CREATED)
  addAttachment(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateTaskAttachmentDto,
  ) {
    return this.extrasService.addAttachment(user, id, dto);
  }

  @Delete('attachments/:id')
  @RequirePermission(WORK, 'delete')
  deleteAttachment(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.extrasService.deleteAttachment(user, id);
  }

  // ─── Project maintenance ───────────────────────────────────────────────────

  @Patch('projects/:projectId')
  @RequirePermission(WORK, EDIT)
  updateProject(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: UpdateWorkProjectDto,
  ) {
    return this.workService.updateProject(user, projectId, dto);
  }

  @Delete('projects/:projectId')
  @RequirePermission(WORK, 'delete')
  deleteProject(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ) {
    return this.workService.deleteProject(user, projectId);
  }

  // ─── Comment maintenance (author only) ─────────────────────────────────────

  @Patch('comments/:id')
  @RequirePermission(WORK, EDIT)
  updateComment(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateWorkCommentDto,
  ) {
    return this.workService.updateComment(user, id, dto);
  }

  @Delete('comments/:id')
  @RequirePermission(WORK, 'delete')
  deleteComment(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.workService.deleteComment(user, id);
  }

  // ─── Sprint maintenance ────────────────────────────────────────────────────

  @Patch('sprints/:id')
  @RequirePermission(WORK, EDIT)
  updateSprint(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSprintDto,
  ) {
    return this.extrasService.updateSprint(user, id, dto);
  }

  @Delete('sprints/:id')
  @RequirePermission(WORK, 'delete')
  deleteSprint(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.extrasService.deleteSprint(user, id);
  }

  // ─── Automation maintenance ────────────────────────────────────────────────

  @Patch('automations/:id')
  @RequirePermission(WORK, EDIT)
  updateAutomation(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAutomationRuleDto,
  ) {
    return this.extrasService.updateAutomation(user, id, dto);
  }

  // ─── Page maintenance ──────────────────────────────────────────────────────

  @Delete('pages/:id')
  @RequirePermission(WORK, 'delete')
  deleteSpacePage(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.extrasService.deleteSpacePage(user, id);
  }

  // ─── Time entries ──────────────────────────────────────────────────────────

  @Get('tasks/:id/time-logs')
  @RequirePermission(WORK, 'view')
  listTimeLogs(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.extrasService.listTimeLogs(user, id);
  }

  @Delete('time-logs/:id')
  @RequirePermission(WORK, 'delete')
  deleteTimeLog(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.extrasService.deleteTimeLog(user, id);
  }

  // ─── Watchers ──────────────────────────────────────────────────────────────
  // Watching yourself only needs view access; changing someone else's needs edit.

  @Post('tasks/:id/watch')
  @RequirePermission(WORK, 'view')
  @HttpCode(HttpStatus.OK)
  watchTask(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.workService.watchTask(user, id);
  }

  @Delete('tasks/:id/watch')
  @RequirePermission(WORK, 'view')
  unwatchTask(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.workService.unwatchTask(user, id);
  }

  @Post('tasks/:id/watchers')
  @RequirePermission(WORK, EDIT)
  @HttpCode(HttpStatus.OK)
  addWatcher(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AddWatcherDto,
  ) {
    return this.workService.addWatcher(user, id, dto.user_id);
  }

  @Delete('tasks/:id/watchers/:userId')
  @RequirePermission(WORK, EDIT)
  removeWatcher(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.workService.removeWatcher(user, id, userId);
  }

  // ─── Task templates ────────────────────────────────────────────────────────

  @Get('projects/:projectId/templates')
  @RequirePermission(WORK, 'view')
  listTemplates(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ) {
    return this.templatesService.listTemplates(user, projectId);
  }

  @Post('projects/:projectId/templates')
  @RequirePermission(WORK, 'create')
  @HttpCode(HttpStatus.CREATED)
  createTemplate(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: CreateTaskTemplateDto,
  ) {
    return this.templatesService.createTemplate(user, projectId, dto);
  }

  @Post('tasks/:id/save-as-template')
  @RequirePermission(WORK, 'create')
  @HttpCode(HttpStatus.CREATED)
  saveTaskAsTemplate(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveTaskAsTemplateDto,
  ) {
    return this.templatesService.saveTaskAsTemplate(user, id, dto);
  }

  @Patch('templates/:id')
  @RequirePermission(WORK, EDIT)
  updateTemplate(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTaskTemplateDto,
  ) {
    return this.templatesService.updateTemplate(user, id, dto);
  }

  @Delete('templates/:id')
  @RequirePermission(WORK, 'delete')
  deleteTemplate(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.templatesService.deleteTemplate(user, id);
  }

  // ─── Customization ─────────────────────────────────────────────────────────

  @Patch('projects/:projectId/customization')
  @RequirePermission(WORK, EDIT)
  updateCustomization(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: UpdateWorkCustomizationDto,
  ) {
    return this.customizationService.updateCustomization(user, projectId, dto);
  }

  @Get('projects/:projectId/customization/usage')
  @RequirePermission(WORK, 'view')
  customizationUsage(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ) {
    return this.customizationService.usage(user, projectId);
  }

  @Get('projects/:projectId/preferences')
  @RequirePermission(WORK, 'view')
  getPreferences(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ) {
    return this.customizationService.getPreferences(user, projectId);
  }

  @Put('projects/:projectId/preferences')
  @RequirePermission(WORK, 'view')
  savePreferences(
    @LoggedInUser() user: LoggedInUserInterface,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: WorkUserPreferencesDto,
  ) {
    return this.customizationService.savePreferences(user, projectId, dto);
  }
}
