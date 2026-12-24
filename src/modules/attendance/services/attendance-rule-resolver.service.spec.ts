import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Status } from '../../../common/enums';
import {
  AttendanceRuleResolverService,
  invalidateAttendanceRuleCache,
} from './attendance-rule-resolver.service';

describe('AttendanceRuleResolverService', () => {
  let userRepo: any;
  let ruleRepo: any;
  let geoFenceRepo: any;
  let shiftRepo: any;
  let assignmentRepo: any;
  let service: AttendanceRuleResolverService;

  beforeEach(() => {
    invalidateAttendanceRuleCache();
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

    // A rule/shift write clears the cache (AttendanceRuleCacheSubscriber).
    invalidateAttendanceRuleCache();
    ruleRepo.findOne.mockResolvedValueOnce({
      id: 'rule-1',
      shift_id: 'shift-1',
      status: Status.INACTIVE,
    });
    await expect(
      service.resolveForEmployee('org-1', 'u-1'),
    ).rejects.toBeInstanceOf(BadRequestException);

    invalidateAttendanceRuleCache();
    shiftRepo.findOne.mockResolvedValueOnce({
      id: 'shift-1',
      status: Status.INACTIVE,
    });
    await expect(
      service.resolveForEmployee('org-1', 'u-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('AttendanceRuleResolverService cache', () => {
  it('reuses a resolution until a rule change clears it', async () => {
    invalidateAttendanceRuleCache();
    const rule = {
      id: 'rule-1',
      shift_id: 'shift-1',
      status: 'ACTIVE',
      require_geo_fencing: false,
    };
    const shift = { id: 'shift-1', status: 'ACTIVE' };
    const userRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'u-9',
        department_id: null,
        status: 'ACTIVE',
      }),
    };
    const ruleRepo = { findOne: jest.fn().mockResolvedValue(rule) };
    const shiftRepo = { findOne: jest.fn().mockResolvedValue(shift) };
    const geoRepo = { findOne: jest.fn() };
    const assignmentRepo = {
      findEffectiveRuleForEmployee: jest
        .fn()
        .mockResolvedValue({ rule_id: 'rule-1' }),
    };
    const service = new AttendanceRuleResolverService(
      userRepo as never,
      ruleRepo as never,
      geoRepo as never,
      shiftRepo as never,
      assignmentRepo as never,
    );

    await service.resolveForEmployee('org-9', 'u-9');
    await service.resolveForEmployee('org-9', 'u-9');
    expect(assignmentRepo.findEffectiveRuleForEmployee).toHaveBeenCalledTimes(
      1,
    );
    // The employee itself is always re-read so status changes apply at once.
    expect(userRepo.findOne).toHaveBeenCalledTimes(2);

    invalidateAttendanceRuleCache();
    await service.resolveForEmployee('org-9', 'u-9');
    expect(assignmentRepo.findEffectiveRuleForEmployee).toHaveBeenCalledTimes(
      2,
    );
  });

  it('caches a missing rule as a fresh NotFoundException each time', async () => {
    invalidateAttendanceRuleCache();
    const service = new AttendanceRuleResolverService(
      {
        findOne: jest.fn().mockResolvedValue({
          id: 'u-8',
          department_id: null,
          status: 'ACTIVE',
        }),
      } as never,
      { findOne: jest.fn() } as never,
      { findOne: jest.fn() } as never,
      { findOne: jest.fn() } as never,
      {
        findEffectiveRuleForEmployee: jest.fn().mockResolvedValue(null),
      } as never,
    );
    const a = service.resolveForEmployee('org-8', 'u-8').catch((e) => e);
    const b = service.resolveForEmployee('org-8', 'u-8').catch((e) => e);
    const [ea, eb] = await Promise.all([a, b]);
    expect(ea).toBeInstanceOf(NotFoundException);
    expect(eb).toBeInstanceOf(NotFoundException);
    expect(ea).not.toBe(eb);
  });
});
