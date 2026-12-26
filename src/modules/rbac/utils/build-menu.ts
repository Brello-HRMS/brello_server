import type { ResolvedModule } from '../services/permission-resolver.service';

export interface MenuItem {
  label: string;
  icon?: string;
  path?: string;
  /** Top level only: 'main' (menu bar) or 'settings' (settings panel) */
  area?: string;
  children?: MenuItem[];
  actions?: string[];
}

/** Pages reached another way: invoices list payments, the directory opens profiles */
const HIDDEN_CODES = new Set([
  'BILLING_HISTORY',
  'BILLING_PAYMENT',
  'EMP_PROFILE_ADMIN',
]);
const HIDDEN_PATHS = new Set(['/billing/payments', '/admin/billing/history']);

/** Pages that moved in the webapp since their module row was written */
const MOVED_PATHS: Record<string, string> = {
  '/attendance/requests': '/leave/requests',
  '/attendance/balance': '/leave/balances',
  '/audit-logs': '/audit',
};

const EMPLOYEE_MODULE_PATHS: Record<string, string> = {
  EMP_DASHBOARD: '/',
  EMP_ATTENDANCE: '/attendance/me',
  EMP_TIMESHEET: '/timesheet/me',
  EMP_LEAVE: '/leave/me',
  EMP_HOLIDAY: '/holiday',
  EMP_REIMBURSEMENT: '/reimbursement/me',
  EMP_PAYSLIP: '/payslips/me',
  EMP_PROJECT: '/project/me',
  EMP_HR_LETTERS: '/letters/me',
  EMP_POLICY: '/policy',
  EMP_ANNOUNCEMENT: '/announcements/me',
  EMP_COMPANY_STRUCTURE: '/team',
};

function pathOf(mod: ResolvedModule, isEmployeeApp: boolean) {
  if (mod.code === 'EMP_PROFILE' && isEmployeeApp) return '/profile';
  const path = EMPLOYEE_MODULE_PATHS[mod.code] ?? mod.path;
  if (!path) return undefined;
  const absolute = path.startsWith('/') ? path : `/${path}`;
  return MOVED_PATHS[absolute] ?? absolute;
}

/** Arranged items first, in their menu order; the rest follow by WBS code */
function byMenuOrder(a: ResolvedModule, b: ResolvedModule): number {
  const orderA = a.menu_order ?? Infinity;
  const orderB = b.menu_order ?? Infinity;
  if (orderA !== orderB) return orderA - orderB;
  return a.wbs_code.localeCompare(b.wbs_code, undefined, { numeric: true });
}

/**
 * Turns the modules a user can open into the menu tree. `menuGroups` supplies
 * headings the user has no permission on themselves (e.g. "People" for someone
 * who can only open Departments).
 */
export function buildMenu(
  modules: ResolvedModule[],
  menuGroups: ResolvedModule[] = [],
): MenuItem[] {
  const isEmployeeApp = modules.some((m) => m.code === 'EMP_DASHBOARD');
  const nodes = new Map<string, ResolvedModule>();
  for (const mod of [...menuGroups, ...modules]) {
    if (HIDDEN_CODES.has(mod.code)) continue;
    if (mod.path && HIDDEN_PATHS.has(mod.path)) continue;
    nodes.set(mod.id, mod);
  }

  const roots: ResolvedModule[] = [];
  const childrenOf = new Map<string, ResolvedModule[]>();
  for (const mod of nodes.values()) {
    // An arranged module goes only where the layout puts it
    const parentId =
      mod.menu_order != null ? mod.menu_parent_id : mod.parent_id;
    if (parentId && nodes.has(parentId)) {
      childrenOf.set(parentId, [...(childrenOf.get(parentId) ?? []), mod]);
    } else {
      roots.push(mod);
    }
  }

  const toItems = (mods: ResolvedModule[], isRoot: boolean): MenuItem[] =>
    [...mods].sort(byMenuOrder).flatMap((mod) => {
      const children = toItems(childrenOf.get(mod.id) ?? [], false);
      const path = pathOf(mod, isEmployeeApp);
      // A heading with nothing under it leads nowhere
      if (!children.length && !path) return [];
      return [
        {
          label: mod.menu_label ?? mod.name,
          icon: mod.icon,
          path,
          actions: [...mod.actions],
          ...(isRoot ? { area: mod.menu_area ?? 'main' } : {}),
          ...(children.length ? { children } : {}),
        },
      ];
    });

  return toItems(roots, true);
}
