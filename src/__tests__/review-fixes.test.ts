import { hostname } from 'node:os'
import { join } from 'node:path'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanTransactions } from '../applier.js'
import { runCli } from '../cli-runner.js'
import { isTechnicalValue } from '../i18n-taxonomy.js'
import { ensureStateRoot, resolveStatePaths, withStateLock } from '../transaction-store.js'
import { parseVueSource, extractTemplateStrings } from '../vue-parser.js'
import { createTempProject, type TempProject } from './helpers/temp-project.js'

let project: TempProject | undefined
afterEach(() => project?.cleanup())

function temp(): TempProject {
  project = createTempProject()
  return project
}

describe('review fixes: extraction boundaries', () => {
  it('never re-translates an existing Vue $t() interpolation', async () => {
    const source = `<template><div>{{ $t('Hello there') }}</div></template>`
    const result = await parseVueSource(source, 'Card.vue')
    expect(result.diagnostics.filter((item) => item.severity === 'error')).toHaveLength(0)
    expect(result.candidates).toHaveLength(0)

    const nested = await parseVueSource(
      `<template><div>{{ $t(ok ? 'Yes' : 'No') }}</div></template>`,
      'Card.vue',
    )
    expect(nested.candidates).toHaveLength(0)
  })

  it('never extracts technical values from attributes or text nodes', async () => {
    const vue = await parseVueSource(
      `<template><div><img alt="/assets/logo.png" /><span>https://example.com/docs</span><a title="mailto:hi@example.com">Read more</a></div></template>`,
      'Card.vue',
    )
    expect(vue.candidates.map((candidate) => candidate.value)).toEqual(['Read more'])
  })

  it('filters translation keys and file-like values', () => {
    expect(isTechnicalValue('settings.about.title')).toBe(true)
    expect(isTechnicalValue('Loading...')).toBe(false)
    expect(isTechnicalValue('logo.png')).toBe(true)
    expect(isTechnicalValue('/assets/logo.png')).toBe(true)
  })

  it('recognizes aliased translation-hook bindings', async () => {
    const result = await parseVueSource(
      `<script setup>
import { useI18n } from 'custom-i18n'
const { t: tr } = useI18n()
const label = tr('Hello there')
</script>`,
      'App.vue',
    )
    expect(result.candidates).toEqual([])
  })

  it('recognizes nested notification receivers and computed technical callees', async () => {
    const nested = await parseVueSource(
      `<script setup>
const text = foo.message.error('Saved')
const other = console['log']('Welcome back')
</script>`,
      'App.vue',
    )
    const saved = nested.candidates.find((candidate) => candidate.value === 'Saved')
    expect(saved?.isNotification).toBe(true)
    expect(saved?.notificationType).toBe('error')
    expect(nested.candidates.map((candidate) => candidate.value)).not.toContain('Welcome back')
  })

  it('surfaces parse errors from public Vue helpers instead of returning empty results', async () => {
    await expect(extractTemplateStrings('<div>{{', 1)).rejects.toMatchObject({
      code: 'E_PARSE_FAILED',
    })
  })

  it('reuses an existing aliased Vue hook instead of injecting a second one', async () => {
    const root = temp()
    root.write(
      'src/Card.vue',
      `<template><p>{{ message }}</p></template>
<script setup>
import { useI18n } from 'vue-i18n'
const { t: tr } = useI18n()
const message = 'Hello world'
</script>
`,
    )
    const stdout: string[] = []
    expect(
      await runCli(['scan', '--filename', 'report', '--format', 'json'], {
        cwd: () => root.root,
        stdout: (value) => stdout.push(value),
        stderr: () => undefined,
      }),
    ).toBe(0)
    expect(
      await runCli(
        ['apply', '--report', join(root.root, 'i18n-reports/report.json'), '--dry-run'],
        {
          cwd: () => root.root,
          stdout: (value) => stdout.push(value),
          stderr: () => undefined,
        },
      ),
    ).toBe(0)
    const diff = stdout.join('')
    expect(diff).toContain('tr(')
    expect(diff).not.toContain('const { t } = useI18n()')
  })
})

describe('review fixes: state robustness', () => {
  it('recovers a same-host lock whose PID is alive but whose timestamp is stale', async () => {
    const root = temp()
    const paths = resolveStatePaths(root.root, '.i18n-hunter')
    ensureStateRoot(paths, root.root)
    writeFileSync(
      paths.lock,
      `${JSON.stringify({
        pid: process.pid,
        token: 'old-token',
        startedAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
        hostname: hostname(),
      })}\n`,
      'utf8',
    )
    expect(withStateLock(paths, () => 42)).toBe(42)
  })

  it('reports stray transaction entries instead of wedging clean with ENOTEMPTY', async () => {
    const root = temp()
    const paths = resolveStatePaths(root.root, '.i18n-hunter')
    ensureStateRoot(paths, root.root)
    mkdirSync(join(paths.transactions, 'stray-entry'), { recursive: true })
    await expect(
      cleanTransactions({ basePath: root.root, stateDir: '.i18n-hunter' }),
    ).rejects.toThrow(/stray-entry/u)
  })
})

describe('review fixes: observability', () => {
  it('reports scan throughput and skipped files', async () => {
    const root = temp()
    root.write('src/App.vue', '<template><div>Hello</div></template>')
    const stdout: string[] = []
    const stderr: string[] = []
    expect(
      await runCli(['scan', '--filename', 'report', '--format', 'json'], {
        cwd: () => root.root,
        stdout: (value) => stdout.push(value),
        stderr: (value) => stderr.push(value),
      }),
    ).toBe(0)
    expect(stdout.join('')).toMatch(/Throughput: .* files\/s.*skipped 0 file\(s\)/u)
  })

  it('maps cooperative interruption to exit code 130', async () => {
    const root = temp()
    root.write('src/App.vue', '<template><div>Hello</div></template>')
    expect(
      await runCli(['scan', '--filename', 'report', '--format', 'json'], {
        cwd: () => root.root,
        stdout: () => undefined,
        stderr: () => undefined,
        interrupted: () => true,
      }),
    ).toBe(130)
  })

  it('rejects non-Markdown sync outputs and symlinked report directories', async () => {
    const root = temp()
    root.write('src/App.vue', '<template><div>Hello</div></template>')
    const stderr: string[] = []
    const io = {
      cwd: () => root.root,
      stdout: () => undefined,
      stderr: (value: string) => stderr.push(value),
    }
    expect(await runCli(['scan', '--filename', 'report', '--format', 'json'], io)).toBe(0)
    expect(
      await runCli(['sync', '--report', 'i18n-reports/report.json', '--output', 'out.txt'], io),
    ).toBe(1)
    expect(stderr.join('')).toContain('Sync output must be a .md path')

    root.mkdir('real-reports')
    symlinkSync(join(root.root, 'real-reports'), join(root.root, 'linked-reports'))
    stderr.length = 0
    expect(await runCli(['scan', '--output', 'linked-reports', '--format', 'json'], io)).toBe(1)
    expect(stderr.join('')).toContain('E_SYMLINK_REJECTED')
  })
})
