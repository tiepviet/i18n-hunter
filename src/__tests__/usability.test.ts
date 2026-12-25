import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runCli } from '../cli-runner.js'
import { createTempProject, type TempProject } from './helpers/temp-project.js'

let project: TempProject | undefined
afterEach(() => project?.cleanup())

function temp(): TempProject {
  project = createTempProject()
  return project
}

function io(root: TempProject) {
  const stdout: string[] = []
  const stderr: string[] = []
  return {
    io: {
      cwd: () => root.root,
      stdout: (value: string) => stdout.push(value),
      stderr: (value: string) => stderr.push(value),
    },
    out: () => stdout.join(''),
    err: () => stderr.join(''),
  }
}

const mixedApp = `import { useTranslation } from 'react-i18next'
export const App = () => {
  const { t } = useTranslation()
  return <main><h1>Welcome back</h1><button>Save changes</button></main>
}
`
const legacy = `import { Component } from 'react'
export class Legacy extends Component {
  render() { return <div>Old panel title</div> }
}
`

describe('practical usability', () => {
  it('honours "skip": true on a finding', async () => {
    const root = temp()
    root.write('src/App.tsx', mixedApp)
    const context = io(root)
    expect(await runCli(['scan', '--filename', 'report', '--format', 'json'], context.io)).toBe(0)
    const path = join(root.root, 'i18n-reports/report.json')
    const report = JSON.parse(readFileSync(path, 'utf8'))
    report.findings[1].skip = true
    writeFileSync(path, JSON.stringify(report))
    const dry = io(root)
    expect(
      await runCli(['apply', '--experimental-react', '--report', path, '--dry-run'], dry.io),
    ).toBe(0)
    expect(dry.out()).toContain('Welcome back')
    expect(dry.out()).toMatch(/\+.*<button>Save changes<\/button>/u)
  })

  it('applies supported findings with --allow-partial and reports skipped files', async () => {
    const root = temp()
    root.write('src/App.tsx', mixedApp)
    root.write('src/Legacy.tsx', legacy)
    const scan = io(root)
    expect(await runCli(['scan', '--filename', 'report', '--format', 'json'], scan.io)).toBe(2)
    const path = join(root.root, 'i18n-reports/report.json')
    const strict = io(root)
    expect(
      await runCli(['apply', '--experimental-react', '--report', path, '--dry-run'], strict.io),
    ).toBe(1)
    const partial = io(root)
    expect(
      await runCli(
        ['apply', '--experimental-react', '--report', path, '--dry-run', '--allow-partial'],
        partial.io,
      ),
    ).toBe(0)
    expect(partial.out()).toContain('src/App.tsx')
    expect(partial.out()).toContain('Skipped file(s): src/Legacy.tsx')
  })

  it('review shows source values from a redacted report', async () => {
    const root = temp()
    root.write('src/App.tsx', mixedApp)
    const scan = io(root)
    expect(await runCli(['scan', '--filename', 'report', '--format', 'json'], scan.io)).toBe(0)
    const review = io(root)
    expect(await runCli(['review', '--report', 'i18n-reports/report.json'], review.io)).toBe(0)
    expect(review.out()).toContain('Welcome back')
    expect(review.out()).toContain('->')
    expect(readFileSync(join(root.root, 'i18n-reports/report.json'), 'utf8')).not.toContain(
      'Welcome back',
    )
  })

  it('catalog creates keys with empty values and preserves existing translations', async () => {
    const root = temp()
    root.write('src/App.tsx', mixedApp)
    const scan = io(root)
    expect(await runCli(['scan', '--filename', 'report', '--format', 'json'], scan.io)).toBe(0)
    const reportPath = 'i18n-reports/report.json'
    const first = io(root)
    expect(await runCli(['catalog', '--report', reportPath], first.io)).toBe(0)
    const catalogPath = join(root.root, 'locales/en.json')
    let catalog = JSON.parse(readFileSync(catalogPath, 'utf8'))
    expect(JSON.stringify(catalog)).toContain('""')
    catalog = JSON.parse(JSON.stringify(catalog).replace('""', '"Translated"'))
    writeFileSync(catalogPath, JSON.stringify(catalog))

    const second = io(root)
    expect(await runCli(['catalog', '--report', reportPath], second.io)).toBe(0)
    expect(JSON.stringify(JSON.parse(readFileSync(catalogPath, 'utf8')))).toContain('Translated')
  })

  it('reads scan config from i18n-hunter.config.json and extends it with --exclude', async () => {
    const root = temp()
    root.write('config.json.tmp', '{}')
    root.write('i18n-hunter.config.json', JSON.stringify({ excludePatterns: ['**/Ignored.tsx'] }))
    root.write('src/App.tsx', mixedApp)
    root.write('src/Ignored.tsx', 'export const Ignored = () => <b>Do not translate</b>')
    const context = io(root)
    expect(await runCli(['scan', '--filename', 'report', '--format', 'json'], context.io)).toBe(0)
    const reportPath = join(root.root, 'i18n-reports/report.json')
    expect(JSON.stringify(JSON.parse(readFileSync(reportPath, 'utf8')).findings)).not.toContain(
      'Do not translate',
    )

    const more = io(root)
    expect(
      await runCli(
        ['scan', '--filename', 'second', '--format', 'json', '--exclude', '**/App.tsx'],
        more.io,
      ),
    ).toBe(0)
    expect(
      JSON.stringify(
        JSON.parse(readFileSync(join(root.root, 'i18n-reports/second.json'), 'utf8')).findings,
      ),
    ).toBe('[]')
  })

  it('extends the attribute whitelist through the config file', async () => {
    const root = temp()
    root.write(
      'i18n-hunter.config.json',
      JSON.stringify({ userAttributes: ['hintText'], userVariables: ['tooltipLabel'] }),
    )
    root.write(
      'src/App.tsx',
      'export const App = () => <div><MyThing hintText="Custom hint" /></div>',
    )
    const context = io(root)
    expect(await runCli(['scan', '--filename', 'report', '--format', 'json'], context.io)).toBe(0)
    const findings = JSON.parse(
      readFileSync(join(root.root, 'i18n-reports/report.json'), 'utf8'),
    ).findings
    expect(
      findings.some((finding: { context: string }) => finding.context === 'attribute:hint-text'),
    ).toBe(true)
  })

  it('migrate applies supported findings and writes a catalog in one step', async () => {
    const root = temp()
    root.write('src/App.tsx', mixedApp)
    root.write('src/Legacy.tsx', legacy)
    const dry = io(root)
    expect(await runCli(['migrate', '--experimental-react', '--dry-run'], dry.io)).toBe(0)
    expect(dry.out()).toContain('Dry run')
    expect(existsSync(join(root.root, 'locales/en.json'))).toBe(false)

    const real = io(root)
    expect(await runCli(['migrate', '--experimental-react'], real.io)).toBe(0)
    expect(real.out()).toContain('Catalog:')
    expect(real.err()).toContain('E_UNSUPPORTED_TRANSFORM')
    expect(readFileSync(join(root.root, 'src/App.tsx'), 'utf8')).toContain('t(')
    expect(readFileSync(join(root.root, 'src/Legacy.tsx'), 'utf8')).toContain('Old panel title')
    expect(readFileSync(join(root.root, 'locales/en.json'), 'utf8')).not.toContain(
      'Old panel title',
    )
  })

  it('migrate writes readable keys and the source text, and keeps the report redacted', async () => {
    const root = temp()
    root.write(
      'src/App.tsx',
      `import { useTranslation } from 'react-i18next'
export const App = ({ name }: { name: string }) => {
  const { t } = useTranslation()
  const title = \`Hello \${name}!\`
  return <main title={title}><h1>Home | me@x.com</h1><p>Two
      lines</p></main>
}
`,
    )
    const context = io(root)
    expect(await runCli(['migrate', '--experimental-react'], context.io)).toBe(0)
    expect(readFileSync(join(root.root, 'src/App.tsx'), 'utf8')).toContain('.home_me_x_com')
    const catalog = readFileSync(join(root.root, 'locales/en.json'), 'utf8')
    expect(catalog).toContain('"Hello {{0}}!"')
    expect(catalog).toContain('"Home | me@x.com"')
    expect(catalog).toContain('"Two lines"')
    const report = readFileSync(join(root.root, 'i18n-reports/migrate-report.json'), 'utf8')
    expect(report).not.toContain('hardcodedString')
    expect(report).not.toContain('valueSha256')
  })

  it('migrate writes vue-i18n message syntax with list interpolation', async () => {
    const root = temp()
    root.write(
      'src/App.vue',
      `<script setup lang="ts">
const name = 'x'
const title = \`Hello \${name} {ok}\`
</script>
<template><h1 :title="title">Home | me@x.com</h1></template>
`,
    )
    const context = io(root)
    expect(await runCli(['migrate'], context.io)).toBe(0)
    expect(readFileSync(join(root.root, 'src/App.vue'), 'utf8')).toMatch(/t\('[^']+', \[name\]\)/u)
    const messages = readFileSync(join(root.root, 'locales/en.json'), 'utf8')
    expect(messages).toContain(`"Hello {0} {'{'}ok{'}'}"`)
    expect(messages).toContain(`"Home {'|'} me{'@'}x.com"`)
  })

  it('migrate picks a new key when the catalog holds different text under it', async () => {
    const root = temp()
    root.write('src/App.tsx', mixedApp)
    root.write('locales/en.json', '{"src":{"btn":{"save_changes":"Save it"}}}')
    const context = io(root)
    expect(await runCli(['migrate', '--experimental-react'], context.io)).toBe(0)
    const { btn } = JSON.parse(readFileSync(join(root.root, 'locales/en.json'), 'utf8')).src
    expect(btn).toEqual({ save_changes: 'Save it', save_changes_2: 'Save changes' })
    expect(readFileSync(join(root.root, 'src/App.tsx'), 'utf8')).toContain('src.btn.save_changes_2')
  })

  it('migrate honours readableKeys: false', async () => {
    const root = temp()
    root.write('src/App.tsx', mixedApp)
    root.write('i18n-hunter.config.json', '{"readableKeys":false}')
    expect(await runCli(['migrate', '--experimental-react'], io(root).io)).toBe(0)
    expect(readFileSync(join(root.root, 'src/App.tsx'), 'utf8')).toMatch(/\.u_[0-9a-f]{20}/u)
  })
})
