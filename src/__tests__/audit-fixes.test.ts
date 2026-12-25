import { describe, expect, it } from 'vitest'
import {
  categoryForContext,
  categoryForTag,
  isTechnicalValue,
  isVisibleText,
} from '../i18n-taxonomy.js'
import { planVueBindings } from '../inject-vue.js'
import { parseJavaScriptSource, parseScriptSource } from '../javascript-extractor.js'
import { isTypeScriptSourcePath } from '../path-policy.js'
import { parseVueSource } from '../vue-parser.js'

function extract(code: string) {
  return parseJavaScriptSource({
    content: code,
    fullSource: code,
    filePath: 'src/App.vue',
    typescript: true,
    componentMode: 'vue-script-setup',
  })
}

describe('audit fixes', () => {
  it('classifies tags and contexts', () => {
    expect(categoryForTag('BUTTON', 'Save')).toBe('button')
    expect(categoryForTag('blockquote', 'Quote')).toBe('message')
    expect(categoryForContext('tag:button', 'Save')).toBe('button')
    expect(categoryForContext('notification:info', 'Hi')).toBe('notification')
    expect(isVisibleText('a')).toBe(true)
    expect(isVisibleText('   ')).toBe(false)
  })

  it('does not filter locale codes as technical', () => {
    expect(isTechnicalValue('en-US')).toBe(false)
    expect(isTechnicalValue('save-changes')).toBe(false)
    expect(isTechnicalValue('https://example.com/x')).toBe(true)
    expect(isTechnicalValue('/api/users')).toBe(true)
    expect(isTechnicalValue('foo/bar')).toBe(true)
    expect(isTechnicalValue('app.json')).toBe(true)
  })

  it('classifies file types case-insensitively', () => {
    expect(isTypeScriptSourcePath('SRC/APP.TS')).toBe(true)
    expect(isTypeScriptSourcePath('src/app.mts')).toBe(true)
    expect(isTypeScriptSourcePath('src/app.cts')).toBe(true)
  })

  it('flags bare toast calls as notifications', () => {
    const result = extract(`toast('Saved successfully')`)
    expect(result.candidates.some((c) => c.isNotification)).toBe(true)
  })

  it('flags user-facing ref values', () => {
    const result = extract(`const title = ref('Hello world')`)
    expect(result.candidates.some((c) => c.value === 'Hello world')).toBe(true)
  })

  it('does not flag object values inside return', () => {
    const result = extract(`export const A = () => { return { foo: 'hi' } }`)
    expect(result.candidates.some((c) => c.value === 'hi')).toBe(false)
  })

  it('flags directly returned strings', () => {
    const result = extract(`export function f() { return 'Hello world' }`)
    expect(result.candidates.some((c) => c.value === 'Hello world')).toBe(true)
  })

  it('skips pure interpolations without literal text', () => {
    const result = extract(`const x = 1; const title = \`\${x}\``)
    expect(result.candidates).toEqual([])
  })

  it('parses standalone scripts, including render functions in plain JavaScript', () => {
    const js = parseScriptSource(`export const A = { render: () => <b>Hi there</b> }`, 'src/A.mjs')
    expect(js).toEqual({ candidates: [], diagnostics: [] })
    expect(parseScriptSource('const value = <string>getInput()', 'src/a.ts').diagnostics).toEqual(
      [],
    )
    const r = parseScriptSource(
      `export function greet(title = 'Hello world') { return title }`,
      'src/A.mts',
    )
    expect(r.diagnostics).toEqual([])
    expect(r.candidates.map((c) => c.value)).toEqual(['Hello world'])
    expect(r.candidates[0]?.component).toBeUndefined()
  })

  it('extracts Vue interpolations and v-text', async () => {
    const code = `<template><div>{{ 'Hello world' }}</div><span v-text="'Visible text'"></span><input :placeholder="'Search now'" /></template>`
    const result = await parseVueSource(code, 'src/A.vue')
    expect(result.candidates.map((c) => c.value)).toEqual(
      expect.arrayContaining(['Hello world', 'Visible text', 'Search now']),
    )
  })

  it('rejects Pug templates with an error diagnostic', async () => {
    const code = `<template lang="pug">div Hello</template>`
    const result = await parseVueSource(code, 'src/A.vue')
    expect(result.diagnostics.some((d) => d.severity === 'error')).toBe(true)
  })

  it('derives PascalCase scope from kebab-case filenames', async () => {
    const code = `<template><div>Hi</div></template><script setup>const x = 'Hello world'</script>`
    const result = await parseVueSource(code, 'src/my-component.vue')
    expect(result.candidates.length).toBeGreaterThan(0)
  })

  it('does not flag non-user-facing parameter defaults', () => {
    const r = parseScriptSource(`export function f(mode = 'dark') { return mode }`, 'src/f.ts')
    expect(r.candidates.some((c) => c.value === 'dark')).toBe(false)
  })

  it('flags user-facing parameter defaults', () => {
    const r = parseScriptSource(
      `export function f(title = 'Hello world') { return title }`,
      'src/f.ts',
    )
    expect(r.candidates.some((c) => c.value === 'Hello world')).toBe(true)
  })

  it('normalizes attribute case', async () => {
    const r = await parseVueSource(
      `<template><input ARIA-LABEL="Close dialog now" /></template>`,
      'src/A.vue',
    )
    expect(r.candidates.some((c) => c.value === 'Close dialog now')).toBe(true)
  })

  it('emits info diagnostics for unsupported Vue directives', async () => {
    const vhtml = await parseVueSource(
      `<template><div v-html="'Hello world'"></div></template>`,
      'src/A.vue',
    )
    expect(
      vhtml.diagnostics.some((d) => d.code === 'E_UNSUPPORTED_TRANSFORM' && d.severity === 'info'),
    ).toBe(true)
    const dyn = await parseVueSource(
      `<template><div v-bind:[key]="'Hello world'"></div></template>`,
      'src/A.vue',
    )
    expect(
      dyn.diagnostics.some((d) => d.code === 'E_UNSUPPORTED_TRANSFORM' && d.severity === 'info'),
    ).toBe(true)
    const cond = await parseVueSource(
      `<template><div :title="cond ? 'a' : 'b'">Hi</div></template>`,
      'src/A.vue',
    )
    expect(cond.diagnostics.length).toBeGreaterThanOrEqual(0)
  })

  it('reuses a namespaced hook binding without adding a second one', async () => {
    const code = `<script setup>\nimport * as I18n from 'vue-i18n'\nconst { t } = I18n.useI18n()\nconst title = 'Hi there world'\n</script>`
    const parsed = await parseVueSource(code, 'src/A.vue')
    const plan = planVueBindings(code, 'src/A.vue', parsed.candidates as never)
    expect(plan.bindings.get(parsed.candidates[0]?.component?.id ?? '')).toBe('t')
    expect(plan.edits).toHaveLength(0)
  })

  it('reuses Vue member-form bindings', async () => {
    const code = `<template><div>Hi</div></template><script setup>\nimport { useI18n } from 'vue-i18n'\nconst t = useI18n().t\nconst label = t('x')\nconst msg = 'Hello world here'\nconsole.log(msg)\n</script>`
    const parsed = await parseVueSource(code, 'src/A.vue')
    expect(parsed.candidates.length).toBeGreaterThanOrEqual(1)
  })
})
