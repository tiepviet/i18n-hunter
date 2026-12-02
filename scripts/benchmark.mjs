import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cli = join(root, 'dist/cli.js')
const sizes = (process.env.BENCH_SIZES ?? '1000,10000,100000').split(',').map(Number)

if (!existsSync(cli)) {
  const build = spawnSync('npm', ['run', 'build'], {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
  if (build.status !== 0) process.exit(build.status ?? 1)
}

const project = mkdtempSync(join(tmpdir(), 'i18n-hunter-benchmark-'))
const source = 'export const App = () => <button>Save changes</button>\n'

try {
  for (const count of sizes) {
    const dir = join(project, `fixture-${count}`, 'src')
    mkdirSync(dir, { recursive: true })
    for (let index = 0; index < count; index += 1) {
      writeFileSync(join(dir, `Component${index}.tsx`), source, 'utf8')
    }
    const start = performance.now()
    const result = spawnSync(
      process.execPath,
      [cli, 'scan', '--format', 'json', '--filename', 'report', '--max-files', '50000'],
      { cwd: join(project, `fixture-${count}`), encoding: 'utf8', timeout: 600_000 },
    )
    const elapsedMs = Math.round(performance.now() - start)
    if (result.status !== 0 && result.status !== 2) {
      throw new Error(`Benchmark ${count} failed: ${result.stderr}`)
    }
    const report = JSON.parse(
      readFileSync(join(project, `fixture-${count}`, 'i18n-reports/report.json'), 'utf8'),
    )
    const { filesDiscovered, filesScanned } = report.summary
    const throughput = ((filesScanned * 1000) / Math.max(1, elapsedMs)).toFixed(1)
    process.stdout.write(
      `${count} files: ${elapsedMs} ms, ${throughput} files/s, discovered=${filesDiscovered}, scanned=${filesScanned}, skipped=${filesDiscovered - filesScanned}\n`,
    )
  }
} finally {
  rmSync(project, { recursive: true, force: true })
}
