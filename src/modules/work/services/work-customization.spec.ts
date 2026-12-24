import { BadRequestException } from '@nestjs/common';
import { WorkCustomizationService } from './work-customization.service';
import {
  assertPriority,
  assertTaskType,
  DEFAULT_PRIORITIES,
  DEFAULT_TASK_TYPES,
  defaultPriorityKey,
  defaultTypeKey,
  validatePriorities,
  validateTabSettings,
  validateTypes,
  type WorkTypeDef,
} from '../utils/work-schema';
import type { WorkProject } from '../entities/work-project.entity';
import type { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'u-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

const FEATURE: WorkTypeDef = {
  key: 'FEATURE',
  label: 'Feature',
  color: '#0891b2',
  icon: 'rocket',
};

describe('work schema rules', () => {
  it('uses the defaults for projects that never customised', () => {
    const p = { task_types: null, priorities: null };
    expect(defaultTypeKey(p)).toBe('TASK');
    expect(defaultPriorityKey(p)).toBe('MEDIUM');
    expect(() => assertTaskType(p, 'BUG')).not.toThrow();
    expect(() => assertPriority(p, 'URGENT')).not.toThrow();
  });

  it('refuses unknown, archived and sub-item types but lets a task keep its own', () => {
    const p = {
      task_types: [
        ...DEFAULT_TASK_TYPES.map((t) =>
          t.key === 'STORY' ? { ...t, archived: true } : t,
        ),
        FEATURE,
      ],
    };
    expect(() => assertTaskType(p, 'FEATURE')).not.toThrow();
    expect(() => assertTaskType(p, 'NOPE')).toThrow(BadRequestException);
    expect(() => assertTaskType(p, 'SUB_ITEM')).toThrow(BadRequestException);
    expect(() => assertTaskType(p, 'STORY')).toThrow(/archived/);
    expect(() => assertTaskType(p, 'STORY', 'STORY')).not.toThrow();
  });

  it('falls back to another type when TASK is gone', () => {
    const p = {
      task_types: DEFAULT_TASK_TYPES.filter((t) => t.key !== 'TASK').concat(
        FEATURE,
      ),
    };
    expect(defaultTypeKey(p)).toBe('STORY');
  });

  it('keeps Epic and Sub-item and at least one other type', () => {
    expect(() =>
      validateTypes(DEFAULT_TASK_TYPES.filter((t) => t.key !== 'EPIC')),
    ).toThrow(/Epic/);
    expect(() =>
      validateTypes(
        DEFAULT_TASK_TYPES.map((t) =>
          t.key === 'SUB_ITEM' ? { ...t, archived: true } : t,
        ),
      ),
    ).toThrow(/archived/);
    expect(() =>
      validateTypes(
        DEFAULT_TASK_TYPES.filter((t) => ['EPIC', 'SUB_ITEM'].includes(t.key)),
      ),
    ).toThrow(/at least one/);
  });

  it('checks keys, duplicate names, colours and icons', () => {
    const base = DEFAULT_TASK_TYPES;
    expect(() =>
      validateTypes([...base, { ...FEATURE, key: 'bad key' }]),
    ).toThrow(/key/);
    expect(() => validateTypes([...base, { ...FEATURE, key: 'TASK' }])).toThrow(
      /twice/,
    );
    expect(() =>
      validateTypes([...base, { ...FEATURE, label: 'bug' }]),
    ).toThrow(/named/);
    expect(() =>
      validateTypes([...base, { ...FEATURE, color: 'red' }]),
    ).toThrow(/colour/);
    expect(() =>
      validateTypes([...base, { ...FEATURE, icon: 'skull' }]),
    ).toThrow(/icon/);
    expect(
      validateTypes([...base, { ...FEATURE, label: '  Feature ' }]).at(-1)
        ?.label,
    ).toBe('Feature');
  });

  it('needs 2–10 priorities and picks a default when none is marked', () => {
    expect(() => validatePriorities(DEFAULT_PRIORITIES.slice(0, 1))).toThrow(
      /between/,
    );
    const two = validatePriorities(
      DEFAULT_PRIORITIES.slice(0, 3).map(({ is_default: _d, ...p }) => p),
    );
    expect(two.filter((p) => p.is_default).map((p) => p.key)).toEqual(['HIGH']);
    expect(() =>
      validatePriorities(
        DEFAULT_PRIORITIES.map((p) => ({ ...p, is_default: true })),
      ),
    ).toThrow(/one default/);
  });

  it('fills in missing tabs and keeps the default tab visible', () => {
    const tabs = validateTabSettings({
      hidden: ['docs'],
      order: ['list', 'board'],
      default_tab: 'list',
    });
    expect(tabs.order.slice(0, 3)).toEqual(['list', 'board', 'backlog']);
    expect(tabs.order).toHaveLength(7);
    expect(() =>
      validateTabSettings({
        hidden: ['board'],
        order: [],
        default_tab: 'board',
      }),
    ).toThrow(/default tab/);
  });
});

// ─── Service ─────────────────────────────────────────────────────────────────

const makeService = (
  project: Partial<WorkProject>,
  used: { tasks?: string[] } = {},
) => {
  const service = Object.create(
    WorkCustomizationService.prototype,
  ) as WorkCustomizationService;
  const stored: { project: Partial<WorkProject> } = {
    project: { id: 'p-1', organization_id: 'org-1', ...project },
  };
  const em = { update: jest.fn().mockResolvedValue(undefined) };
  const usedIn = (where: { task_type?: string; priority?: string }) =>
    (used.tasks ?? []).includes(where.task_type ?? where.priority ?? '');
  const prefRow: { current: null | { prefs: Record<string, unknown> } } = {
    current: null,
  };
  Object.assign(service, {
    projectRepo: { findOne: jest.fn(async () => stored.project) },
    taskRepo: { exists: jest.fn(async ({ where }) => usedIn(where)) },
    templateRepo: { exists: jest.fn(async () => false) },
    prefRepo: {
      findOne: jest.fn(async () => prefRow.current),
      create: jest.fn((v: { prefs: Record<string, unknown> }) => v),
      save: jest.fn(async (row: { prefs: Record<string, unknown> }) => {
        prefRow.current = row;
        return row;
      }),
    },
    dataSource: {
      transaction: jest.fn(async (fn: (e: typeof em) => Promise<void>) =>
        fn(em),
      ),
    },
  });
  return { service, em };
};

describe('WorkCustomizationService', () => {
  it('refuses to drop a type that tasks still use without a replacement', async () => {
    const { service } = makeService({}, { tasks: ['BUG'] });
    await expect(
      service.updateCustomization(user, 'p-1', {
        task_types: DEFAULT_TASK_TYPES.filter((t) => t.key !== 'BUG'),
      }),
    ).rejects.toThrow(/Bug/);
  });

  it('moves tasks and templates to the replacement and saves the lists', async () => {
    const { service, em } = makeService({}, { tasks: ['BUG'] });
    const types = DEFAULT_TASK_TYPES.filter((t) => t.key !== 'BUG').concat({
      ...FEATURE,
      key: 'DEFECT',
      label: 'Defect',
    });
    const res = await service.updateCustomization(user, 'p-1', {
      task_types: types,
      type_replacements: { BUG: 'DEFECT' },
    });
    expect(res.moved_types).toEqual({ BUG: 'DEFECT' });
    const calls = em.update.mock.calls as unknown[][];
    expect(calls[0]).toEqual([
      expect.anything(),
      { project_id: 'p-1', organization_id: 'org-1', task_type: 'BUG' },
      { task_type: 'DEFECT' },
    ]);
    expect(calls).toHaveLength(3); // tasks, templates, project
    expect(calls[2][2]).toMatchObject({ task_types: expect.any(Array) });
  });

  it('refuses a replacement that is archived or removed', async () => {
    const { service } = makeService({}, { tasks: ['BUG'] });
    await expect(
      service.updateCustomization(user, 'p-1', {
        task_types: DEFAULT_TASK_TYPES.filter((t) => t.key !== 'BUG').map(
          (t) => (t.key === 'STORY' ? { ...t, archived: true } : t),
        ),
        type_replacements: { BUG: 'STORY' },
      }),
    ).rejects.toThrow(/kept and not archived/);
  });

  it('merges personal preferences and removes keys sent as null', async () => {
    const { service } = makeService({});
    await service.savePreferences(user, 'p-1', {
      list_sort: 'priority',
      board_group: 'assignee',
    });
    const prefs = await service.savePreferences(user, 'p-1', {
      board_group: null,
      list_columns: [{ key: 'title', width: 320 }],
    });
    expect(prefs).toEqual({
      list_sort: 'priority',
      list_columns: [{ key: 'title', width: 320 }],
    });
  });
});
