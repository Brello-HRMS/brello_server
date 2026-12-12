import { AccessGuard } from '../../../core/guards/access.guard';
import { RequirePermission } from '../../../core/guards/require-permission.decorator';
import {
  Controller,
  Get,
  Post,
  Body,
  Put,
  Param,
  Delete,
  HttpCode,
  HttpStatus,
  ParseUUIDPipe,
  UseGuards,
  Query,
  Optional,
} from '@nestjs/common';
import { ProjectService } from '../services/project.service';
import { UpdateProjectDto } from '../dto/update-project.dto';
import { ListProjectsDto } from '../dto/list-projects.dto';
import { AssignTeamDto } from '../dto/assign-team.dto';
import { UploadContractDto } from '../dto/upload-contract.dto';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { LoggedInUser } from '../../../common/decorators/logged-in-user.decorator';
import type { LoggedInUser as LoggedInUserInterface } from '../../auth/interfaces/logged-in-user.interface';
import { AuditLog } from '../../audit/decorators/audit-log.decorator';
import { AuditLogModule } from '../../audit/enums/audit-log-module.enum';
import { AuditAction } from '../../audit/enums/audit-action.enum';
import { PermissionResolverService } from '../../rbac/services/permission-resolver.service';

@Controller('projects')
@UseGuards(JwtAuthGuard, AccessGuard)
export class ProjectController {
  constructor(
    private readonly projectService: ProjectService,
    @Optional() private readonly permissionResolver?: PermissionResolverService,
  ) {}

  private async hasAdminProjectView(
    user: LoggedInUserInterface,
  ): Promise<boolean> {
    if (user?.isPlatformAdmin) return true;
    if (!this.permissionResolver) return false;
    return this.permissionResolver.hasPermission(
      user,
      'PROJECT_PROJECTS',
      'view',
    );
  }

  @Get()
  @RequirePermission('PROJECT_PROJECTS', 'view')
  @HttpCode(HttpStatus.OK)
  findAll(
    @Query() query: ListProjectsDto,
    @LoggedInUser() user: LoggedInUserInterface,
  ) {
    return this.projectService.findAll(query, user);
  }

  @Get('my-projects')
  @HttpCode(HttpStatus.OK)
  findMyProjects(
    @Query() query: ListProjectsDto,
    @LoggedInUser() user: LoggedInUserInterface,
  ) {
    return this.projectService.findMyProjects(query, user);
  }

  @Get(':id')
  @RequirePermission(['PROJECT_PROJECTS', 'EMP_PROJECT'], 'view')
  @HttpCode(HttpStatus.OK)
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @LoggedInUser() user: LoggedInUserInterface,
  ) {
    const requireTeamCheck = !(await this.hasAdminProjectView(user));
    return this.projectService.findOne(id, user, requireTeamCheck);
  }

  @AuditLog(AuditLogModule.PROJECT, AuditAction.UPDATE, 'project')
  @Put(':id')
  @RequirePermission('PROJECT_PROJECTS', 'update')
  @HttpCode(HttpStatus.OK)
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() updateProjectDto: UpdateProjectDto,
    @LoggedInUser() user: LoggedInUserInterface,
  ) {
    return this.projectService.update(id, updateProjectDto, user);
  }

  @AuditLog(AuditLogModule.PROJECT, AuditAction.DELETE, 'project')
  @Delete(':id')
  @RequirePermission('PROJECT_PROJECTS', 'delete')
  @HttpCode(HttpStatus.OK)
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @LoggedInUser() user: LoggedInUserInterface,
  ) {
    return this.projectService.remove(id, user);
  }

  @AuditLog(AuditLogModule.PROJECT, AuditAction.ASSIGN, 'project_team_member')
  @Post(':id/team')
  @RequirePermission('PROJECT_PROJECTS', 'create')
  @HttpCode(HttpStatus.OK)
  assignTeam(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignTeamDto,
    @LoggedInUser() user: LoggedInUserInterface,
  ) {
    return this.projectService.assignTeam(id, dto, user);
  }

  @Post(':id/contract')
  @RequirePermission('PROJECT_PROJECTS', 'create')
  @HttpCode(HttpStatus.CREATED)
  uploadContract(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UploadContractDto,
    @LoggedInUser() user: LoggedInUserInterface,
  ) {
    return this.projectService.uploadContract(id, dto, user);
  }

  @Get(':id/team')
  @RequirePermission(['PROJECT_PROJECTS', 'EMP_PROJECT'], 'view')
  @HttpCode(HttpStatus.OK)
  async getTeam(
    @Param('id', ParseUUIDPipe) id: string,
    @LoggedInUser() user: LoggedInUserInterface,
  ) {
    const requireTeamCheck = !(await this.hasAdminProjectView(user));
    return this.projectService.getTeam(id, user, requireTeamCheck);
  }

  @Get(':id/contracts')
  @RequirePermission(['PROJECT_PROJECTS', 'EMP_PROJECT'], 'view')
  @HttpCode(HttpStatus.OK)
  async getContracts(
    @Param('id', ParseUUIDPipe) id: string,
    @LoggedInUser() user: LoggedInUserInterface,
  ) {
    const requireTeamCheck = !(await this.hasAdminProjectView(user));
    return this.projectService.getContracts(id, user, requireTeamCheck);
  }

  @AuditLog(
    AuditLogModule.PROJECT,
    AuditAction.UNASSIGN,
    'project_team_member',
    { entityIdParam: 'userId' },
  )
  @Delete(':id/team/:userId')
  @RequirePermission('PROJECT_PROJECTS', 'delete')
  @HttpCode(HttpStatus.OK)
  removeTeamMember(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @LoggedInUser() user: LoggedInUserInterface,
  ) {
    return this.projectService.removeTeamMember(id, userId, user);
  }

  @Delete(':id/contracts/:contractId')
  @RequirePermission('PROJECT_PROJECTS', 'delete')
  @HttpCode(HttpStatus.OK)
  removeContract(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('contractId', ParseUUIDPipe) contractId: string,
    @LoggedInUser() user: LoggedInUserInterface,
  ) {
    return this.projectService.removeContract(id, contractId, user);
  }
}
