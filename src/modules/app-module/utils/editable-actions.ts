import { getServerCheckedActions } from '../../../core/guards/require-permission.decorator';

/** Shown for every module: the web app gates its buttons and pages on these. */
const BASIC_ACTIONS = new Set(['view', 'create', 'edit', 'update', 'delete']);

/**
 * Special actions the web app checks on a module without a matching server
 * route (e.g. the Export button). Keep in step with brello_webapp's
 * `has<Action>Access` checks.
 */
const WEBAPP_CHECKED_ACTIONS: Record<string, string[]> = {
  ORG_DEPARTMENTS: ['export'],
  ORG_DESIGNATIONS: ['export'],
  PROJECT_PROJECTS: ['export'],
  EMP_PROJECT: ['export'],
  EMP_DIRECTORY: ['export'],
  PROJECT_CLIENTS: ['export'],
  LETTER_TEMPLATES: ['clone', 'activate'],
  INTEGRATION: ['activate'],
  INTEGRATION_EMAIL: ['activate'],
  ORG_POLICIES: ['activate'],
  EMP_POLICY: ['activate'],
  ATTENDANCE: ['approve'],
  ATTENDANCE_DAILY: ['approve'],
  LEAVE_REQUESTS: ['approve'],
  OFFER_APPROVALS: ['approve'],
  OFFER_CANDIDATES: ['approve'],
  PROJECT_TIMESHEET: ['approve'],
  REIMBURSEMENT: ['approve'],
};

/**
 * Whether the role permission editor should offer this action for a module.
 * Basic CRUD always; special actions (approve, clone, export…) only where a
 * server route or the web app actually checks them.
 */
export function isEditableAction(
  moduleCode: string | null | undefined,
  actionName: string,
): boolean {
  const action = actionName.toLowerCase();
  if (BASIC_ACTIONS.has(action)) return true;
  if (!moduleCode) return false;
  return (
    getServerCheckedActions(moduleCode).has(action) ||
    (WEBAPP_CHECKED_ACTIONS[moduleCode] ?? []).includes(action)
  );
}
