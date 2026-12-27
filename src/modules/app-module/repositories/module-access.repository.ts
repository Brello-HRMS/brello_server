import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ModuleAccess } from '../entities/module-access.entity';

@Injectable()
export class ModuleAccessRepository {
  constructor(
    @InjectRepository(ModuleAccess)
    private readonly repository: Repository<ModuleAccess>,
  ) {}

  create(data: Partial<ModuleAccess>): ModuleAccess {
    return this.repository.create(data);
  }

  async save(moduleAccess: ModuleAccess): Promise<ModuleAccess> {
    return this.repository.save(moduleAccess);
  }

  /** Insert/update many rows in one batched statement. */
  async saveMany(rows: ModuleAccess[]): Promise<ModuleAccess[]> {
    if (!rows.length) return [];
    return this.repository.save(rows);
  }

  /**
   * Module-access rows, narrowed in SQL: to one organisation's roles and/or
   * one role. With no filter every row is returned (platform admins only).
   */
  async findAll(
    filter: { organizationId?: string; roleId?: string } = {},
  ): Promise<ModuleAccess[]> {
    const qb = this.repository
      .createQueryBuilder('ma')
      .leftJoinAndSelect('ma.role', 'role')
      .leftJoinAndSelect('ma.module', 'module')
      .leftJoinAndSelect('ma.action', 'action')
      .orderBy('ma.created_at', 'DESC');
    if (filter.organizationId) {
      qb.andWhere('role.organization_id = :organizationId', {
        organizationId: filter.organizationId,
      });
    }
    if (filter.roleId) {
      qb.andWhere('ma.role_id = :roleId', { roleId: filter.roleId });
    }
    return qb.getMany();
  }

  async findOneById(id: string): Promise<ModuleAccess> {
    const moduleAccess = await this.repository.findOne({
      where: { id },
      relations: ['role', 'module', 'action'],
    });
    if (!moduleAccess) {
      throw new NotFoundException(`ModuleAccess with ID "${id}" not found`);
    }
    return moduleAccess;
  }

  async findOne(options: any): Promise<ModuleAccess | null> {
    return this.repository.findOne(options);
  }

  async findByRoleModuleAction(
    roleId: string,
    moduleId: string,
    actionId: string,
  ): Promise<ModuleAccess | null> {
    return this.repository.findOne({
      where: {
        role_id: roleId,
        module_id: moduleId,
        action_id: actionId,
      },
    });
  }

  async findByRole(roleId: string): Promise<ModuleAccess[]> {
    return this.repository.find({
      where: { role_id: roleId },
      relations: ['module', 'action'],
    });
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.repository.delete(id);
    return (result.affected ?? 0) > 0;
  }
}
