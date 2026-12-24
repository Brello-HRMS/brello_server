import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AssistantService } from './assistant.service';
import { AssistantToolsService } from './assistant-tools.service';
import type { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

describe('AssistantToolsService & AssistantService', () => {
  const employeeUser: LoggedInUser = {
    userId: 'user-1',
    enterpriseId: 'ent-1',
    organizationId: 'org-1',
    appId: 'app-1',
    isPlatformAdmin: false,
  };

  const managerUser: LoggedInUser = {
    ...employeeUser,
    userId: 'mgr-1',
  };

  const makeToolsService = () => {
    const leaveRequestService = {
      create: jest.fn().mockResolvedValue({ id: 'lr-1', status: 'PENDING' }),
      listMine: jest.fn().mockResolvedValue([]),
      pendingApprovals: jest.fn().mockResolvedValue([]),
    };
    const issuedLetterService = {
      findMine: jest.fn().mockResolvedValue([]),
      acknowledgeMine: jest.fn().mockResolvedValue({ acknowledged: true }),
    };
    const feedbackService = {
      create: jest.fn().mockResolvedValue({ id: 'fb-1' }),
    };
    const permissionResolver = {
      resolve: jest.fn().mockImplementation(async (u: LoggedInUser) => ({
        permissions: new Map(),
        modules:
          u.userId === 'mgr-1'
            ? [{ code: 'EMP_LEAVE_APPROVAL', actions: new Set(['approve']) }]
            : [],
        planId: null,
      })),
    };
    const tools = new AssistantToolsService(
      { getMyBalance: jest.fn().mockResolvedValue([]) } as never,
      leaveRequestService as never,
      { getToday: jest.fn().mockResolvedValue({}) } as never,
      { getEmployeeHolidays: jest.fn().mockResolvedValue([]) } as never,
      { getMyPayslips: jest.fn().mockResolvedValue([]) } as never,
      { findGrouped: jest.fn().mockResolvedValue([]) } as never,
      { findMine: jest.fn().mockResolvedValue([]) } as never,
      issuedLetterService as never,
      feedbackService as never,
      permissionResolver as never,
      {
        listProjects: jest.fn(),
        getMyFocus: jest.fn(),
        createTask: jest.fn(),
      } as never,
    );
    return { tools, leaveRequestService, issuedLetterService, feedbackService };
  };

  it('filters manager-only tools from regular employees', async () => {
    const { tools } = makeToolsService();
    const empToolNames = (await tools.getToolsForUser(employeeUser)).map(
      (t) => t.name,
    );
    const mgrToolNames = (await tools.getToolsForUser(managerUser)).map(
      (t) => t.name,
    );

    expect(empToolNames).not.toContain('get_pending_leave_approvals');
    expect(mgrToolNames).toContain('get_pending_leave_approvals');
  });

  it('enforces userId + organizationId ownership on pending action confirmation', async () => {
    const { tools, leaveRequestService } = makeToolsService();
    const service = new AssistantService(tools);

    const store = (
      service as unknown as {
        pendingActions: Map<string, Record<string, unknown>>;
      }
    ).pendingActions;

    store.set('act-1', {
      id: 'act-1',
      userId: employeeUser.userId,
      organizationId: employeeUser.organizationId,
      actionType: 'apply_leave',
      title: 'Apply Casual Leave',
      summary: '2026-12-20 to 2026-12-20',
      payload: {
        leave_type_id: 'lt-1',
        from_date: '2026-12-20',
        to_date: '2026-12-20',
        reason: 'Personal',
      },
      expiresAt: Date.now() + 60_000,
    });

    await expect(service.confirmAction(managerUser, 'act-1')).rejects.toThrow(
      NotFoundException,
    );

    const res = await service.confirmAction(employeeUser, 'act-1');
    expect(res.executed).toBe(true);
    expect(leaveRequestService.create).toHaveBeenCalledTimes(1);
  });

  it('rejects expired pending actions', async () => {
    const { tools } = makeToolsService();
    const service = new AssistantService(tools);
    const store = (
      service as unknown as {
        pendingActions: Map<string, Record<string, unknown>>;
      }
    ).pendingActions;

    store.set('act-expired', {
      id: 'act-expired',
      userId: employeeUser.userId,
      organizationId: employeeUser.organizationId,
      actionType: 'acknowledge_letter',
      title: 'Acknowledge Letter',
      summary: 'Offer Letter',
      payload: { letter_id: 'let-1' },
      expiresAt: Date.now() - 1000,
    });

    await expect(
      service.confirmAction(employeeUser, 'act-expired'),
    ).rejects.toThrow(BadRequestException);
  });
});
