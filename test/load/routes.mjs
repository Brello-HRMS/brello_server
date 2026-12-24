/**
 * Reads every Nest controller under src/modules and lists its routes:
 * { method, path, permission, file }. Used by quality.mjs so the audit
 * always covers the whole API, including routes added later.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../src/modules',
);

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (p.endsWith('.controller.ts')) out.push(p);
  }
  return out;
}

export function loadRoutes() {
  const routes = [];
  for (const file of walk(SRC)) {
    const src = fs.readFileSync(file, 'utf8');
    const prefix = (src.match(/@Controller\(\s*['"`]([^'"`]*)/) || [])[1] ?? '';
    let pending = null;
    const lines = src.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const m = line.match(/@(Get|Post|Patch|Put|Delete)\(\s*['"`]?([^'"`)]*)/);
      if (m) {
        pending = { method: m[1].toUpperCase(), sub: m[2], perm: '', isPublic: false };
        continue;
      }
      if (!pending) continue;
      if (/@RequirePermission\(/.test(line))
        pending.perm = line.trim().replace(/@RequirePermission\(|\)$/g, '');
      if (/@Public\(/.test(line)) pending.isPublic = true;
      if (/^\s+(async\s+)?[a-zA-Z0-9_]+\s*\(/.test(line) && !/^\s+@/.test(line)) {
        const full = `/${prefix}/${pending.sub}`.replace(/\/+/g, '/').replace(/\/$/, '') || '/';
        // The signature runs until the line that opens the body.
        let sig = "";
        for (let j = i; j < Math.min(i + 25, lines.length); j++) {
          sig += lines[j];
          if (/\)\s*(:\s*[^{]+)?\{\s*$/.test(lines[j])) break;
        }
        routes.push({
          // A body typed as a class DTO is validated (unknown fields rejected)
          // before the handler runs.
          validatedBody: /@Body\(\s*\)\s*\w+\s*:\s*[A-Z]\w*Dto\b/.test(sig),
          hasBody: /@Body\(/.test(sig),
          params: (full.match(/:\w+/g) || []).length,
          method: pending.method,
          path: full,
          permission: pending.perm,
          isPublic: pending.isPublic,
          file: path.relative(path.resolve(SRC, '../..'), file),
        });
        pending = null;
      }
    }
  }
  return routes;
}
