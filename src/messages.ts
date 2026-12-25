import { parseExpression } from '@babel/parser'
import * as t from '@babel/types'
import { parserPlugins } from './javascript-extractor.js'
import { isJsxSourcePath, isTypeScriptSourcePath, isVueSourcePath } from './path-policy.js'
import type { ScanResult } from './types.js'

/**
 * Source text of a finding as a locale message, in the syntax its runtime expects.
 * Placeholders match the arguments `transform.ts` generates for template literals.
 * Returns undefined when the finding carries no value (redacted report).
 */
export function sourceMessage(finding: ScanResult, content: string): string | undefined {
  const isVue = isVueSourcePath(finding.filePath)
  const literal = isVue ? escapeVueMessage : (text: string) => text
  const raw = content.slice(finding.range.start, finding.range.end)

  if (isTemplateLiteralFinding(finding, raw)) {
    const expression = parseExpression(raw, {
      plugins: parserPlugins({
        typescript: isVue || isTypeScriptSourcePath(finding.filePath),
        jsx: isJsxSourcePath(finding.filePath),
      }),
    })
    if (!t.isTemplateLiteral(expression)) return undefined
    return expression.quasis
      .map((quasi, index) => {
        const text = literal(quasi.value.cooked ?? quasi.value.raw)
        if (index === expression.expressions.length) return text
        return `${text}${isVue ? `{${index}}` : `{{${index}}}`}`
      })
      .join('')
  }

  const value = finding.hardcodedString
  if (value === undefined) return undefined
  if (finding.transform === 'vue-template-text' && mustacheExpressions(raw).length > 0) {
    let index = 0
    return value
      .split(mustachePattern)
      .map((part, position) => (position % 2 === 0 ? literal(part) : `{${index++}}`))
      .join('')
      .replace(/%(?=\{\d)/gu, "{'%'}")
  }
  // JSX renders wrapped, indented lines as one space. The Vue compiler already condensed its text.
  return literal(
    finding.transform === 'react-jsx-text' ? value.replace(/[ \t]*[\r\n]\s*/gu, ' ') : value,
  )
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
function escapeVueMessage(text: string): string {
  return text.replace(/[{}@|\\]|%(?=\{)/gu, (char) => `{'${char === '\\' ? '\\\\' : char}'}`)
}
