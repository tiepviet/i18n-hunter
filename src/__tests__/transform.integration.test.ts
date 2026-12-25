import { parse as parseSfc, compileScript, compileTemplate } from '@vue/compiler-sfc'
import { afterEach, describe, expect, it } from 'vitest'
import { stableFindingId } from '../report-verification.js'
import { scanForHardcodedStrings } from '../scanner.js'
import { hashText } from '../source-range.js'
import { createFileTransformPlan } from '../transform.js'
import type { ScanResult } from '../types.js'
import { parseVueSource } from '../vue-parser.js'
import { createTempProject, type TempProject } from './helpers/temp-project.js'

let project: TempProject | undefined

afterEach(() => project?.cleanup())

async function findingsFor(path: string, content: string) {
  project?.write(path, content)
  const report = await scanForHardcodedStrings({ scanPaths: ['src'] }, project!.root)
  return report.findings.filter((finding) => finding.filePath === path)
}

describe('source transforms', () => {
  it('rejects stale reports before producing content', async () => {
    project = createTempProject()
    const source = '<template><div>Hello</div></template>'
    const findings = await findingsFor('src/App.vue', source)
    const stale = structuredClone(findings)
    stale[0]!.fileSha256 = 'f'.repeat(64)

    await expect(createFileTransformPlan(`${source}\n`, 'src/App.vue', stale)).rejects.toThrow(
      /stale|source/i,
    )
  })

  it('transforms duplicate same-line occurrences independently', async () => {
    project = createTempProject()
    const source = `<template><button title="Save">Save</button></template>`
    const findings = await findingsFor('src/Card.vue', source)
    const plan = await createFileTransformPlan(source, 'src/Card.vue', findings)

    expect(plan.content).toMatch(
      /^<template><button :title="\$t\('[^']+'\)">\{\{ \$t\('[^']+'\) \}\}<\/button><\/template>$/u,
    )
  })

  it('replaces bound string literals with real expressions', async () => {
    project = createTempProject()
    const source = `<template><input :placeholder="'Search now'" /></template>`
    const findings = await findingsFor('src/App.vue', source)
    const plan = await createFileTransformPlan(source, 'src/App.vue', findings)

    expect(plan.content).toMatch(/:placeholder="\$t\('[^']+'\)"/u)
  })

  it('preserves CRLF line endings in injected code', async () => {
    project = createTempProject()
    const source = "<script setup>\r\nconst title = 'CRLF message'\r\n</script>\r\n"
    const findings = await findingsFor('src/App.vue', source)
    const plan = await createFileTransformPlan(source, 'src/App.vue', findings)

    expect(plan.content).toContain('useI18n()\r\n')
    expect(plan.content).not.toMatch(/(?<!\r)\n/u)
  })

  it('produces compilable Vue template and script-setup output', async () => {
    project = createTempProject()
    const source = `<template><button aria-label="Close dialog">Close</button></template>\n<script setup>toast.success('Saved')</script>`
    const findings = await findingsFor('src/Card.vue', source)
    const plan = await createFileTransformPlan(source, 'src/Card.vue', findings)
    const descriptor = parseSfc(plan.content, { filename: 'src/Card.vue' }).descriptor

    expect(plan.content).toContain(':aria-label="$t(')
    expect(plan.content).toContain('const { t } = useI18n()')
    expect(() => compileScript(descriptor, { id: 'test' })).not.toThrow()
    expect(
      compileTemplate({
        source: descriptor.template!.content,
        id: 'test',
        filename: 'src/Card.vue',
      }).errors,
    ).toEqual([])
  })

  it('converts interpolated template literals using i18n interpolation values', async () => {
    project = createTempProject()
    const source = `<script setup>\nconst title = \`Welcome \${name}!\`\n</script>`
    const findings = await findingsFor('src/App.vue', source)
    const plan = await createFileTransformPlan(source, 'src/App.vue', findings)

    expect(plan.content).toMatch(/t\('[^']+', \[name\]\)/u)
  })

  it('preserves Vue prop case (:myProp pattern)', async () => {
    // `myProp` stands for any case-sensitive component prop; `Title` is a
    // user-facing attribute with mixed case that exercises the same path.
    // Built via parseVueSource (not scanner) because the report schema
    // currently requires lowercase contexts.
    const source = `<template><MyComp Title="Hello World" /></template>`
    const filePath = 'src/Card.vue'
    const parsed = await parseVueSource(source, filePath)
    expect(parsed.candidates.length).toBeGreaterThan(0)
    const fileHash = hashText(source)
    const findings: ScanResult[] = parsed.candidates.map((candidate, index) => {
      const raw = source.slice(candidate.range.start, candidate.range.end)
      return {
        id: stableFindingId(filePath, candidate.range, raw),
        filePath,
        fileSha256: fileHash,
        sliceSha256: hashText(raw),
        lineNumber: candidate.lineNumber,
        columnNumber: candidate.columnNumber,
        endLineNumber: candidate.endLineNumber,
        endColumnNumber: candidate.endColumnNumber,
        suggestedKey: `test.lbl.case${index}`,
        context: candidate.context,
        category: candidate.category,
        transform: candidate.transform,
        range: candidate.range,
        component: candidate.component,
        isNotification: candidate.isNotification,
        notificationType: candidate.notificationType,
      }
    })

    const plan = await createFileTransformPlan(source, filePath, findings)

    expect(plan.content).toContain(':Title="$t(')
    expect(plan.content).not.toContain(':title="$t(')
  })

  it('rejects script transforms without a component scope', async () => {
    project = createTempProject()
    const source = `export function notify() { toast.success('Saved') }`
    const findings = await findingsFor('src/notify.ts', source)

    await expect(createFileTransformPlan(source, 'src/notify.ts', findings)).rejects.toThrow(
      /component|unsupported/i,
    )
  })
})
