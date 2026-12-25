import { existsSync, lstatSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { atomicWriteFile } from './atomic-write.js'
import { HunterError } from './errors.js'
import { assertPathHasNoSymlinks } from './path-policy.js'
import { parseExtractionReport } from './report-schema.js'
import { readJsonBounded } from './safe-json.js'
import type { ExtractionReport } from './types.js'

export interface CatalogOptions {
  basePath: string
  outputPath?: string
  locale?: string
  /** Source text by suggested key. Keys without an entry get an empty placeholder. */
  messages?: ReadonlyMap<string, string>
}

export interface CatalogResult {
  path: string
  added: number
  preserved: number
  /** Keys not written because an existing text value sits on their path. */
  collisions: string[]
  /** Preserved keys whose existing value differs from the source text. */
  differing: string[]
  total: number
}

const localeCandidates = (locale: string): string[] => [
  `locales/${locale}.json`,
  `src/locales/${locale}.json`,
  `public/locales/${locale}/translation.json`,
  `${locale}.json`,
]

/** Generate or extend a locale JSON with report keys. Existing values are never overwritten. */
export function generateCatalog(report: ExtractionReport, options: CatalogOptions): CatalogResult {
  const parsed = parseExtractionReport(report)
  const base = resolve(options.basePath)
  const locale = options.locale ?? 'en'
  const path = options.outputPath
    ? resolve(base, options.outputPath)
    : detectLocalePath(base, locale)

  assertPathHasNoSymlinks(path)
  if (existsSync(path) && !lstatSync(path).isFile()) {
    throw new HunterError('E_INVALID_INPUT', 'Catalog output is not a regular file', path)
  }

  const existing = existsSync(path) ? readJsonBounded(path) : {}
  if (!isRecord(existing)) {
    throw new HunterError('E_JSON_INVALID', 'Locale catalog must be a JSON object', path)
  }
  const flat = new Map<string, unknown>()
  flatten(existing, '', flat)

  const unsupported = parsed.diagnostics.filter(
    (diagnostic) =>
      diagnostic.severity === 'error' && diagnostic.code === 'E_UNSUPPORTED_TRANSFORM',
  )
  const unsupportedExact = new Set(
    unsupported
      .filter((diagnostic) => diagnostic.columnNumber !== undefined)
      .map(
        (diagnostic) =>
          `${diagnostic.filePath}:${diagnostic.lineNumber}:${diagnostic.columnNumber}`,
      ),
  )
  const unsupportedByLine = new Set(
    unsupported.map((diagnostic) => `${diagnostic.filePath}:${diagnostic.lineNumber}`),
  )

  const collisions: string[] = []
  const differing: string[] = []
  const addedKeys = new Set<string>()
  let added = 0
  let preserved = 0
  for (const finding of parsed.findings) {
    if (finding.skip === true) continue
    if (
      unsupportedExact.has(`${finding.filePath}:${finding.lineNumber}:${finding.columnNumber}`) ||
      unsupportedByLine.has(`${finding.filePath}:${finding.lineNumber}`)
    )
      continue
    const key = finding.suggestedKey
    const message = options.messages?.get(key)
    if (flat.has(key)) {
      if (message !== undefined && !addedKeys.has(key) && flat.get(key) !== message)
        differing.push(key)
      preserved += 1
      continue
    }
    if (hasNonObjectPrefix(flat, key)) {
      collisions.push(key)
      continue
    }
    flat.set(key, message ?? '')
    addedKeys.add(key)
    added += 1
  }

  const merged: Record<string, unknown> = {}
  for (const [key, value] of flat) assign(merged, key, value)
  atomicWriteFile(path, `${JSON.stringify(merged, null, 2)}\n`, 0o644)

  return { path, added, preserved, collisions, differing, total: flat.size }
}

export function generateCatalogFromFile(
  reportPath: string,
  options: CatalogOptions,
): CatalogResult {
  return generateCatalog(parseExtractionReport(readJsonBounded(reportPath)), options)
}

function detectLocalePath(base: string, locale: string): string {
  for (const candidate of localeCandidates(locale)) {
    const full = join(base, candidate)
    if (existsSync(full) && lstatSync(full).isFile()) return full
  }
  return join(base, `locales/${locale}.json`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function flatten(value: Record<string, unknown>, prefix: string, out: Map<string, unknown>): void {
  for (const [key, child] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (isRecord(child)) flatten(child, path, out)
    else out.set(path, child)
  }
}

function hasNonObjectPrefix(flat: Map<string, unknown>, key: string): boolean {
  const parts = key.split('.')
  for (let index = 1; index < parts.length; index += 1) {
    if (flat.has(parts.slice(0, index).join('.'))) return true
  }
  return false
}

function assign(target: Record<string, unknown>, key: string, value: unknown): void {
  const parts = key.split('.')
  let current = target
  for (let index = 0; index < parts.length - 1; index += 1) {
    const part = parts[index]!
    if (!isRecord(current[part])) current[part] = {}
    current = current[part] as Record<string, unknown>
  }
  current[parts.at(-1)!] = value
}
