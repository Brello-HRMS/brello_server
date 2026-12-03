import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Status } from '../../../common/enums';
import { AttendanceRuleResolverService } from './attendance-rule-resolver.service';

describe('AttendanceRuleResolverService', () => {
  let userRepo: any;
  let ruleRepo: any;
  let geoFenceRepo: any;
  let shiftRepo: any;
  let assignmentRepo: any;
  let service: AttendanceRuleResolverService;

  beforeEach(() => {
    userRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'u-1',
        department_id: 'dept-1',
        status: Status.ACTIVE,
      }),
    };
    assignmentRepo = {
      findEffectiveRuleForEmployee: jest
        .fn()
        .mockResolvedValue({ id: 'assign-1', rule_id: 'rule-1' }),
    };
    ruleRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'rule-1',
        shift_id: 'shift-1',
        status: Status.ACTIVE,
        require_geo_fencing: true,
      }),
    };
    shiftRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'shift-1',
        status: Status.ACTIVE,
      }),
    };
    geoFenceRepo = {
      findOne: jest.fn().mockResolvedValue({ id: 'geo-1' }),
    };

    service = new AttendanceRuleResolverService(
      userRepo,
      ruleRepo,
      geoFenceRepo,
      shiftRepo,
      assignmentRepo,
    );
  });

  it('resolves rule, shift, and geofence with department fallback', async () => {
    const resolved = await service.resolveForEmployee('org-1', 'u-1');
    expect(assignmentRepo.findEffectiveRuleForEmployee).toHaveBeenCalledWith(
      'org-1',
      'u-1',
      'dept-1',
    );
    expect(resolved.geoFence).toEqual({ id: 'geo-1' });
  });

  it('rejects missing or inactive employee', async () => {
    userRepo.findOne.mockResolvedValueOnce(null);
    await expect(
      service.resolveForEmployee('org-1', 'u-missing'),
    ).rejects.toBeInstanceOf(NotFoundException);

    userRepo.findOne.mockResolvedValueOnce({
      id: 'u-1',
      department_id: null,
      status: Status.INACTIVE,
    });
    await expect(
      service.resolveForEmployee('org-1', 'u-1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects missing or inactive rule or shift', async () => {
    assignmentRepo.findEffectiveRuleForEmployee.mockResolvedValueOnce(null);
    await expect(
      service.resolveForEmployee('org-1', 'u-1'),
    ).rejects.toBeInstanceOf(NotFoundException);

    ruleRepo.findOne.mockResolvedValueOnce({
      id: 'rule-1',
      shift_id: 'shift-1',
      status: Status.INACTIVE,
    });
    await expect(
      service.resolveForEmployee('org-1', 'u-1'),
    ).rejects.toBeInstanceOf(BadRequestException);

    shiftRepo.findOne.mockResolvedValueOnce({
      id: 'shift-1',
      status: Status.INACTIVE,
    });
    await expect(
      service.resolveForEmployee('org-1', 'u-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
