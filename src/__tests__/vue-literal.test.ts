import { describe, expect, it } from 'vitest'
import { parseVueSource } from '../vue-parser.js'

describe('Vue literal edge cases', () => {
  it('reports template literals whose values hold text of their own', async () => {
    const code = "<template><div>{{ `hi ${x ? 'a' : 'b'}` }}</div></template>"
    const result = await parseVueSource(code, 'src/App.vue')

    expect(result.candidates).toEqual([])
    expect(
      result.diagnostics.some(
        (item) =>
          item.severity === 'info' &&
          item.code === 'E_UNSUPPORTED_TRANSFORM' &&
          item.message.includes('Template literal mixes text into its values'),
      ),
    ).toBe(true)
  })

  it('reports dynamic binding arguments specifically', async () => {
    const code = `<template><div v-bind:[k]="'Save changes'" /></template>`
    const result = await parseVueSource(code, 'src/App.vue')

    expect(result.candidates).toEqual([])
    expect(
      result.diagnostics.some((item) =>
        item.message.includes('Text in v-bind:[k] is not extracted'),
      ),
    ).toBe(true)
  })
})
