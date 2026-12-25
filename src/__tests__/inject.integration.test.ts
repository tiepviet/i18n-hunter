import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { scanForHardcodedStrings } from '../scanner.js'
import { createFileTransformPlan } from '../transform.js'
import { createTempProject, type TempProject } from './helpers/temp-project.js'

let project: TempProject | undefined

beforeEach(() => {
  project = createTempProject()
})
afterEach(() => project?.cleanup())

async function plan(path: string, source: string) {
  project!.write(path, source)
  const report = await scanForHardcodedStrings({ scanPaths: ['src'] }, project!.root)
  return createFileTransformPlan(
    source,
    path,
    report.findings.filter((finding) => finding.filePath === path),
  )
}

describe('binding injection', () => {
  it('uses a non-conflicting alias when the script already binds t', async () => {
    const source = `<script setup>\nconst t = (key) => key\nconst title = 'Visible message'\n</script>`
    const result = await plan('src/App.vue', source)

    expect(result.content).toContain('const { t: i18nT } = useI18n()')
    expect(result.content).toContain("const title = i18nT('src.lbl.u_")
  })

  it('reuses an existing Vue useI18n binding', async () => {
    const source = `<template><button>Save</button></template>\n<script setup>\nimport { useI18n } from 'vue-i18n'\nconst { t } = useI18n()\ntoast.success(t('common.msg.saved'))\n</script>`
    const result = await plan('src/App.vue', source)

    expect(result.content.match(/from 'vue-i18n'/gu)).toHaveLength(1)
    expect(result.content.match(/useI18n\(\)/gu)).toHaveLength(1)
    expect(result.content).not.toContain('const { t: i18nT }')
  })

  it('calls an aliased i18n hook instead of the undefined canonical name', async () => {
    const source = `<template><button>Aliased Vue message</button></template>\n<script setup>\nimport { useI18n as useVueI18n } from 'vue-i18n'\nconst message = 'Saved from Vue'\n</script>`
    const result = await plan('src/Card.vue', source)
    expect(result.content).toContain('const { t } = useVueI18n()')
    expect(result.content).not.toContain('useI18n()')
  })

  it('injects into script setup blocks that use JSX syntax', async () => {
    const source = `<script setup lang="tsx">\nconst title = 'Hello world'\nconst icon = () => <i title="Kept title">Kept text {title}</i>\n</script>\n<template><icon /></template>`
    const result = await plan('src/Icon.vue', source)
    expect(result.content).toMatch(/const title = t\('[^']+'\)/u)
    expect(result.content).toContain('<i title="Kept title">Kept text {title}</i>')
  })

  it('marks Options API scripts as incomplete instead of guessing a hook location', async () => {
    const source = `<script>\nexport default { data() { return { title: 'Options message' } } }\n</script>`
    project!.write('src/App.vue', source)
    const report = await scanForHardcodedStrings({ scanPaths: ['src'] }, project!.root)

    expect(report.complete).toBe(false)
    expect(report.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'E_UNSUPPORTED_TRANSFORM' })]),
    )
    await expect(createFileTransformPlan(source, 'src/App.vue', report.findings)).rejects.toThrow(
      /component|unsupported/i,
    )
  })
})
