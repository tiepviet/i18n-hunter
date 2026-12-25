import { afterEach, describe, expect, it } from 'vitest'
import { scanForHardcodedStrings } from '../scanner.js'
import { createTempProject, type TempProject } from './helpers/temp-project.js'

let project: TempProject | undefined

afterEach(() => project?.cleanup())

describe('scanner integration', () => {
  it('scans a Vue project with deterministic v2 findings', async () => {
    project = createTempProject()
    const app = project.write(
      'src/App.vue',
      `<template><main><h1>Welcome home</h1><p>{{ $t('common.msg.existing') }}</p></main></template>`,
    )
    const card = project.write(
      'src/components/Card.vue',
      `<template><button aria-label="Close dialog">Close</button></template><script setup>toast.success('Saved')</script>`,
    )

    const report = await scanForHardcodedStrings({ includeValues: true }, project.root)

    expect(report.schemaVersion).toBe(2)
    expect(report.complete).toBe(true)
    expect(report.summary.filesDiscovered).toBe(2)
    expect(report.summary.filesScanned).toBe(2)
    expect(report.findings.map((item) => item.hardcodedString)).toEqual([
      'Welcome home',
      'Close dialog',
      'Close',
      'Saved',
    ])
    for (const finding of report.findings) {
      const content = project.read(finding.filePath)
      expect(finding.fileSha256).toMatch(/^[a-f0-9]{64}$/)
      expect(finding.range.end).toBeGreaterThan(finding.range.start)
      expect(content.slice(finding.range.start, finding.range.end)).toBeTruthy()
    }
    expect(app.replace(/\\/gu, '/')).toMatch(/src\/App\.vue$/u)
    expect(card.replace(/\\/gu, '/')).toMatch(/src\/components\/Card\.vue$/u)
  })

  it('includes source values only when explicitly requested', async () => {
    project = createTempProject()
    project.write('src/App.vue', '<template><div>Private preview</div></template>')

    const report = await scanForHardcodedStrings({ includeValues: true }, project.root)

    expect(report.findings[0]?.hardcodedString).toBe('Private preview')
  })

  it('does not serialize absolute filesystem paths in diagnostics', async () => {
    project = createTempProject()
    project.write('src/Big.vue', `<template><div>${'x'.repeat(2_100_000)}</div></template>`)

    const report = await scanForHardcodedStrings(
      { scanPaths: ['src'], limits: { maxFileBytes: 1_000_000 } },
      project.root,
    )

    expect(report.diagnostics[0]?.message).not.toContain(project.root)
    expect(report.complete).toBe(false)
  })

  it('marks the scan incomplete when a source file cannot be parsed', async () => {
    project = createTempProject()
    project.write('src/Broken.vue', '<template><div>Broken')

    const report = await scanForHardcodedStrings({}, project.root)

    expect(report.complete).toBe(false)
    expect(report.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'E_PARSE_FAILED' })]),
    )
  })
})
