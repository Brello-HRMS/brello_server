import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { PlanApp } from '../entities/plan-app.entity';
import { Status } from '../../../common/enums';

@Injectable()
export class PlanAppRepository {
  constructor(
    @InjectRepository(PlanApp)
    private readonly repository: Repository<PlanApp>,
  ) {}

  async syncAppsForPlan(planId: string, appIds: string[]): Promise<void> {
    const all = await this.repository.find({ where: { plan_id: planId } });
    const newSet = new Set(appIds);
    const existingMap = new Map(all.map((e) => [e.app_id, e]));

    const toDeactivate = all
      .filter((e) => !newSet.has(e.app_id) && e.is_active)
      .map((e) => e.id);
    if (toDeactivate.length) {
      await this.repository.update(
        { id: In(toDeactivate) },
        { is_active: false },
      );
    }

    const toReactivate: string[] = [];
    const toCreate: PlanApp[] = [];
    for (const appId of new Set(appIds)) {
      const existing = existingMap.get(appId);
      if (existing) {
        if (!existing.is_active) toReactivate.push(existing.id);
      } else {
        toCreate.push(
          this.repository.create({
            plan_id: planId,
            app_id: appId,
            is_active: true,
          }),
        );
      }
    }
    if (toReactivate.length) {
      await this.repository.update(
        { id: In(toReactivate) },
        { is_active: true },
      );
    }
    if (toCreate.length) await this.repository.save(toCreate);
  }

  async getAppsForPlan(planId: string): Promise<PlanApp[]> {
    return this.repository.find({
      where: { plan_id: planId, is_active: true, status: Status.ACTIVE },
    });
  }
}
