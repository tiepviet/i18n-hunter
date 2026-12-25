import { parseExpression } from '@babel/parser'
import * as t from '@babel/types'
import { parserPlugins } from './javascript-extractor.js'
import type { ScanResult } from './types.js'

/**
 * Source text of a finding as a `vue-i18n` locale message.
 * Placeholders match the arguments `transform.ts` generates for template literals.
 * Returns undefined when the finding carries no value (redacted report).
 */
export function sourceMessage(finding: ScanResult, content: string): string | undefined {
  const raw = content.slice(finding.range.start, finding.range.end)

  if (isTemplateLiteralFinding(finding, raw)) {
    const expression = parseExpression(raw, { plugins: parserPlugins({ typescript: true }) })
    if (!t.isTemplateLiteral(expression)) return undefined
    return expression.quasis
      .map((quasi, index) => {
        const text = escapeMessage(quasi.value.cooked ?? quasi.value.raw)
        return index === expression.expressions.length ? text : `${text}{${index}}`
      })
      .join('')
  }

  const value = finding.hardcodedString
  if (value === undefined) return undefined
  if (finding.transform === 'vue-template-text' && mustacheExpressions(raw).length > 0) {
    let index = 0
    return value
      .split(mustachePattern)
      .map((part, position) => (position % 2 === 0 ? escapeMessage(part) : `{${index++}}`))
      .join('')
      .replace(/%(?=\{\d)/gu, "{'%'}")
  }
  return escapeMessage(value)
}

/** The same `{{ … }}` tokens the Vue compiler splits text on; one capture group per expression. */
const mustachePattern = /\{\{([\s\S]*?)\}\}/u

/** Source of every `{{ … }}` expression in a raw template slice. */
export function mustacheExpressions(raw: string): string[] {
  return raw
    .replace(/<!--[\s\S]*?-->/gu, '')
    .split(mustachePattern)
    .filter((_, position) => position % 2 === 1)
    .map((expression) => expression.trim())
}

/** Script template literals, and template literals bound inside a Vue template. */
export function isTemplateLiteralFinding(finding: ScanResult, raw: string): boolean {
  return (
    finding.transform === 'script-template' ||
    (finding.transform === 'vue-template-attribute' && raw.startsWith('`'))
  )
}

/** vue-i18n reads `{ } @ | \` (and `%{` in v9) as message syntax, so emit them as literals. */
function escapeMessage(text: string): string {
  return text.replace(/[{}@|\\]|%(?=\{)/gu, (char) => `{'${char === '\\' ? '\\\\' : char}'}`)
}
