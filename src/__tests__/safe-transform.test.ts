import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { generateCatalog } from '../catalog.js'
import { runCli } from '../cli-runner.js'
import { scanForHardcodedStrings } from '../scanner.js'
import { parseVueSource } from '../vue-parser.js'
import { createReport } from './helpers/report-fixtures.js'
import { createTempProject, type TempProject } from './helpers/temp-project.js'

let project: TempProject | undefined
afterEach(() => project?.cleanup())

async function run(argv: string[], root: string) {
  let out = ''
  let err = ''
  const code = await runCli(argv, {
    cwd: () => root,
    stdout: (value) => (out += value),
    stderr: (value) => (err += value),
  })
  return { code, out, err }
}

/** Migrate one source file and return it with every generated key replaced by KEY. */
async function migrate(file: string, content: string): Promise<string> {
  project = createTempProject()
  project.write(file, content)
  const result = await run(['migrate'], project.root)
  expect(result.err).not.toContain('[i18n-hunter]')
  expect(result.code).toBe(0)
  return project.read(file).replace(/src[_.]\w+(?:\.\w+)+/gu, 'KEY')
}

const vueValues = async (source: string): Promise<string[]> =>
  (await parseVueSource(source, 'src/A.vue')).candidates.map((candidate) => candidate.value)

describe('logic strings are never translated', () => {
  it('keeps Vue template comparisons, member keys and call arguments', async () => {
    const values = await vueValues(`<template>
      <h2>{{ mode === 'login' ? 'Welcome back' : 'Create account' }}</h2>
      <p :title="row['name'] || 'No name'">{{ row['email'] || 'No email' }}</p>
      <i>{{ formatDate(date, 'YYYY MM') }}</i>
      <b>{{ ('Page ' + page) as string }}</b>
    </template>`)
    expect(values).toEqual(['Welcome back', 'Create account', 'No name', 'No email', 'Page '])
  })

  it('keeps class templates and conditions around rendered strings', async () => {
    const values = await vueValues(`<template>
      <div :class="\`btn \${x}\`" :title="s === 'active' ? 'Is active' : 'Is off'">
        {{ s === 'idle' && 'Waiting for you' }}
        <b v-if="s === 'idle'">Ready</b>
      </div>
    </template>`)
    expect(values).toEqual(['Is active', 'Is off', 'Waiting for you', 'Ready'])
  })

  it('reports ambiguous script strings instead of translating them', async () => {
    const result = await parseVueSource(
      `<script setup>
        const tab = ref('All')
        const order = () => { return 'asc' }
        const css = () => { return 'flex items-center' }
        const label = () => { return 'Ascending' }
        const vi = () => { return 'đang tải' }
      </script>`,
      'src/A.vue',
    )
    expect(result.candidates.map((candidate) => candidate.value)).toEqual(['Ascending', 'đang tải'])
    expect(result.diagnostics.map(({ severity, lineNumber }) => [severity, lineNumber])).toEqual([
      ['info', 2],
      ['info', 3],
      ['info', 4],
    ])
  })

  it('translates notification text but not notification options', async () => {
    const values = await vueValues(`<script setup>
      toast.error('Could not save', { position: 'top-right', description: 'Try again' })
      ElMessage({ type: 'success', message: 'Saved' })
      message.open({ type: 'error', content: 'Upload failed' })
      toast.info(kind === 'draft' ? 'Draft saved' : 'Published')
    </script>`)
    expect(values).toEqual([
      'Could not save',
      'Try again',
      'Saved',
      'Upload failed',
      'Draft saved',
      'Published',
    ])
  })
})

describe('existing translations are preserved', () => {
  it('leaves translated attributes alone', async () => {
    expect(
      await vueValues(`<script setup>
      const { t } = useI18n()
      </script>
      <template><input :placeholder="t('search_placeholder')" :title="t('x', 'Fallback text')" /></template>`),
    ).toEqual([])
  })

  it('leaves v-pre subtrees alone', async () => {
    expect(
      await vueValues(
        '<template><div><p v-pre title="Raw title">Raw <b>text</b></p><p title="v-pre >">Hello</p></div></template>',
      ),
    ).toEqual(['v-pre >', 'Hello'])
  })
})

describe('generated bindings are in scope', () => {
  it('does not reuse a Vue binding declared after the string', async () => {
    const output = await migrate(
      'src/A.vue',
      `<script setup>
import { useI18n } from 'vue-i18n'
const title = 'Hello world'
const { t } = useI18n()
</script>
<template><p>{{ title }}</p></template>`,
    )
    expect(output).toContain("import { useI18n } from 'vue-i18n'\nconst { t: i18nT } = useI18n()")
    expect(output).toContain("const title = i18nT('KEY')")
  })

  it('does not reuse a Vue binding that is shadowed or function-local', async () => {
    const shadowed = await migrate(
      'src/A.vue',
      `<script setup>
import { useI18n } from 'vue-i18n'
const { t } = useI18n()
const save = (t) => { toast.success('Saved it') }
</script>`,
    )
    expect(shadowed).toContain("toast.success(i18nT('KEY'))")
    project?.cleanup()
    const nested = await migrate(
      'src/A.vue',
      `<script setup>
import { useI18n } from 'vue-i18n'
function other() { const { t } = useI18n(); return t }
const save = () => { toast.success('Saved it') }
</script>`,
    )
    expect(nested).toContain("toast.success(i18nT('KEY'))")
  })

  it('still reuses a valid Vue binding', async () => {
    const output = await migrate(
      'src/A.vue',
      `<script setup>
import { useI18n } from 'vue-i18n'
const { t: tr } = useI18n()
const save = () => { toast.success('Saved it') }
</script>`,
    )
    expect(output).toContain("toast.success(tr('KEY'))")
    expect(output.match(/useI18n\(\)/gu)).toHaveLength(1)
  })

  it('leaves Vue compiler macro defaults for manual work', async () => {
    const source = `<script setup lang="ts">
const { label = 'Submit form' } = defineProps<{ label?: string }>()
const save = () => { toast.success('Saved it') }
</script>
<template><button>Send now</button></template>`
    const output = await migrate('src/A.vue', source)
    expect(output).toContain("{ label = 'Submit form' }")
    expect(output).toContain("toast.success(t('KEY'))")
    expect(output).toContain("{{ $t('KEY') }}")
  })
})

describe('Vue attribute rewriting keeps valid quoting', () => {
  it('reuses the quote style of the replaced literal', async () => {
    const output = await migrate(
      'src/A.vue',
      `<template><p :title='ok ? "Yes sir" : "No sir"' :alt="'a = b'" label="c = d">x</p></template>`,
    )
    expect(output).toContain(`:title='ok ? $t("KEY") : $t("KEY")'`)
    expect(output).toContain(`:alt="$t('KEY')"`)
    expect(output).toContain(`:label="$t('KEY')"`)
  })
})

describe('catalog merge never loses translations', () => {
  function merge(existing: string, keys: string[]) {
    project = createTempProject()
    project.write('locales/en.json', existing)
    const report = createReport()
    const [finding] = report.findings
    report.findings = keys.map((suggestedKey, index) => ({
      ...finding!,
      id: `finding-${index}`,
      suggestedKey,
      range: { start: 40 + index * 20, end: 51 + index * 20 },
    }))
    report.summary.findings = keys.length
    report.summary.categories.label = keys.length
    const result = generateCatalog(report, { basePath: project.root })
    return { result, catalog: JSON.parse(project.read('locales/en.json')) }
  }

  it('reports a key that names an existing group', () => {
    const existing = { common: { buttons: { save: 'Lưu', cancel: 'Hủy' } } }
    const { result, catalog } = merge(JSON.stringify(existing), ['common.buttons', 'common.new'])
    expect(result.collisions).toEqual(['common.buttons'])
    expect(catalog).toEqual({ common: { ...existing.common, new: '' } })
  })

  it('keeps dotted keys, empty groups and order untouched', () => {
    const existing = { 'home.title': 'Tiêu đề', home: 'Trang chủ', empty: {}, list: ['a'] }
    const { result, catalog } = merge(JSON.stringify(existing), ['home.title', 'home.other', 'x.y'])
    expect(result.collisions).toEqual(['home.other'])
    expect(result.preserved).toBe(1)
    expect(catalog).toEqual({ ...existing, x: { y: '' } })
  })

  it('extends a flat catalog with flat keys', () => {
    const { catalog } = merge('{"home.title":"Tiêu đề"}', ['x.y'])
    expect(catalog).toEqual({ 'home.title': 'Tiêu đề', 'x.y': '' })
  })

  it('does not pollute Object.prototype', () => {
    merge('{}', ['__proto__.polluted', 'constructor.prototype.polluted'])
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })
})

describe('source files are never corrupted', () => {
  it('refuses files that are not valid UTF-8 and leaves the bytes alone', async () => {
    project = createTempProject()
    const bytes = Buffer.concat([
      Buffer.from('<template><p>Caf'),
      Buffer.from([0xe9]),
      Buffer.from('</p></template>'),
    ])
    const path = join(project.root, 'src/A.vue')
    project.write('src/A.vue', '')
    writeFileSync(path, bytes)
    const result = await run(['migrate'], project.root)
    expect(result.code).toBe(1)
    expect(result.err).toContain('src/A.vue')
    expect(result.err).toContain('UTF-8')
    expect(readFileSync(path).equals(bytes)).toBe(true)
  })

  it('keeps a UTF-8 byte order mark', async () => {
    const output = await migrate('src/A.vue', '\uFEFF<template><p>Hello there</p></template>')
    expect(output).toBe("\uFEFF<template><p>{{ $t('KEY') }}</p></template>")
  })
})

describe('large Vue projects', () => {
  it('does not turn informational notes into a blocking error', async () => {
    project = createTempProject()
    const buttons = '<button @click="go">x</button>'.repeat(1100)
    project.write('src/A.vue', `<template><div>${buttons}</div></template>`)
    const report = await scanForHardcodedStrings({}, project.root)
    expect(report.complete).toBe(true)
    expect(report.diagnostics).toHaveLength(1000)
    expect(report.diagnostics.at(-1)?.message).toContain('omitted')
  })
})

describe('only Vue files are rewritten', () => {
  const vue = '<template><p>Vue text</p></template>'
  const script = "export const save = () => toast.success('Script text')\n"

  it('migrates Vue files and ignores scripts, even broken ones', async () => {
    project = createTempProject()
    project.write('src/A.vue', vue)
    project.write('src/b.ts', script)
    project.write('src/broken.ts', 'export const = <')
    const result = await run(['migrate'], project.root)
    expect(result.code).toBe(0)
    expect(result.err).toContain('Only .vue files are migrated')
    expect(project.read('src/A.vue')).toContain('$t(')
    expect(project.read('src/b.ts')).toBe(script)
    expect(project.read('locales/en.json')).not.toContain('Script text')
  })

  it('refuses script findings in a strict apply and skips them with --allow-partial', async () => {
    project = createTempProject()
    project.write('src/A.vue', vue)
    project.write('src/b.ts', script)
    expect(
      (await run(['scan', '--filename', 'r', '--format', 'json'], project.root)).err,
    ).toContain('src/b.ts:1')
    const apply = ['apply', '--report', 'i18n-reports/r.json']
    expect((await run(apply, project.root)).code).toBe(1)
    expect(project.read('src/A.vue')).toBe(vue)
    expect((await run([...apply, '--allow-partial'], project.root)).code).toBe(0)
    expect(project.read('src/A.vue')).toContain('$t(')
    expect(project.read('src/b.ts')).toBe(script)
  })
})
