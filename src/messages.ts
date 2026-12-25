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

  if (finding.transform === 'script-template') {
    const expression = parseExpression(content.slice(finding.range.start, finding.range.end), {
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
  // Markup text wraps across indented lines; both runtimes render that as one space.
  const isMarkupText =
    finding.transform === 'react-jsx-text' || finding.transform === 'vue-template-text'
  return literal(isMarkupText ? value.replace(/[ \t]*[\r\n]\s*/gu, ' ') : value)
}

/** vue-i18n reads `{ } @ | \` (and `%{` in v9) as message syntax, so emit them as literals. */
function escapeVueMessage(text: string): string {
  return text.replace(/[{}@|\\]|%(?=\{)/gu, (char) => `{'${char === '\\' ? '\\\\' : char}'}`)
}
