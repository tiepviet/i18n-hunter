import { parseExpression } from '@babel/parser'
import * as t from '@babel/types'
import { generate } from './babel-compat.js'
import { HunterError, safeMessage } from './errors.js'
import { planVueBindings } from './inject-vue.js'
import { isTemplateLiteralFinding, mustacheExpressions } from './messages.js'
import { parserPlugins } from './javascript-extractor.js'
import { verifyReportStructure } from './report-verification.js'
import { hashText } from './source-range.js'
import { applyTextEdits, validateFindingsAgainstSource, type TextEdit } from './text-edit.js'
import type { Diagnostic, ScanResult } from './types.js'

export interface TransformPlan {
  content: string
  originalHash: string
  finalHash: string
  changed: boolean
  edits: TextEdit[]
  diagnostics: Diagnostic[]
}

export interface TransformOptions {
  /** Turn per-finding unsupported scopes into warnings instead of failing the file. */
  allowPartial?: boolean
}

export async function createFileTransformPlan(
  content: string,
  filePath: string,
  findings: ScanResult[],
  options: TransformOptions = {},
): Promise<TransformPlan> {
  validateFindingsAgainstSource(content, findings)
  await verifyReportStructure(content, filePath, findings)
  const active = findings.filter((finding) => finding.skip !== true)
  if (active.length === 0) {
    return {
      content,
      originalHash: hashText(content),
      finalHash: hashText(content),
      changed: false,
      edits: [],
      diagnostics: [],
    }
  }

  // Findings outside Vue files carry no component, so each one is refused below.
  const bindingPlan = planVueBindings(content, filePath, active)
  const edits = [...bindingPlan.edits]
  const diagnostics: Diagnostic[] = []

  const unsupported: string[] = []
  for (const finding of active) {
    try {
      const binding = bindingForFinding(finding, bindingPlan.bindings)
      edits.push({
        range: finding.range,
        replacement: replacementForFinding(finding, content, binding),
        kind: 'finding',
        groupId: finding.component?.id ?? `template-${finding.range.start}`,
      })
    } catch (error) {
      if (error instanceof HunterError && error.code === 'E_UNSUPPORTED_TRANSFORM') {
        const location = `${finding.filePath}:${finding.lineNumber} (${finding.transform})`
        if (options.allowPartial) {
          diagnostics.push({
            severity: 'warning',
            code: 'E_UNSUPPORTED_TRANSFORM',
            message: `Skipped unsupported finding: ${location}`,
            filePath: finding.filePath,
            lineNumber: finding.lineNumber,
            columnNumber: finding.columnNumber,
          })
          continue
        }
        unsupported.push(location)
        continue
      }
      throw error
    }
  }
  if (unsupported.length > 0) {
    throw new HunterError(
      'E_UNSUPPORTED_TRANSFORM',
      `Finding(s) require manual component-aware translation (${unsupported.length}): ${unsupported.slice(0, 5).join('; ')}${unsupported.length > 5 ? `; …+${unsupported.length - 5} more` : ''}. Resolve them manually and regenerate the report.`,
      filePath,
    )
  }

  const transformed = applyTextEdits(content, edits)
  if (transformed !== content) await validateTransformedSource(transformed, filePath)
  return {
    content: transformed,
    originalHash: hashText(content),
    finalHash: hashText(transformed),
    changed: transformed !== content,
    edits,
    diagnostics,
  }
}

function bindingForFinding(finding: ScanResult, bindings: Map<string, string>): string | undefined {
  if (finding.transform.startsWith('vue-template-')) return undefined
  if (!finding.component) {
    throw new HunterError(
      'E_UNSUPPORTED_TRANSFORM',
      `Finding has no component scope and cannot be transformed safely: ${finding.filePath}:${finding.lineNumber}`,
      finding.filePath,
    )
  }
  const binding = bindings.get(finding.component.id)
  if (!binding) {
    throw new HunterError(
      'E_UNSUPPORTED_TRANSFORM',
      'No translation binding could be planned',
      finding.filePath,
    )
  }
  return binding
}

function replacementForFinding(
  finding: ScanResult,
  content: string,
  binding: string | undefined,
): string {
  const key = finding.suggestedKey
  const raw = content.slice(finding.range.start, finding.range.end)
  switch (finding.transform) {
    case 'vue-template-text': {
      const values = mustacheExpressions(raw)
      return values.length > 0 ? `{{ $t('${key}', [${values.join(', ')}]) }}` : `{{ $t('${key}') }}`
    }
    case 'vue-template-attribute': {
      // Backticks are valid whichever quote the surrounding attribute uses.
      if (isTemplateLiteralFinding(finding, raw)) {
        const values = templateLiteralValues(raw, finding.filePath)
        return values.length > 0 ? `$t(\`${key}\`, [${values.join(', ')}])` : `$t(\`${key}\`)`
      }
      // Interpolation and bound-expression ranges cover a bare string literal.
      // Its own quote style is the one the surrounding attribute allows.
      const quote = content[finding.range.start]
      if (quote === '"' || quote === "'") return `$t(${quote}${key}${quote})`
      const parts = finding.context.split(':')
      if (parts.length !== 2) {
        throw new HunterError('E_REPORT_SCHEMA', 'Invalid Vue attribute context', finding.filePath)
      }
      const attribute = parts[1]
      if (!attribute || !/^[A-Za-z][A-Za-z0-9_-]*$/u.test(attribute)) {
        throw new HunterError('E_REPORT_SCHEMA', 'Invalid Vue attribute context', finding.filePath)
      }
      return `:${attribute}="$t('${key}')"`
    }
    case 'script-string':
      return `${binding}('${key}')`
    case 'script-template': {
      if (!binding)
        throw new HunterError(
          'E_UNSUPPORTED_TRANSFORM',
          'Template literal requires a binding',
          finding.filePath,
        )
      // vue-i18n resolves `{0}` from a list only; an object with numeric keys renders blank.
      return `${binding}('${key}', [${templateLiteralValues(raw, finding.filePath).join(', ')}])`
    }
    default:
      throw new HunterError(
        'E_UNSUPPORTED_TRANSFORM',
        `Unsupported transform kind: ${(finding as { transform: string }).transform}`,
        finding.filePath,
      )
  }
}

function templateLiteralValues(raw: string, filePath: string): string[] {
  const expression = parseExpression(raw, { plugins: parserPlugins({ typescript: true }) })
  if (!t.isTemplateLiteral(expression)) {
    throw new HunterError('E_REPORT_SCHEMA', 'Expected a template literal', filePath)
  }
  return expression.expressions.map((item) => {
    const code = generate(item).code
    return t.isSequenceExpression(item) ? `(${code})` : code
  })
}

async function validateTransformedSource(content: string, filePath: string): Promise<void> {
  const [{ parse: parseSfc, compileScript, compileTemplate }, dom] = await Promise.all([
    import('@vue/compiler-sfc'),
    import('@vue/compiler-dom'),
  ])
  const parsed = parseSfc(content, { filename: filePath })
  if (parsed.errors.length > 0)
    throw new HunterError('E_PARSE_FAILED', 'Transformed Vue SFC does not parse', filePath)
  try {
    if (parsed.descriptor.scriptSetup)
      compileScript(parsed.descriptor, { id: 'i18n-hunter-validation' })
    if (parsed.descriptor.template) {
      const compiled = compileTemplate({
        source: parsed.descriptor.template.content,
        filename: filePath,
        id: 'i18n-hunter-validation',
      })
      if (compiled.errors.length > 0) throw new Error(compiled.errors.map(String).join('; '))
    }
    dom.parse(parsed.descriptor.template?.content ?? '', {
      onError: (error) => {
        throw error
      },
    })
  } catch (error) {
    throw new HunterError(
      'E_PARSE_FAILED',
      `Transformed Vue SFC is invalid: ${safeMessage(error)}`,
      filePath,
    )
  }
}
