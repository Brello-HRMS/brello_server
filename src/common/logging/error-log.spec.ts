import { mkdtemp, readFile, readdir, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { writeErrorLog } from './error-log';

describe('writeErrorLog', () => {
  const env = process.env.LOG_DIR;
  afterEach(() => {
    process.env.LOG_DIR = env;
    jest.restoreAllMocks();
  });

  it('writes one JSON line to stdout and to the dated file, and prunes old files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'brello-log-'));
    await writeFile(join(dir, 'errors-2000-01-01.jsonl'), 'old\n');
    process.env.LOG_DIR = dir;
    const out = jest
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);

    writeErrorLog({ type: 'server_error', message: 'boom', status: 500 });
    await new Promise((r) => setTimeout(r, 100));

    const line = JSON.parse(String(out.mock.calls[0][0]));
    expect(line).toMatchObject({
      level: 'error',
      type: 'server_error',
      message: 'boom',
      status: 500,
    });
    const files = await readdir(dir);
    const today = `errors-${new Date().toISOString().slice(0, 10)}.jsonl`;
    expect(files).toEqual([today]);
    expect(await readFile(join(dir, today), 'utf8')).toContain('"boom"');
  });
});
