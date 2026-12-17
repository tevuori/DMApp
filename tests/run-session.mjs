import { mkdtemp, readdir, cp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const root = await mkdtemp(join(tmpdir(), 'dmapp-session-tests-'))
const tests = (await readdir(resolve('tests'))).filter(name => name.endsWith('.test.ts'))
const run = (command, args) => {
  const result = spawnSync(command, args, { stdio: 'inherit', cwd: process.cwd() })
  if (result.error) throw result.error
  if (result.status !== 0) process.exitCode = result.status ?? 1
  return result.status === 0
}
try {
  if (run(resolve('node_modules/.bin/tsc'), [...tests.map(name => `tests/${name}`), '--outDir', root, '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--target', 'ES2022', '--skipLibCheck', '--esModuleInterop'])) {
    await mkdir(join(root, 'node_modules'))
    await cp(resolve('tests/electron-mock'), join(root, 'node_modules/electron'), { recursive: true })
    await cp(resolve('tests/better-sqlite3-mock'), join(root, 'node_modules/better-sqlite3'), { recursive: true })
    run(process.execPath, ['--test', ...tests.map(name => join(root, 'tests', name.replace(/\.ts$/, '.js')))])
  }
} finally { await rm(root, { recursive: true, force: true }) }
