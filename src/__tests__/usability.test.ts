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

const mixedApp = `<template><main><h1>Welcome back</h1><button>Save changes</button></main></template>
`
const legacy = `<script>
export default { data() { return { title: 'Old panel title' } } }
</script>
`

describe('practical usability', () => {
  it('honours "skip": true on a finding', async () => {
    const root = temp()
    root.write('src/App.vue', mixedApp)
    const context = io(root)
    expect(await runCli(['scan', '--filename', 'report', '--format', 'json'], context.io)).toBe(0)
    const path = join(root.root, 'i18n-reports/report.json')
    const report = JSON.parse(readFileSync(path, 'utf8'))
    report.findings[1].skip = true
    writeFileSync(path, JSON.stringify(report))
    const dry = io(root)
    expect(await runCli(['apply', '--report', path, '--dry-run'], dry.io)).toBe(0)
    expect(dry.out()).toContain('Welcome back')
    expect(dry.out()).toMatch(/\+.*<button>Save changes<\/button>/u)
  })

  it('applies supported findings with --allow-partial and reports skipped files', async () => {
    const root = temp()
    root.write('src/App.vue', mixedApp)
    root.write('src/Legacy.vue', legacy)
    const scan = io(root)
    expect(await runCli(['scan', '--filename', 'report', '--format', 'json'], scan.io)).toBe(2)
    const path = join(root.root, 'i18n-reports/report.json')
    const strict = io(root)
    expect(await runCli(['apply', '--report', path, '--dry-run'], strict.io)).toBe(1)
    const partial = io(root)
    expect(
      await runCli(['apply', '--report', path, '--dry-run', '--allow-partial'], partial.io),
    ).toBe(0)
    expect(partial.out()).toContain('src/App.vue')
    expect(partial.out()).toContain('Skipped file(s): src/Legacy.vue')
  })

  it('review shows source values from a redacted report', async () => {
    const root = temp()
    root.write('src/App.vue', mixedApp)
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
    root.write('src/App.vue', mixedApp)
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
    root.write('i18n-hunter.config.json', JSON.stringify({ excludePatterns: ['**/Ignored.vue'] }))
    root.write('src/App.vue', mixedApp)
    root.write('src/Ignored.vue', '<template><b>Do not translate</b></template>')
    const context = io(root)
    expect(await runCli(['scan', '--filename', 'report', '--format', 'json'], context.io)).toBe(0)
    const reportPath = join(root.root, 'i18n-reports/report.json')
    expect(JSON.stringify(JSON.parse(readFileSync(reportPath, 'utf8')).findings)).not.toContain(
      'Do not translate',
    )

    const more = io(root)
    expect(
      await runCli(
        ['scan', '--filename', 'second', '--format', 'json', '--exclude', '**/App.vue'],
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
      JSON.stringify({ userAttributes: ['caption'], userVariables: ['tooltipLabel'] }),
    )
    root.write('src/App.vue', '<template><MyThing caption="Custom hint" /></template>')
    const context = io(root)
    expect(await runCli(['scan', '--filename', 'report', '--format', 'json'], context.io)).toBe(0)
    const findings = JSON.parse(
      readFileSync(join(root.root, 'i18n-reports/report.json'), 'utf8'),
    ).findings
    expect(
      findings.some((finding: { context: string }) => finding.context === 'attribute:caption'),
    ).toBe(true)
  })

  it('migrate applies supported findings and writes a catalog in one step', async () => {
    const root = temp()
    root.write('src/App.vue', mixedApp)
    root.write('src/Legacy.vue', legacy)
    const dry = io(root)
    expect(await runCli(['migrate', '--dry-run'], dry.io)).toBe(0)
    expect(dry.out()).toContain('Dry run')
    expect(existsSync(join(root.root, 'locales/en.json'))).toBe(false)

    const real = io(root)
    expect(await runCli(['migrate'], real.io)).toBe(0)
    expect(real.out()).toContain('Catalog:')
    expect(real.err()).toContain('E_UNSUPPORTED_TRANSFORM')
    expect(readFileSync(join(root.root, 'src/App.vue'), 'utf8')).toContain('t(')
    expect(readFileSync(join(root.root, 'src/Legacy.vue'), 'utf8')).toContain('Old panel title')
    expect(readFileSync(join(root.root, 'locales/en.json'), 'utf8')).not.toContain(
      'Old panel title',
    )
  })

  it('migrate writes readable keys and the source text, and keeps the report redacted', async () => {
    const root = temp()
    root.write(
      'src/App.vue',
      `<template><main><h1>Home page</h1><p>Two
      lines</p></main></template>
`,
    )
    const context = io(root)
    expect(await runCli(['migrate'], context.io)).toBe(0)
    expect(readFileSync(join(root.root, 'src/App.vue'), 'utf8')).toContain('.home_page')
    const catalog = readFileSync(join(root.root, 'locales/en.json'), 'utf8')
    expect(catalog).toContain('"Home page"')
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
    root.write('src/App.vue', mixedApp)
    root.write('locales/en.json', '{"src":{"btn":{"save_changes":"Save it"}}}')
    const context = io(root)
    expect(await runCli(['migrate'], context.io)).toBe(0)
    const { btn } = JSON.parse(readFileSync(join(root.root, 'locales/en.json'), 'utf8')).src
    expect(btn).toEqual({ save_changes: 'Save it', save_changes_2: 'Save changes' })
    expect(readFileSync(join(root.root, 'src/App.vue'), 'utf8')).toContain('src.btn.save_changes_2')
  })

  it('migrate honours readableKeys: false', async () => {
    const root = temp()
    root.write('src/App.vue', mixedApp)
    root.write('i18n-hunter.config.json', '{"readableKeys":false}')
    expect(await runCli(['migrate'], io(root).io)).toBe(0)
    expect(readFileSync(join(root.root, 'src/App.vue'), 'utf8')).toMatch(/\.u_[0-9a-f]{20}/u)
  })

  it.each([
    ['another library', { dependencies: { 'i18next-vue': '5.0.0' } }, true],
    ['vue-i18n', { dependencies: { 'vue-i18n': '11.0.0' } }, false],
    ['the Nuxt module', { devDependencies: { '@nuxtjs/i18n': '10.0.0' } }, false],
  ])('warns on migrate and apply unless the project uses vue-i18n: %s', async (_, pkg, warns) => {
    const root = temp()
    root.write('src/App.vue', mixedApp)
    root.write('package.json', JSON.stringify(pkg))
    const context = io(root)
    expect(await runCli(['migrate', '--dry-run'], context.io)).toBe(0)
    expect(context.err().includes('vue-i18n is not listed')).toBe(warns)
    const apply = io(root)
    const report = join(root.root, 'i18n-reports/migrate-report.json')
    expect(await runCli(['apply', '--report', report, '--dry-run'], apply.io)).toBe(0)
    expect(apply.err().includes('vue-i18n is not listed')).toBe(warns)
  })

  it('shows where migrate left text untouched', async () => {
    const root = temp()
    root.write('src/App.vue', mixedApp)
    root.write('src/Legacy.vue', legacy)
    const context = io(root)
    expect(await runCli(['migrate'], context.io)).toBe(0)
    expect(context.err()).toMatch(/E_\w+ src\/Legacy\.vue:\d+/u)
    expect(context.err()).not.toContain('vue-i18n is not listed')
  })
})
