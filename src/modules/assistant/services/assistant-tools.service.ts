import { Injectable } from '@nestjs/common';
import type { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { LeaveBalanceService } from '../../leave-balance/services/leave-balance.service';
import { LeaveRequestService } from '../../leave-request/services/leave-request.service';
import { AttendanceService } from '../../attendance/services/attendance.service';
import { HolidayService } from '../../holiday/services/holiday.service';
import { PayslipService } from '../../payroll/services/payslip.service';
import { CompanyPolicyService } from '../../company-policy/services/company-policy.service';
import { ReimbursementService } from '../../reimbursement/services/reimbursement.service';
import { IssuedLetterService } from '../../letter-management/issued-letters/services/issued-letter.service';
import { FeedbackService } from '../../feedback/services/feedback.service';
import { PermissionResolverService } from '../../rbac/services/permission-resolver.service';
import { WorkService } from '../../work/services/work.service';
import { FeedbackCategory } from '../../feedback/enums/feedback-category.enum';
import { FeedbackType } from '../../feedback/enums/feedback-type.enum';

/** Turns a tool argument into text; anything that is not a plain value falls back. */
function asText(value: unknown, fallback = ''): string {
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return String(value);
  }
  return fallback;
}

export interface AssistantToolDeclaration {
  type: 'function';
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export interface PendingActionDraft {
  actionType:
    | 'apply_leave'
    | 'acknowledge_letter'
    | 'submit_feedback'
    | 'create_work_task';
  title: string;
  summary: string;
  payload: Record<string, unknown>;
}

const WRITE_TOOL_NAMES = new Set([
  'propose_apply_leave',
  'propose_acknowledge_letter',
  'propose_submit_feedback',
  'propose_create_work_task',
]);

@Injectable()
export class AssistantToolsService {
  constructor(
    private readonly leaveBalanceService: LeaveBalanceService,
    private readonly leaveRequestService: LeaveRequestService,
    private readonly attendanceService: AttendanceService,
    private readonly holidayService: HolidayService,
    private readonly payslipService: PayslipService,
    private readonly companyPolicyService: CompanyPolicyService,
    private readonly reimbursementService: ReimbursementService,
    private readonly issuedLetterService: IssuedLetterService,
    private readonly feedbackService: FeedbackService,
    private readonly permissionResolver: PermissionResolverService,
    private readonly workService: WorkService,
  ) {}

  isWriteProposal(toolName: string): boolean {
    return WRITE_TOOL_NAMES.has(toolName);
  }

  private async canApproveLeave(user: LoggedInUser): Promise<boolean> {
    if (user.isPlatformAdmin) return true;
    const resolved = await this.permissionResolver.resolve(user);
    return resolved.modules.some(
      (m) =>
        m.code.toUpperCase().includes('LEAVE') &&
        [...m.actions].some((a) => a.toLowerCase() === 'approve'),
    );
  }

  async getToolsForUser(
    user: LoggedInUser,
  ): Promise<AssistantToolDeclaration[]> {
    const tools: AssistantToolDeclaration[] = [
      {
        type: 'function',
        name: 'get_my_leave_balances',
        description:
          'Fetch the current employee leave balances and leave_type_id values.',
        parameters: { type: 'object', properties: {} },
      },
      {
        type: 'function',
        name: 'get_my_leave_requests',
        description:
          'Fetch the current employee submitted/pending leave requests.',
        parameters: { type: 'object', properties: {} },
      },
      {
        type: 'function',
        name: 'get_my_today_attendance',
        description:
          'Fetch today attendance status, check-in/out times, and shift info.',
        parameters: { type: 'object', properties: {} },
      },
      {
        type: 'function',
        name: 'get_upcoming_holidays',
        description: 'Fetch company holidays for a given year.',
        parameters: {
          type: 'object',
          properties: {
            year: {
              type: 'number',
              description: 'Calendar year, defaults to current year.',
            },
          },
        },
      },
      {
        type: 'function',
        name: 'get_my_payslips',
        description: 'Fetch the current employee monthly payslips.',
        parameters: { type: 'object', properties: {} },
      },
      {
        type: 'function',
        name: 'search_company_policies',
        description:
          'Search company policies (WFH, reimbursement, leave, code of conduct, etc.).',
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'Keyword to filter relevant policy titles/content.',
            },
          },
        },
      },
      {
        type: 'function',
        name: 'get_my_reimbursements',
        description:
          'Fetch the current employee reimbursement claims and statuses.',
        parameters: { type: 'object', properties: {} },
      },
      {
        type: 'function',
        name: 'get_my_letters',
        description:
          'Fetch issued HR letters for the current employee and whether acknowledgement is pending.',
        parameters: { type: 'object', properties: {} },
      },
      {
        type: 'function',
        name: 'propose_apply_leave',
        description:
          'Propose a leave request for explicit user confirmation. Always call get_my_leave_balances first to obtain leave_type_id.',
        parameters: {
          type: 'object',
          properties: {
            leave_type_id: {
              type: 'string',
              description: 'UUID of leave type',
            },
            leave_type_name: {
              type: 'string',
              description: 'Human-readable leave type',
            },
            from_date: { type: 'string', description: 'YYYY-MM-DD' },
            to_date: { type: 'string', description: 'YYYY-MM-DD' },
            reason: { type: 'string', description: 'Reason for leave' },
            is_half_day: {
              type: 'boolean',
              description: 'Optional half-day flag',
            },
          },
          required: [
            'leave_type_id',
            'leave_type_name',
            'from_date',
            'to_date',
            'reason',
          ],
        },
      },
      {
        type: 'function',
        name: 'propose_acknowledge_letter',
        description:
          'Propose acknowledging an issued HR letter for explicit user confirmation.',
        parameters: {
          type: 'object',
          properties: {
            letter_id: { type: 'string', description: 'UUID of issued letter' },
            title: { type: 'string', description: 'Letter title' },
          },
          required: ['letter_id', 'title'],
        },
      },
      {
        type: 'function',
        name: 'propose_submit_feedback',
        description:
          'Propose submitting a feedback or IT/HR support ticket for explicit user confirmation.',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Short ticket title' },
            description: {
              type: 'string',
              description: 'Detailed description',
            },
          },
          required: ['title', 'description'],
        },
      },
      {
        type: 'function',
        name: 'get_my_work_tasks',
        description:
          'Fetch Brello Work projects and tasks assigned to the current user.',
        parameters: { type: 'object', properties: {} },
      },
      {
        type: 'function',
        name: 'propose_create_work_task',
        description:
          'Propose creating a ticket in a Brello Work project. Always call get_my_work_tasks first to get project_id.',
        parameters: {
          type: 'object',
          properties: {
            project_id: {
              type: 'string',
              description: 'UUID of the work project',
            },
            title: { type: 'string', description: 'Ticket title' },
            priority: {
              type: 'string',
              description: 'URGENT, HIGH, MEDIUM, or LOW',
            },
          },
          required: ['project_id', 'title'],
        },
      },
    ];

    if (await this.canApproveLeave(user)) {
      tools.push({
        type: 'function',
        name: 'get_pending_leave_approvals',
        description:
          'Fetch pending team leave requests awaiting manager/HR approval.',
        parameters: { type: 'object', properties: {} },
      });
    }

    return tools;
  }

  buildPendingAction(
    toolName: string,
    args: Record<string, unknown>,
  ): PendingActionDraft {
    switch (toolName) {
      case 'propose_apply_leave': {
        const leaveTypeName = asText(args.leave_type_name, 'Leave');
        const fromDate = asText(args.from_date, '');
        const toDate = asText(args.to_date, fromDate);
        const reason = asText(args.reason, '');
        return {
          actionType: 'apply_leave',
          title: `Apply ${leaveTypeName}`,
          summary: `${fromDate} to ${toDate}${reason ? ` — ${reason}` : ''}`,
          payload: args,
        };
      }
      case 'propose_acknowledge_letter': {
        const title = asText(args.title, 'HR Letter');
        return {
          actionType: 'acknowledge_letter',
          title: 'Acknowledge HR Letter',
          summary: `Mark "${title}" as acknowledged`,
          payload: args,
        };
      }
      case 'propose_submit_feedback': {
        const title = asText(args.title, 'Support Ticket');
        return {
          actionType: 'submit_feedback',
          title: 'Submit Feedback Ticket',
          summary: title,
          payload: args,
        };
      }
      case 'propose_create_work_task': {
        const title = asText(args.title, 'New Ticket');
        return {
          actionType: 'create_work_task',
          title: 'Create Work Ticket',
          summary: title,
          payload: args,
        };
      }
      default:
        throw new Error(`Unsupported write proposal tool: ${toolName}`);
    }
  }

  async executeReadTool(
    user: LoggedInUser,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    switch (toolName) {
      case 'get_my_leave_balances':
        return this.leaveBalanceService.getMyBalance(user);
      case 'get_my_leave_requests':
        return this.leaveRequestService.listMine(user, {} as never);
      case 'get_my_today_attendance':
        return this.attendanceService.getToday(user);
      case 'get_upcoming_holidays': {
        const year =
          typeof args.year === 'number' ? args.year : new Date().getFullYear();
        return this.holidayService.getEmployeeHolidays(user, year);
      }
      case 'get_my_payslips':
        return this.payslipService.getMyPayslips(user);
      case 'search_company_policies': {
        const grouped = await this.companyPolicyService.findGrouped(user);
        const query = asText(args.query, '').trim().toLowerCase();
        if (!query || !Array.isArray(grouped)) return grouped;
        return grouped
          .map(
            (g: {
              name?: string;
              policies?: Array<{ title?: string; content?: string }>;
            }) => ({
              ...g,
              policies: (g.policies ?? []).filter(
                (p) =>
                  (p.title ?? '').toLowerCase().includes(query) ||
                  (p.content ?? '').toLowerCase().includes(query) ||
                  (g.name ?? '').toLowerCase().includes(query),
              ),
            }),
          )
          .filter((g) => g.policies.length > 0);
      }
      case 'get_my_reimbursements':
        return this.reimbursementService.findMine(
          user.userId,
          user.enterpriseId,
          user.organizationId,
          {} as never,
        );
      case 'get_my_letters':
        return this.issuedLetterService.findMine(user);
      case 'get_my_work_tasks': {
        const [projects, tasks] = await Promise.all([
          this.workService.listProjects(user),
          this.workService.getMyFocus(user),
        ]);
        return { projects, tasks };
      }
      case 'get_pending_leave_approvals':
        if (!(await this.canApproveLeave(user))) {
          return { error: 'Not authorized to view team leave approvals.' };
        }
        return this.leaveRequestService.pendingApprovals(user, {} as never);
      default:
        return { error: `Unknown tool: ${toolName}` };
    }
  }

  async executeConfirmedAction(
    user: LoggedInUser,
    actionType: PendingActionDraft['actionType'],
    payload: Record<string, unknown>,
  ): Promise<unknown> {
    switch (actionType) {
      case 'apply_leave':
        return this.leaveRequestService.create(user, {
          leave_type_id: asText(payload.leave_type_id, ''),
          from_date: asText(payload.from_date, ''),
          to_date: asText(payload.to_date ?? payload.from_date, ''),
          reason: asText(payload.reason, 'Requested via Brello Assistant'),
          is_half_day: Boolean(payload.is_half_day ?? false),
        } as never);
      case 'acknowledge_letter':
        return this.issuedLetterService.acknowledgeMine(
          user,
          asText(payload.letter_id, ''),
        );
      case 'submit_feedback':
        return this.feedbackService.create(
          user.userId,
          user.enterpriseId,
          user.organizationId,
          {
            type: FeedbackType.FEEDBACK,
            category: FeedbackCategory.SUGGESTION,
            title: asText(payload.title, 'Assistant Ticket'),
            ticket_description: asText(payload.description, ''),
          } as never,
        );
      case 'create_work_task':
        return this.workService.createTask(
          user,
          asText(payload.project_id, ''),
          {
            title: asText(payload.title, 'New Ticket'),
            priority: (payload.priority as 'MEDIUM') ?? 'MEDIUM',
          },
        );
    }
  }
}
