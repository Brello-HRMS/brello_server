import type { ResolvedModule } from '../services/permission-resolver.service';
import { buildMenu } from './build-menu';

const mod = (code: string, extra: Partial<ResolvedModule> = {}) =>
  ({
    id: code,
    code,
    name: code,
    wbs_code: '1',
    parent_id: null,
    app_id: 'app',
    actions: new Set(['view']),
    ...extra,
  }) as ResolvedModule;

describe('buildMenu', () => {
  const people = mod('EMP', {
    menu_label: 'People',
    menu_order: 1,
    menu_area: 'main',
  });
  const setup = mod('ORGANISATION', {
    menu_label: 'Company setup',
    menu_order: 2,
    menu_area: 'settings',
  });
  const departments = mod('ORG_DEPARTMENTS', {
    path: '/organisation/department',
    parent_id: 'ORGANISATION',
    menu_parent_id: 'EMP',
    menu_label: 'Departments',
    menu_order: 1,
  });

  it('groups by the menu layout, not by the permission parent', () => {
    // ORGANISATION gets "view" from its permission child but has nothing to list
    const menu = buildMenu([setup, departments], [people]);
    expect(menu).toHaveLength(1);
    expect(menu[0]).toMatchObject({ label: 'People', area: 'main' });
    expect(menu[0].children?.map((c) => c.label)).toEqual(['Departments']);
  });

  it('orders by menu_order and puts modules that are not arranged last', () => {
    const menu = buildMenu([
      mod('NEW', { path: '/new', wbs_code: '0' }),
      mod('B', { path: '/b', menu_order: 2, wbs_code: '1' }),
      mod('A', { path: '/a', menu_order: 1, wbs_code: '9' }),
    ]);
    expect(menu.map((m) => m.label)).toEqual(['A', 'B', 'NEW']);
  });

  it('falls back to parent_id, name and WBS order when nothing is arranged', () => {
    const menu = buildMenu([
      mod('ROOT', { name: 'Root' }),
      mod('X10', { path: '/10', parent_id: 'ROOT', wbs_code: '1.10' }),
      mod('X2', { path: '/2', parent_id: 'ROOT', wbs_code: '1.2' }),
    ]);
    expect(menu[0].label).toBe('Root');
    expect(menu[0].children?.map((c) => c.path)).toEqual(['/2', '/10']);
  });

  it('hides empty headings and pages reached another way', () => {
    expect(
      buildMenu([
        mod('INTEGRATION'),
        mod('EMP_PROFILE_ADMIN', { path: '/employee/profile' }),
        mod('BILLING_PAYMENT', { path: '/billing/payments' }),
      ]),
    ).toEqual([]);
  });

  it('points moved pages at their current address and fixes relative paths', () => {
    const menu = buildMenu([
      mod('LEAVE_REQUESTS', { path: '/attendance/requests', menu_order: 1 }),
      mod('PROJECT_PROJECTS', { path: 'project/me', menu_order: 2 }),
    ]);
    expect(menu.map((m) => m.path)).toEqual(['/leave/requests', '/project/me']);
  });
});
