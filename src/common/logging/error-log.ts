import { appendFile, mkdir, readdir, unlink } from 'fs/promises';
import { join } from 'path';

/**
 * One error, written as a single JSON line so the logs can be searched
 * (grep, jq, CloudWatch Logs Insights). Server errors (type "server_error"),
 * browser errors reported by the web and admin apps ("client_error") and
 * crashes outside a request ("process_error") share this format.
 */
export interface ErrorLogEntry {
  type: 'server_error' | 'client_error' | 'process_error';
  message: string;
  requestId?: string;
  method?: string;
  path?: string;
  status?: number;
  errorCode?: string;
  userId?: string;
  organizationId?: string;
  app?: string;
  url?: string;
  release?: string;
  userAgent?: string;
  stack?: string;
}

/** Days of error files kept in LOG_DIR. */
const KEEP_DAYS = 14;
let lastPruneDay = '';

/**
 * Writes the entry to stdout and, when LOG_DIR is set, appends it to
 * LOG_DIR/errors-YYYY-MM-DD.jsonl. That folder is mounted from the host, so
 * errors outlive the container, which a deploy replaces. Never throws.
 */
export function writeErrorLog(entry: ErrorLogEntry): void {
  const time = new Date().toISOString();
  const line = JSON.stringify({ level: 'error', time, ...entry });
  process.stdout.write(line + '\n');

  const dir = process.env.LOG_DIR;
  if (!dir) return;
  const day = time.slice(0, 10);
  void (async () => {
    try {
      await mkdir(dir, { recursive: true });
      await appendFile(join(dir, `errors-${day}.jsonl`), line + '\n');
      if (lastPruneDay !== day) {
        lastPruneDay = day;
        await pruneOldFiles(dir, day);
      }
    } catch {
      // Logging must never take the API down; stdout already has the line.
    }
  })();
}

async function pruneOldFiles(dir: string, today: string): Promise<void> {
  const cutoff = new Date(`${today}T00:00:00Z`);
  cutoff.setUTCDate(cutoff.getUTCDate() - KEEP_DAYS);
  const cutoffDay = cutoff.toISOString().slice(0, 10);
  for (const name of await readdir(dir)) {
    const match = /^errors-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(name);
    if (match && match[1] < cutoffDay) await unlink(join(dir, name));
  }
}
