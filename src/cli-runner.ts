import { existsSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { applyReport, cleanTransactions, rollbackTransactions } from './applier.js'
import { generateCatalog, generateCatalogFromFile, resolveKeyConflicts } from './catalog.js'
import { loadScannerConfigFile } from './config.js'
import { parseCliArgs, type ParsedCliArgs } from './cli-args.js'
import { HunterError, safeMessage } from './errors.js'
import { readTextFileBounded } from './bounded-read.js'
import { sourceMessage } from './messages.js'
import { assertPathHasNoSymlinks, canonicalizeRoot, resolveContainedPath } from './path-policy.js'
import { exportReport, generateSummary } from './report-formatter.js'
import { reviewReportFile } from './review.js'
import { readJsonBounded } from './safe-json.js'
import { scanForHardcodedStrings } from './scanner.js'
import { syncReportMd } from './sync-report.js'
import type { Diagnostic, ExtractionReport } from './types.js'
import { packageVersion } from './version.js'

export interface CliIo {
  cwd(): string
  stdout(value: string): void
  stderr(value: string): void
  /** Optional cooperative cancellation probe (wired to SIGINT/SIGTERM by the CLI). */
  interrupted?(): boolean
}

const globalHelp = `i18n-hunter — AST-based localization scanner for Vue

Usage:
  i18n-hunter <command> [options]

Commands:
  scan       Find hardcoded user-facing strings
  apply      Apply a reviewed v2 JSON report transactionally
  sync       Regenerate Markdown from a v2 JSON report
  review     Print a source-backed finding/key table (redacted reports included)
  catalog    Create/extend a locale JSON from report keys (no translations inferred)
  migrate    Scan, apply supported findings, and extend the locale catalog in one step
  rollback   Restore the active transaction chain
  clean      Remove managed transaction state

Global options:
  --help      Show global help
  --version   Show the installed version

Run "i18n-hunter <command> --help" for command-specific help.`

const commandHelp: Record<string, string> = {
  scan: `i18n-hunter scan — Find hardcoded user-facing strings

Usage:
  i18n-hunter scan [options]

Options:
  --base <dir>                 Project root (default: current directory)
  --path <path>                File/directory to scan; repeatable
  --paths <a,b>                Comma-separated scan paths (repeatable, accumulates)
  --exclude <a,b>              Extra ignore patterns (repeatable, accumulates)
  --output <dir>               Report directory (default: i18n-reports)
  --filename <name>            Report basename without extension
  --format <json|md|json,md>   Output format (default: json,md)
  --include-values             Include source values in reports (off by default)
  --redact-values              Explicitly redact source values (default)
  --readable-keys              Opt in to value-derived readable key segments
  --state-dir <dir>            Managed state directory excluded from scan
  --fail-on <error|warning|never>
  --max-file-size <bytes>
  --max-files <count>
  --max-total-bytes <bytes>
  --max-findings <count>
  --max-depth <count>`,
  apply: `i18n-hunter apply — Apply reviewed findings

Usage:
  i18n-hunter apply --report <report.json> [options]

Options:
  --base <dir>          Project root (default: current directory)
  --state-dir <dir>     Managed transaction state (default: .i18n-hunter)
  --dry-run             Print unified diffs without writing
  --allow-partial       Transform supported findings, skip unsupported ones`,
  sync: `i18n-hunter sync — Regenerate Markdown from JSON

Usage:
  i18n-hunter sync --report <report.json> [--output <report.md>]`,
  review: `i18n-hunter review — Print findings with source values and suggested keys

Usage:
  i18n-hunter review --report <report.json> [--base <dir>]`,
  catalog: `i18n-hunter catalog — Create/extend a locale JSON from report keys

Usage:
  i18n-hunter catalog --report <report.json> [--base <dir>] [--output <file>] [--locale <en>]`,
  migrate: `i18n-hunter migrate — Scan, apply supported findings, and add keys with their source text to the locale file

--locale is the language your source text is written in.

Usage:
  i18n-hunter migrate [--base <dir>] [--path <path>] [--exclude <a,b>] [--locale <en>] [--dry-run]

Only .vue files are transformed. Run scan to list strings in .ts and .js files.`,
  rollback: `i18n-hunter rollback — Restore the active transaction chain

Usage:
  i18n-hunter rollback [--base <dir>] [--state-dir <dir>]`,
  clean: `i18n-hunter clean — Remove managed transaction state

Usage:
  i18n-hunter clean --yes [--base <dir>] [--state-dir <dir>]`,
}

/**
 * User-facing error rendering: preserve the machine-readable HunterError code
 * and bound the message (safeMessage truncates to 1000 chars) so a large
 * ZodError dump can never flood stderr unbounded.
 */
function formatCliError(error: unknown): string {
  if (error instanceof HunterError) return `[i18n-hunter] ${error.code}: ${safeMessage(error)}\n`
  return `[i18n-hunter] ${safeMessage(error)}\n`
}

function formatDiagnostic(diagnostic: Diagnostic): string {
  const position = [diagnostic.filePath, diagnostic.lineNumber, diagnostic.columnNumber]
  const location = diagnostic.filePath
    ? ` ${position.filter((part) => part !== undefined).join(':')}`
    : ''
  return `[${diagnostic.severity.toUpperCase()}] ${diagnostic.code}${location}: ${diagnostic.message}\n`
}

/** The generated code calls `vue-i18n`, so an app on another library would break. */
function warnMissingVueI18n(basePath: string, io: CliIo): void {
  const manifest = join(basePath, 'package.json')
  if (!existsSync(manifest)) return
  let text: string
  try {
    text = JSON.stringify(readJsonBounded(manifest))
  } catch {
    return // An unreadable manifest says nothing about the installed libraries.
  }
  if (/"(?:vue-i18n|@nuxtjs\/i18n)":/u.test(text)) return
  io.stderr(
    '[WARNING] vue-i18n is not listed in package.json. The generated code needs vue-i18n (or @nuxtjs/i18n) and does not work with other i18n libraries.\n',
  )
}

export async function runCli(argv: string[], io: CliIo): Promise<number> {
  let args: ParsedCliArgs
  try {
    args = parseCliArgs(argv)
  } catch (error) {
    io.stderr(formatCliError(error))
    return 1
  }

  try {
    switch (args.kind) {
      case 'global-help':
        io.stdout(`${globalHelp}\n`)
        return 0
      case 'version':
        io.stdout(`${packageVersion()}\n`)
        return 0
      case 'command-help':
        io.stdout(`${commandHelp[args.command]}\n`)
        return 0
      case 'scan':
        return await runScan(args, io)
      case 'apply':
        return await runApply(args, io)
      case 'sync':
        return await runSync(args, io)
      case 'review':
        return runReview(args, io)
      case 'catalog':
        return runCatalog(args, io)
      case 'migrate':
        return await runMigrate(args, io)
      case 'rollback':
        return await runRollback(args, io)
      case 'clean':
        return await runClean(args, io)
    }
  } catch (error) {
    io.stderr(formatCliError(error))
    return error instanceof HunterError && error.code === 'E_INTERRUPTED' ? 130 : 1
  }
}

async function runScan(args: Extract<ParsedCliArgs, { kind: 'scan' }>, io: CliIo): Promise<number> {
  const cwd = io.cwd()
  const basePath = resolve(cwd, args.base)
  const outputDir = resolve(cwd, args.output)
  assertPathHasNoSymlinks(outputDir)
  // A custom `--output` directory is not covered by the default
  // `**/i18n-reports/**` exclusion: exclude it explicitly so future scans never
  // ingest prior reports.
  const outputRelative = relative(basePath, outputDir).replace(/\\/gu, '/')
  const extraExcludes =
    outputRelative && !outputRelative.startsWith('..') && outputRelative !== ''
      ? [`${outputRelative}/**`]
      : []
  const fileConfig = loadScannerConfigFile(basePath)
  const configuredExcludes = [
    ...(fileConfig.excludePatterns ?? []),
    ...(args.excludePatterns ?? []),
    ...extraExcludes,
  ]
  const limits = {
    ...(fileConfig.limits ?? {}),
    ...Object.fromEntries(Object.entries(args.limits).filter(([, value]) => value !== undefined)),
  }
  const startedAt = Date.now()
  const report = await scanForHardcodedStrings(
    {
      ...fileConfig,
      ...(args.scanPaths ? { scanPaths: args.scanPaths } : {}),
      includeValues: args.valueMode ? args.includeValues : (fileConfig.includeValues ?? false),
      readableKeys: args.readableKeys || fileConfig.readableKeys === true,
      ...(args.stateDir ? { stateDir: args.stateDir } : {}),
      ...(configuredExcludes.length > 0 ? { excludePatterns: configuredExcludes } : {}),
      limits,
      ...(io.interrupted ? { interrupted: io.interrupted } : {}),
    },
    basePath,
  )
  const elapsedMs = Math.max(1, Date.now() - startedAt)
  const created = exportReport(report, {
    outputDir,
    filename: args.filename,
    json: args.formats.includes('json'),
    markdown: args.formats.includes('md'),
  })

  const skipped = report.summary.filesDiscovered - report.summary.filesScanned
  const throughput = (report.summary.filesScanned * 1000) / elapsedMs
  io.stdout(
    `${generateSummary(report)}\nThroughput: ${throughput.toFixed(1)} files/s in ${elapsedMs} ms; skipped ${skipped} file(s).\n\nReports created:\n`,
  )
  for (const path of created) io.stdout(`  ${path}\n`)
  for (const diagnostic of report.diagnostics) io.stderr(formatDiagnostic(diagnostic))

  if (args.failOn === 'never') return 0
  if (args.failOn === 'warning' && report.diagnostics.some((item) => item.severity !== 'info'))
    return 2
  if (args.failOn === 'error' && report.diagnostics.some((item) => item.severity === 'error'))
    return 2
  return 0
}

async function runApply(
  args: Extract<ParsedCliArgs, { kind: 'apply' }>,
  io: CliIo,
): Promise<number> {
  const cwd = io.cwd()
  const result = await applyReport(resolve(cwd, args.report), {
    basePath: resolve(cwd, args.base),
    stateDir: args.stateDir,
    dryRun: args.dryRun,
    allowPartial: args.allowPartial,
    ...(io.interrupted ? { interrupted: io.interrupted } : {}),
  })
  io.stdout(`${args.dryRun ? 'Dry run: ' : 'Applied: '}${result.modifiedFiles.length} file(s)\n`)
  for (const diff of result.diffs) io.stdout(`${diff}\n`)
  for (const diagnostic of result.diagnostics) io.stderr(formatDiagnostic(diagnostic))
  warnMissingVueI18n(resolve(cwd, args.base), io)
  if (result.skipped.length > 0) io.stdout(`Skipped file(s): ${result.skipped.join(', ')}\n`)
  if (result.transactionId) io.stdout(`Transaction: ${result.transactionId}\n`)
  return 0
}

async function runSync(args: Extract<ParsedCliArgs, { kind: 'sync' }>, io: CliIo): Promise<number> {
  const cwd = io.cwd()
  const result = syncReportMd(
    resolve(cwd, args.report),
    args.output ? resolve(cwd, args.output) : undefined,
  )
  io.stdout(`Synced ${result.findingsRendered} finding(s): ${result.mdPath}\n`)
  return 0
}

function runReview(args: Extract<ParsedCliArgs, { kind: 'review' }>, io: CliIo): number {
  io.stdout(reviewReportFile(resolve(io.cwd(), args.report), resolve(io.cwd(), args.base)))
  return 0
}

function runCatalog(args: Extract<ParsedCliArgs, { kind: 'catalog' }>, io: CliIo): number {
  const result = generateCatalogFromFile(resolve(io.cwd(), args.report), {
    basePath: resolve(io.cwd(), args.base),
    ...(args.output ? { outputPath: args.output } : {}),
    ...(args.locale ? { locale: args.locale } : {}),
  })
  io.stdout(
    `Catalog ${result.path}: ${result.added} added, ${result.preserved} preserved, ${result.total} total.\n`,
  )
  for (const collision of result.collisions)
    io.stderr(`[WARNING] E_CATALOG_COLLISION: ${collision}\n`)
  return 0
}

async function runMigrate(
  args: Extract<ParsedCliArgs, { kind: 'migrate' }>,
  io: CliIo,
): Promise<number> {
  const cwd = io.cwd()
  const basePath = resolve(cwd, args.base)
  const fileConfig = loadScannerConfigFile(basePath)
  const outputDir = resolve(basePath, 'i18n-reports')
  assertPathHasNoSymlinks(outputDir)
  const outputRelative = relative(basePath, outputDir).replace(/\\/gu, '/')
  const excludes = [
    ...(fileConfig.excludePatterns ?? []),
    ...(args.excludePatterns ?? []),
    '**/*.{js,ts,mjs,cjs,mts,cts}',
    ...(outputRelative && !outputRelative.startsWith('..') ? [`${outputRelative}/**`] : []),
  ]
  const report = await scanForHardcodedStrings(
    {
      ...fileConfig,
      ...(args.scanPaths ? { scanPaths: args.scanPaths } : {}),
      excludePatterns: excludes,
      includeValues: true,
      readableKeys: fileConfig.readableKeys ?? true,
      ...(io.interrupted ? { interrupted: io.interrupted } : {}),
    },
    basePath,
  )
  // Read source text before apply rewrites the files.
  const messages = collectMessages(report, basePath)
  const catalogOptions = { basePath, ...(args.locale ? { locale: args.locale } : {}) }
  const renamedKeys = resolveKeyConflicts(messages, catalogOptions)
  for (const finding of report.findings)
    finding.suggestedKey = renamedKeys.get(finding.suggestedKey) ?? finding.suggestedKey
  for (const [key, renamed] of renamedKeys) {
    messages.set(renamed, messages.get(key)!)
    messages.delete(key)
  }
  if (fileConfig.includeValues !== true) {
    for (const finding of report.findings) {
      delete finding.hardcodedString
      delete finding.valueSha256
    }
  }
  const [reportPath] = exportReport(report, {
    outputDir,
    filename: 'migrate-report',
    json: true,
    markdown: false,
  })
  if (!reportPath) throw new HunterError('E_IO', 'Unable to write migration report')

  const apply = await applyReport(reportPath, {
    basePath,
    stateDir: args.stateDir ?? fileConfig.stateDir ?? '.i18n-hunter',
    allowPartial: true,
    dryRun: args.dryRun,
    ...(io.interrupted ? { interrupted: io.interrupted } : {}),
  })
  io.stdout(
    `${args.dryRun ? 'Dry run' : 'Migrated'}: ${apply.modifiedFiles.length} file(s), ${report.findings.length} finding(s), ${report.summary.filesDiscovered} file(s) discovered.\n`,
  )
  io.stdout(`Report: ${reportPath}\n`)
  if (!args.dryRun) {
    const catalog = generateCatalog(report, { ...catalogOptions, messages })
    io.stdout(
      `Catalog: ${catalog.path} (${catalog.added} added, ${catalog.preserved} preserved).\n`,
    )
    for (const collision of catalog.collisions)
      io.stderr(`[WARNING] E_CATALOG_COLLISION: ${collision}\n`)
  }
  for (const diagnostic of [...report.diagnostics, ...apply.diagnostics])
    io.stderr(formatDiagnostic(diagnostic))
  warnMissingVueI18n(basePath, io)
  io.stderr('[INFO] Only .vue files are migrated; run scan to list strings in .ts and .js files.\n')
  if (apply.transactionId) io.stdout(`Transaction: ${apply.transactionId}\n`)
  const blocking = report.diagnostics.filter(
    (diagnostic) =>
      diagnostic.severity === 'error' && diagnostic.code !== 'E_UNSUPPORTED_TRANSFORM',
  )
  return blocking.length > 0 ? 2 : 0
}

function collectMessages(report: ExtractionReport, basePath: string): Map<string, string> {
  const root = canonicalizeRoot(basePath)
  const sources = new Map<string, string>()
  const messages = new Map<string, string>()
  for (const finding of report.findings) {
    let content = sources.get(finding.filePath)
    if (content === undefined) {
      content = readTextFileBounded(
        resolveContainedPath(root, finding.filePath).path,
        report.scan.limits.maxFileBytes,
      )
      sources.set(finding.filePath, content)
    }
    const message = sourceMessage(finding, content)
    if (message !== undefined) messages.set(finding.suggestedKey, message)
  }
  return messages
}

async function runRollback(
  args: Extract<ParsedCliArgs, { kind: 'rollback' }>,
  io: CliIo,
): Promise<number> {
  const cwd = io.cwd()
  const result = await rollbackTransactions({
    basePath: resolve(cwd, args.base),
    stateDir: args.stateDir,
    ...(io.interrupted ? { interrupted: io.interrupted } : {}),
  })
  io.stdout(
    `Rolled back ${result.transactionIds.length} transaction(s), ${result.restoredFiles.length} file(s).\n`,
  )
  io.stderr(
    '[i18n-hunter] Restored files are mode-sanitized to the 0o644 subset; re-apply chmod +x if a source file must stay executable.\n',
  )
  return 0
}

async function runClean(
  args: Extract<ParsedCliArgs, { kind: 'clean' }>,
  io: CliIo,
): Promise<number> {
  const cwd = io.cwd()
  const result = await cleanTransactions({
    basePath: resolve(cwd, args.base),
    stateDir: args.stateDir,
    ...(io.interrupted ? { interrupted: io.interrupted } : {}),
  })
  io.stdout(`Removed ${result.removedTransactions} managed transaction(s).\n`)
  return 0
}
