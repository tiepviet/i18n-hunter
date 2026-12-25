import { compileScript, parse } from '@vue/compiler-sfc'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { afterEach, describe, expect, it } from 'vitest'
import { createSSRApp } from 'vue'
import { createI18n } from 'vue-i18n'
import { renderToString } from 'vue/server-renderer'
import { runCli } from '../cli-runner.js'
import { createTempProject, type TempProject } from './helpers/temp-project.js'

const nodeRequire = createRequire(import.meta.url)
let project: TempProject | undefined
afterEach(() => project?.cleanup())

/** Everything the user would see: rendered HTML plus the notifications setup() fired. */
async function show(source: string, messages: Record<string, unknown>): Promise<unknown> {
  const { descriptor } = parse(source, { filename: 'App.vue' })
  const compiled = compileScript(descriptor, { id: 'app', inlineTemplate: true })
  const code = ts.transpileModule(compiled.content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText

  const shown: unknown[] = []
  const notifier = new Proxy((...args: unknown[]) => shown.push(args), {
    get:
      (_, method) =>
      (...args: unknown[]) =>
        shown.push([method, ...args]),
  })
  const library = {
    ElMessage: notifier,
    ElMessageBox: notifier,
    ElNotification: notifier,
    Modal: notifier,
    useMessage: () => notifier,
    useDialog: () => notifier,
  }
  const module = { exports: {} as { default?: object } }
  new Function('require', 'module', 'exports', code)(
    (id: string) =>
      ['element-plus', 'ant-design-vue', 'naive-ui'].includes(id) ? library : nodeRequire(id),
    module,
    module.exports,
  )

  const missing: string[] = []
  const i18n = createI18n({
    legacy: false,
    locale: 'en',
    messages: { en: messages as Record<string, string> },
    warnHtmlMessage: false,
    missing: (_, key) => void missing.push(key),
  })
  const html = await renderToString(createSSRApp(module.exports.default!).use(i18n))
  expect(missing).toEqual([])
  return { html: visibleHtml(html), shown }
}

/** Browsers show neither comments, repeated spaces, nor spaces at the edge of a block. */
function visibleHtml(html: string): string {
  return html
    .replace(/<!--.*?-->/gu, '')
    .split(/(<pre>[\s\S]*?<\/pre>)/u)
    .map((part) =>
      part.startsWith('<pre>')
        ? part
        : part
            .replace(/[ \t\r\n]+/gu, ' ')
            .replace(/(<(?:p|h1|button)>) | (<\/(?:p|h1|button)>)/gu, '$1$2'),
    )
    .join('')
}

async function migrated(source: string, catalog?: object): Promise<string> {
  project = createTempProject()
  project.write('src/App.vue', source)
  if (catalog) project.write('locales/en.json', JSON.stringify(catalog))
  const before = await show(source, {})
  const err: string[] = []
  const io = {
    cwd: () => project!.root,
    stdout: () => undefined,
    stderr: (value: string) => void err.push(value),
  }
  expect(await runCli(['migrate'], io), err.join('')).toBe(0)
  const after = project.read('src/App.vue')
  expect(await show(after, JSON.parse(project.read('locales/en.json')))).toEqual(before)
  return after
}

const component = (template: string, script = 'const unused = 0'): string =>
  `<script setup lang="ts">\n${script}\n</script>\n<template>${template}</template>\n`

describe('migrate keeps what the user sees', () => {
  it('merges interpolated sentences into one message', async () => {
    const after = await migrated(
      component(
        `<p>
          Hello {{ user.name }}, you have
          {{ count }}  new messages
        </p>
        <p>{{ count }} USD</p><p v-for="row in rows" :key="row">Row {{ row }}: {{ [row] }} {{ nothing }}</p>
        <pre>  Total
   sum {{ count }}
  end</pre>`,
        `const user = { name: '<Ann>' }; const count = 3; const rows = [1, 2]; const nothing = null`,
      ),
    )
    expect(after).toContain("hello_user_name_you_have_count_new_messages', [user.name, count]) }}")
    expect(after).toContain('[row, [row], nothing]')
    expect(project!.read('locales/en.json')).toContain('"Hello {0}, you have {1} new messages"')
  })

  it('keeps message syntax, entities, and spacing literal', async () => {
    await migrated(
      component(
        `<p>a@b.c | {x} 50%{{ n }} C:\\{{ n }}</p><p>&nbsp;Wide&nbsp;</p><p>Tom &amp; &lt;b&gt; {{ n }}</p>
        <p>Text &#123;&#123; n &#125;&#125; {{ n }}</p><p>Plain <b>bold</b> tail {{ n }} <i>x</i></p>
        <p>Before <!-- {{ old }} --> after</p><p>2024</p><img alt=" Padded " />`,
        'const n = 5',
      ),
    )
  })

  it('keeps the gap between inline neighbours', async () => {
    await migrated(
      component(
        `<p><span>Name: </span><b>Ann</b><i> and </i>{{ n }}<label>
          Age
        </label>
        <input /><span>By </span><UserName /></p>`,
        `const n = 1; const UserName = () => 'Bo'`,
      ),
    )
    expect(project!.read('locales/en.json')).toContain('"Name: "')
  })

  it('leaves interpolations alone when merging would hide or change text', async () => {
    const after = await migrated(
      component(
        `<p>You have {{ n }} {{ n === 1 ? 'item' : 'items' }}</p>
        <p>Used {{ counter.count }} times</p><p>Held {{ held.count }} times</p>`,
        `import { ref } from 'vue'
const n = 2
const useCounter = () => ({ count: ref(7) })
const counter = useCounter()
const held = { count: ref(8) }`,
      ),
    )
    expect(after).toContain('{{ counter.count }}')
    expect(after).toContain('{{ held.count }}')
    expect(after).toMatch(/n === 1 \? \$t\('[^']+'\) : \$t\('[^']+'\)/u)
  })

  it('translates template literals and concatenation in bindings', async () => {
    const after = await migrated(
      component(
        `<input :placeholder="\`Search \${n} in \${map['a']}\`" :title='ok ? \`Yes \${n}\` : "No"' />
        <p>{{ \`Total \${n}\` }}</p><img :alt="'Photo of ' + map.a" /><i :title="\`\${n} \${ok ? 'on' : 'off'} now\`" />`,
        `const n = 4; const ok = true; const map = { a: 'x' }`,
      ),
    )
    expect(after).toContain("[n, map['a']])")
  })

  it('translates UI library notifications but not their options or error checks', async () => {
    const after = await migrated(
      component(
        '<p>{{ error }}{{ title }}{{ state.errorMessage }}{{ tab }}</p>',
        `import { reactive, ref } from 'vue'
import { ElMessage, ElMessageBox as Box, ElNotification } from 'element-plus'
import { Modal as AntModal } from 'ant-design-vue'
import { useDialog, useMessage } from 'naive-ui'
const popup = useDialog()
const msg = useMessage()
const error = ref('')
const title = ref('Order list')
const tab = ref('Overview')
const state = reactive({ errorMessage: '' })
ElMessage('Plain text')
ElMessage.success('Saved successfully')
ElNotification({ title: 'Done', message: \`Saved \${title.value}\`, type: 'success' })
Box.confirm('Delete it?', 'Warning', { confirmButtonText: 'Yes', type: 'warning' })
AntModal.confirm({ title: 'Sure?', content: 'No undo', okText: 'Go', okType: 'danger' })
popup.warning({ title: 'Careful', positiveText: 'Continue' })
msg.error('Failed to load')
const err = new Error('Network Error')
if (err.message.includes('Network Error')) error.value = 'Could not reach the server'
state.errorMessage = 'Name is required'`,
      ),
    )
    for (const logic of [
      "includes('Network Error')",
      "type: 'warning'",
      "okType: 'danger'",
      "ref('Overview')",
    ])
      expect(after).toContain(logic)
    for (const text of ['Plain text', 'Delete it?', 'No undo', 'Careful', 'Failed to load'])
      expect(after).not.toContain(text)
    expect(after).toMatch(/error\.value = t\(/u)
    expect(after).toMatch(/state\.errorMessage = t\(/u)
    expect(after).toMatch(/title = ref\(t\(/u)
  })

  it('never reuses or nests under a catalog key that holds other text', async () => {
    const catalog = { src: { btn: { save: 'Save now', next: '' }, lbl: 'Label' } }
    const after = await migrated(
      component('<button>Save</button><button>Next</button><h1>Đăng nhập</h1>'),
      catalog,
    )
    expect(after).toContain('src.btn.save_2')
    expect(after).toContain('src_2.lbl.dang_nhap')
    expect(JSON.parse(project!.read('locales/en.json'))).toMatchObject(catalog)
  })
})
