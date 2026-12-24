import { BadRequestException } from '@nestjs/common';

/**
 * Per-project task types, priorities and tabs. Projects that never changed
 * them store null and use the defaults below, which match the values tasks
 * had before customization existed.
 */

/** Icon names the webapp knows how to draw (lucide icons) */
export const TYPE_ICONS = [
  'zap',
  'book-open',
  'check-square',
  'bug',
  'corner-down-right',
  'star',
  'flag',
  'wrench',
  'lightbulb',
  'shield',
  'rocket',
  'file-text',
  'target',
  'sparkles',
  'layers',
  'circle-dot',
] as const;

export const PRIORITY_ICONS = [
  'chevrons-up',
  'chevron-up',
  'equal',
  'chevron-down',
  'chevrons-down',
  'flame',
  'alert-triangle',
  'circle',
] as const;

export const WORK_VIEW_IDS = [
  'board',
  'list',
  'backlog',
  'timeline',
  'workload',
  'docs',
  'reports',
] as const;
export type WorkViewId = (typeof WORK_VIEW_IDS)[number];

export interface WorkTypeDef {
  key: string;
  label: string;
  color: string;
  icon: string;
  /** Hidden when creating or changing tasks; existing tasks keep it */
  archived?: boolean;
}

export interface WorkPriorityDef {
  key: string;
  label: string;
  color: string;
  icon: string;
  /** New tasks get this priority when none is chosen */
  is_default?: boolean;
}

export interface WorkTabSettings {
  /** Tabs left out of the project's tab bar (still reachable by link) */
  hidden: WorkViewId[];
  /** Display order; tabs not listed follow in the default order */
  order: WorkViewId[];
  /** Where opening the project lands */
  default_tab: WorkViewId;
}

/** Built in: epics group work, sub-items hang under a parent. Never removed. */
export const SYSTEM_TYPE_KEYS = ['EPIC', 'SUB_ITEM'] as const;

export const DEFAULT_TASK_TYPES: WorkTypeDef[] = [
  { key: 'TASK', label: 'Task', color: '#2563eb', icon: 'check-square' },
  { key: 'STORY', label: 'Story', color: '#16a34a', icon: 'book-open' },
  { key: 'BUG', label: 'Bug', color: '#dc2626', icon: 'bug' },
  { key: 'EPIC', label: 'Epic', color: '#7c3aed', icon: 'zap' },
  {
    key: 'SUB_ITEM',
    label: 'Sub-item',
    color: '#64748b',
    icon: 'corner-down-right',
  },
];

export const DEFAULT_PRIORITIES: WorkPriorityDef[] = [
  { key: 'URGENT', label: 'Urgent', color: '#dc2626', icon: 'chevrons-up' },
  { key: 'HIGH', label: 'High', color: '#ea580c', icon: 'chevron-up' },
  {
    key: 'MEDIUM',
    label: 'Medium',
    color: '#ca8a04',
    icon: 'equal',
    is_default: true,
  },
  { key: 'LOW', label: 'Low', color: '#2563eb', icon: 'chevron-down' },
];

export const DEFAULT_TAB_SETTINGS: WorkTabSettings = {
  hidden: [],
  order: [...WORK_VIEW_IDS],
  default_tab: 'board',
};

export interface ProjectSchemaSource {
  task_types?: WorkTypeDef[] | null;
  priorities?: WorkPriorityDef[] | null;
}

export const projectTypes = (p: ProjectSchemaSource): WorkTypeDef[] =>
  p.task_types?.length ? p.task_types : DEFAULT_TASK_TYPES;

export const projectPriorities = (p: ProjectSchemaSource): WorkPriorityDef[] =>
  p.priorities?.length ? p.priorities : DEFAULT_PRIORITIES;

export const defaultPriorityKey = (p: ProjectSchemaSource): string => {
  const list = projectPriorities(p);
  return (
    list.find((x) => x.is_default)?.key ?? list[Math.floor(list.length / 2)].key
  );
};

/** Type for new top-level work when none is chosen: "TASK" if it is usable */
export const defaultTypeKey = (p: ProjectSchemaSource): string => {
  const usable = projectTypes(p).filter(
    (t) => !t.archived && t.key !== 'SUB_ITEM' && t.key !== 'EPIC',
  );
  return usable.find((t) => t.key === 'TASK')?.key ?? usable[0]?.key ?? 'EPIC';
};

/**
 * Checks a type chosen for a task. Archived types are refused for new values
 * (`current` lets a task keep the type it already has). SUB_ITEM is set by the
 * server from parent_task_id, never chosen.
 */
export const assertTaskType = (
  p: ProjectSchemaSource,
  key: string,
  current?: string,
) => {
  if (key === current) return;
  const def = projectTypes(p).find((t) => t.key === key);
  if (!def || def.key === 'SUB_ITEM') {
    throw new BadRequestException(
      `"${key}" is not a task type in this project.`,
    );
  }
  if (def.archived) {
    throw new BadRequestException(`The "${def.label}" type is archived.`);
  }
};

export const assertPriority = (p: ProjectSchemaSource, key: string) => {
  if (!projectPriorities(p).some((x) => x.key === key)) {
    throw new BadRequestException(
      `"${key}" is not a priority in this project.`,
    );
  }
};

// ─── Validating a new schema ─────────────────────────────────────────────────

const KEY_RE = /^[A-Z][A-Z0-9_]{0,23}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

const checkCommon = (
  kind: string,
  items: Array<{ key: string; label: string; color: string; icon: string }>,
  icons: readonly string[],
) => {
  const keys = new Set<string>();
  const labels = new Set<string>();
  for (const item of items) {
    if (!KEY_RE.test(item.key)) {
      throw new BadRequestException(
        `${kind} key "${item.key}" must be capital letters, digits or _ (max 24).`,
      );
    }
    if (keys.has(item.key)) {
      throw new BadRequestException(`${kind} key "${item.key}" is used twice.`);
    }
    keys.add(item.key);
    const label = item.label.trim();
    if (!label || label.length > 40) {
      throw new BadRequestException(`${kind} names need 1–40 characters.`);
    }
    if (labels.has(label.toLowerCase())) {
      throw new BadRequestException(
        `Two ${kind.toLowerCase()}s are named "${label}".`,
      );
    }
    labels.add(label.toLowerCase());
    if (!COLOR_RE.test(item.color)) {
      throw new BadRequestException(`${kind} colours must look like #1a2b3c.`);
    }
    if (!icons.includes(item.icon)) {
      throw new BadRequestException(
        `Unknown ${kind.toLowerCase()} icon "${item.icon}".`,
      );
    }
  }
};

/** Normalises and checks a full list of task types. */
export const validateTypes = (types: WorkTypeDef[]): WorkTypeDef[] => {
  if (types.length > 20) throw new BadRequestException('Up to 20 task types.');
  checkCommon('Type', types, TYPE_ICONS);
  for (const sys of SYSTEM_TYPE_KEYS) {
    const def = types.find((t) => t.key === sys);
    if (!def) {
      throw new BadRequestException(
        `The ${sys === 'EPIC' ? 'Epic' : 'Sub-item'} type can't be removed.`,
      );
    }
    if (def.archived) {
      throw new BadRequestException(`The ${def.label} type can't be archived.`);
    }
  }
  if (
    !types.some(
      (t) => !t.archived && !SYSTEM_TYPE_KEYS.includes(t.key as never),
    )
  ) {
    throw new BadRequestException(
      'Keep at least one task type besides Epic and Sub-item.',
    );
  }
  return types.map((t) => ({
    key: t.key,
    label: t.label.trim(),
    color: t.color.toLowerCase(),
    icon: t.icon,
    ...(t.archived ? { archived: true } : {}),
  }));
};

/** Normalises and checks a full list of priorities (highest first). */
export const validatePriorities = (
  list: WorkPriorityDef[],
): WorkPriorityDef[] => {
  if (list.length < 2 || list.length > 10) {
    throw new BadRequestException('Use between 2 and 10 priorities.');
  }
  checkCommon('Priority', list, PRIORITY_ICONS);
  const defaults = list.filter((p) => p.is_default).length;
  if (defaults > 1) throw new BadRequestException('Only one default priority.');
  const fallback = defaults === 0 ? Math.floor(list.length / 2) : -1;
  return list.map((p, i) => ({
    key: p.key,
    label: p.label.trim(),
    color: p.color.toLowerCase(),
    icon: p.icon,
    ...(p.is_default || i === fallback ? { is_default: true } : {}),
  }));
};

export const validateTabSettings = (s: WorkTabSettings): WorkTabSettings => {
  const valid = (v: string): v is WorkViewId =>
    (WORK_VIEW_IDS as readonly string[]).includes(v);
  const hidden = [...new Set(s.hidden)].filter(valid);
  const order = [...new Set(s.order)].filter(valid);
  for (const v of WORK_VIEW_IDS) if (!order.includes(v)) order.push(v);
  if (hidden.length >= WORK_VIEW_IDS.length) {
    throw new BadRequestException('Keep at least one tab visible.');
  }
  if (!valid(s.default_tab)) {
    throw new BadRequestException(`Unknown tab "${String(s.default_tab)}".`);
  }
  if (hidden.includes(s.default_tab)) {
    throw new BadRequestException("The default tab can't be hidden.");
  }
  return { hidden, order, default_tab: s.default_tab };
};
