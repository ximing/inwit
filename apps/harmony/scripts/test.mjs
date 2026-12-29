import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
function check(executable, args) {
  const result = spawnSync(executable, args, { stdio: 'inherit', cwd: root });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
check(process.execPath, ['scripts/prepare.mjs']);
check(resolve(root, 'node_modules/.bin/tsc'), ['-p', 'tests/tsconfig.json']);
const tests = readdirSync(resolve(root, 'tests')).filter(name => name.endsWith('.test.mjs')).sort();
if (!tests.length) throw new Error('No tests found');
check(process.execPath, ['--test', ...tests.map(name => 'tests/' + name)]);
