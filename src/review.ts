import { readTextFileBounded } from './bounded-read.js'
import { scanLimitCeilings } from './limits.js'
import { canonicalizeRoot, resolveContainedPath } from './path-policy.js'
import { parseExtractionReport } from './report-schema.js'
import { readJsonBounded } from './safe-json.js'
import type { ExtractionReport, ScanResult } from './types.js'

export function reviewReportFile(reportPath: string, basePath: string): string {
  return formatReview(parseExtractionReport(readJsonBounded(reportPath)), basePath)
}

/**
 * Local-only review view. Redacted reports omit values, but the tool is a local
 * source tool: reading the exact source slice here keeps the report private
 * without forcing the reviewer to open each file by line/column.
 */
export function formatReview(reportInput: ExtractionReport, basePath: string): string {
  const report = parseExtractionReport(reportInput)
  const root = canonicalizeRoot(basePath)
  const cache = new Map<string, string | undefined>()
  const lines: string[] = [
    `# Review — ${report.findings.length} finding(s), scan ${report.complete ? 'complete' : 'incomplete'}`,
    '',
    'Mark a finding with `"skip": true` to keep it out of `apply`.',
    '',
  ]

  for (const finding of report.findings) {
    const value = displayValue(finding, root, cache)
    const marker = finding.skip === true ? ' [skip]' : ''
    lines.push(
      `${finding.filePath}:${finding.lineNumber}:${finding.columnNumber}  [${finding.category}/${finding.context}]  ${value}  ->  ${finding.suggestedKey}${marker}`,
    )
  }
  return `${lines.join('\n')}\n`
}

function displayValue(
  finding: ScanResult,
  root: string,
  cache: Map<string, string | undefined>,
): string {
  const explicit = finding.hardcodedString
  if (explicit !== undefined) return quote(explicit)
  let source = cache.get(finding.filePath)
  if (source === undefined) {
    try {
      source = readTextFileBounded(
        resolveContainedPath(root, finding.filePath).path,
        scanLimitCeilings.maxFileBytes,
      )
    } catch {
      source = ''
    }
    cache.set(finding.filePath, source)
  }
  const raw = source.slice(finding.range.start, finding.range.end)
  return raw ? quote(raw) : '`[source unavailable]`'
}

function quote(value: string): string {
  const single = value.replace(/\r?\n/gu, '↵')
  return `\`${single.length > 120 ? `${single.slice(0, 117)}...` : single}\``
}
