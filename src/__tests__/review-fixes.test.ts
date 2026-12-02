import { hostname } from 'node:os'
import { join } from 'node:path'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanTransactions } from '../applier.js'
import { runCli } from '../cli-runner.js'
import { isTechnicalValue } from '../i18n-taxonomy.js'
import { parseReactSource } from '../react-parser.js'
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

  it('never extracts technical values from JSX attributes, JSX text, or Vue text nodes', async () => {
    const react = parseReactSource(
      `export const App = () => <div><img alt="/assets/logo.png" /><span>https://example.com/docs</span><a title="mailto:hi@example.com">Read more</a></div>`,
      'App.tsx',
    )
    const values = react.candidates.map((candidate) => candidate.value)
    expect(values).toContain('Read more')
    expect(values).not.toContain('/assets/logo.png')
    expect(values).not.toContain('https://example.com/docs')
    expect(values).not.toContain('mailto:hi@example.com')

    const vue = await parseVueSource(
      `<template><p>https://example.com/docs</p></template>`,
      'Card.vue',
    )
    expect(vue.candidates).toHaveLength(0)
  })

  it('keeps dotted translation keys visible but still filters file-like values', () => {
    expect(isTechnicalValue('already.translated')).toBe(false)
    expect(isTechnicalValue('logo.png')).toBe(true)
    expect(isTechnicalValue('/assets/logo.png')).toBe(true)
  })

  it('recognizes aliased translation-hook bindings', () => {
    const result = parseReactSource(
      `import { useI18n } from 'custom-i18n'
export const App = () => {
  const { t: tr } = useI18n()
  const label = tr('Hello there')
  return <div>{label}</div>
}`,
      'App.tsx',
    )
    expect(result.candidates.map((candidate) => candidate.value)).not.toContain('Hello there')
  })

  it('recognizes nested notification receivers and computed technical callees', () => {
    const nested = parseReactSource(
      `export const App = () => {
  const text = foo.message.error('Saved')
  const other = console['log']('Welcome back')
  return <div>{text}{other}</div>
}`,
      'App.tsx',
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
    root.write('src/App.tsx', 'export const App = () => <div>Hello</div>')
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
    root.write('src/App.tsx', 'export const App = () => <div>Hello</div>')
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
    root.write('src/App.tsx', 'export const App = () => <div>Hello</div>')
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
