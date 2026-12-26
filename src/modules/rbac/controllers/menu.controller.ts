import { Controller, Get, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../../core/guards/jwt-auth.guard';
import { PermissionResolverService } from '../services/permission-resolver.service';
import { LoggedInUser } from '../../../common/decorators/logged-in-user.decorator';
import { buildMenu, type MenuItem } from '../utils/build-menu';
import type { LoggedInUser as LoggedInUserInterface } from '../../auth/interfaces/logged-in-user.interface';

/**
 * MenuController
 *
 * GET /menu — Returns the user's accessible module tree for the current app.
 */
@Controller('menu')
export class MenuController {
  constructor(private readonly permissionResolver: PermissionResolverService) {}

  @Get()
  @UseGuards(JwtAuthGuard)
  async getMenu(
    @LoggedInUser() user: LoggedInUserInterface,
  ): Promise<MenuItem[]> {
    const resolved = await this.permissionResolver.resolve(user);

    return buildMenu(resolved.modules, resolved.menuGroups);
  }

  @Get('permissions')
  @UseGuards(JwtAuthGuard)
  async getPermissions(
    @LoggedInUser() user: LoggedInUserInterface,
  ): Promise<{ module_code: string; action_code: string }[]> {
    const resolved = await this.permissionResolver.resolve(user);
    const result: { module_code: string; action_code: string }[] = [];

    for (const mod of resolved.modules) {
      for (const actionName of mod.actions) {
        result.push({
          module_code: mod.code,
          action_code: actionName,
        });
      }
    }

    return result;
  }
}
