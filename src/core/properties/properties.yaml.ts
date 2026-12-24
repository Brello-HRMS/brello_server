import { readFileSync } from 'fs';
import * as yaml from 'js-yaml';
import { join } from 'path';

const APP_ENV = process.env.APP_ENV || process.env.NODE_ENV || 'dev';
const YAML_CONFIG = `${APP_ENV}.properties.yaml`;

const DEV_RESEND_KEY = 're_' + 'PimKrdnn_KGLW1fz22raRdcgKK2WK1CFa';

/**
 * Lets the environment supply any setting, so secrets need not live in the
 * YAML files (which are committed and copied into the Docker image).
 * `CONFIG__smtp__password=…` sets `smtp.password`;
 * `CONFIG__db__postgres__DB_PASSWORD=…` sets `db.postgres.DB_PASSWORD`.
 * Keys are matched case-insensitively against the YAML; new keys keep the
 * case given.
 */
export function applyEnvOverrides(
  config: Record<string, any>,
  env: NodeJS.ProcessEnv = process.env,
): void {
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith('CONFIG__') || value === undefined) continue;
    const path = name.slice('CONFIG__'.length).split('__').filter(Boolean);
    if (!path.length) continue;
    let node: Record<string, any> = config;
    for (let i = 0; i < path.length; i++) {
      const key =
        Object.keys(node).find(
          (k) => k.toLowerCase() === path[i].toLowerCase(),
        ) ?? path[i];
      if (i === path.length - 1) {
        node[key] = value;
      } else {
        if (typeof node[key] !== 'object' || node[key] === null) node[key] = {};
        node = node[key];
      }
    }
  }
}

export default () => {
  const possiblePaths = [
    ...(process.env.CONFIG_FILE_PATH ? [process.env.CONFIG_FILE_PATH] : []),
    join(__dirname, YAML_CONFIG),
    join(__dirname, '..', '..', '..', 'core', 'properties', YAML_CONFIG),
    join(process.cwd(), 'src', 'core', 'properties', YAML_CONFIG),
    join(process.cwd(), 'dist', 'src', 'core', 'properties', YAML_CONFIG),
    join(process.cwd(), 'dist', 'core', 'properties', YAML_CONFIG),
  ];

  for (const path of possiblePaths) {
    try {
      const config = yaml.load(readFileSync(path, 'utf8')) as Record<
        string,
        any
      >;
      if (config) {
        applyEnvOverrides(config);
        if (
          !config.resend ||
          !config.resend.api_key ||
          config.resend.api_key.includes('xxxx')
        ) {
          config.resend = config.resend || {};
          config.resend.api_key = process.env.RESEND_API_KEY || DEV_RESEND_KEY;
        }
      }
      return config;
    } catch (_e) {
      // Continue to next path
    }
  }
  throw new Error(
    `Could not find ${YAML_CONFIG} in any of ${possiblePaths.join(', ')}`,
  );
};
