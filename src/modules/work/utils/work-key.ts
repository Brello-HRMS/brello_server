import { Repository } from 'typeorm';

import { WorkProject } from '../entities/work-project.entity';

/** A project's task-key prefix: "WEB" in WEB-12. */
export const KEY_PREFIX_RE = /^[A-Z][A-Z0-9]{1,9}$/;
export const KEY_PREFIX_HINT =
  'Use 2–10 letters or numbers, starting with a letter.';

/** A task key as people type it: "web-12", "WEB-12". */
const TASK_KEY_RE = /^([A-Za-z][A-Za-z0-9]{1,9})-(\d{1,9})$/;

export const normalizePrefix = (value: string) => value.trim().toUpperCase();

/** "Mobile Banking App" → "MBA", "Payroll" → "PAYR" (same rule as the webapp). */
export function suggestKeyPrefix(name: string): string {
  const words = name
    .replace(/[^A-Za-z0-9 ]/g, '')
    .split(/\s+/)
    .filter(Boolean);
  let key =
    words.length >= 2
      ? words
          .map((w) => w[0])
          .join('')
          .slice(0, 5)
      : (words[0] ?? '').slice(0, 4);
  key = key.toUpperCase();
  if (!/^[A-Z]/.test(key)) key = `P${key}`;
  if (key.length < 2) key = `${key}WK`.slice(0, 3);
  return key.slice(0, 10);
}

/** First free variant of a prefix: WEB, WEB2, WEB3… */
export function firstFreePrefix(
  base: string,
  taken: { has(key: string): boolean },
): string {
  if (!taken.has(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const suffix = String(n);
    const candidate = `${base.slice(0, 10 - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return base;
}

export function parseTaskKey(
  key: string,
): { prefix: string; number: number } | null {
  const match = TASK_KEY_RE.exec(key.trim());
  if (!match) return null;
  return { prefix: match[1].toUpperCase(), number: Number(match[2]) };
}

/**
 * Takes the project's next task number in one atomic UPDATE … RETURNING, so
 * two tasks created at the same moment never share a key.
 */
export async function allocateTaskKey(
  repo: Repository<WorkProject>,
  project: WorkProject,
): Promise<string> {
  const result = await repo
    .createQueryBuilder()
    .update(WorkProject)
    .set({ task_seq: () => 'COALESCE(task_seq, 0) + 1' })
    .where('id = :id', { id: project.id })
    .returning(['task_seq', 'key_prefix'])
    .execute();
  const row = (
    result.raw as Array<{ task_seq: number; key_prefix?: string }>
  )[0];
  project.task_seq = Number(row.task_seq);
  // The prefix read in the same statement, in case it was just renamed
  if (row.key_prefix) project.key_prefix = row.key_prefix;
  return `${project.key_prefix}-${project.task_seq}`;
}
