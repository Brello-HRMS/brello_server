import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { RoleApp } from '../entities/role-app.entity';

@Injectable()
export class RoleAppRepository {
  constructor(
    @InjectRepository(RoleApp)
    private readonly repository: Repository<RoleApp>,
  ) {}

  /** The subset of appIds that the enterprise subscribes to (active). */
  async filterEnterpriseApps(
    enterpriseId: string,
    appIds: string[],
  ): Promise<string[]> {
    if (!appIds.length) return [];
    const rows: Array<{ app_id: string }> = await this.repository.manager.query(
      `SELECT app_id FROM enterprise_app
        WHERE enterprise_id = $1 AND status = 'ACTIVE' AND app_id = ANY($2::uuid[])`,
      [enterpriseId, appIds],
    );
    return rows.map((r) => r.app_id);
  }

  async findByRoleId(roleId: string): Promise<RoleApp[]> {
    return this.repository.find({
      where: { role_id: roleId },
      relations: ['app'],
    });
  }

  /** Role apps for many roles in one query, grouped by role id. */
  async findByRoleIds(roleIds: string[]): Promise<Map<string, RoleApp[]>> {
    const grouped = new Map<string, RoleApp[]>();
    if (!roleIds.length) return grouped;
    const rows = await this.repository.find({
      where: { role_id: In(roleIds) },
      relations: ['app'],
    });
    for (const row of rows) {
      const list = grouped.get(row.role_id);
      if (list) list.push(row);
      else grouped.set(row.role_id, [row]);
    }
    return grouped;
  }

  async syncAppsForRole(roleId: string, appIds: string[]): Promise<void> {
    const existing = await this.repository.find({ where: { role_id: roleId } });
    const existingAppIds = new Set(existing.map((ra) => ra.app_id));
    const desiredAppIds = new Set(appIds);

    const toDelete = existing.filter((ra) => !desiredAppIds.has(ra.app_id));
    const toCreate = appIds.filter((id) => !existingAppIds.has(id));

    if (toDelete.length > 0) {
      await this.repository.delete(toDelete.map((ra) => ra.id));
    }

    if (toCreate.length > 0) {
      const newEntries = toCreate.map((appId) =>
        this.repository.create({ role_id: roleId, app_id: appId }),
      );
      await this.repository.save(newEntries);
    }
  }

  async deleteByRoleId(roleId: string): Promise<void> {
    await this.repository.delete({ role_id: roleId });
  }
}
