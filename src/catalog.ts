import { existsSync, lstatSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { atomicWriteFile } from './atomic-write.js'
import { HunterError } from './errors.js'
import { assertPathHasNoSymlinks } from './path-policy.js'
import { MAX_KEY_LENGTH } from './key-generator.js'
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
  const { path, existing } = readCatalog(options)
  const flatStyle = isFlatCatalog(existing)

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
    const parts = key.split('.')
    const current = lookup(existing, parts)
    if (current !== undefined && !isRecord(current)) {
      preserved += 1
      continue
    }
    if (current !== undefined || !insert(existing, flatStyle ? [key] : parts, message ?? '')) {
      collisions.push(key)
      continue
    }
    added += 1
  }

  atomicWriteFile(path, `${JSON.stringify(existing, null, 2)}\n`, 0o644)

  return { path, added, preserved, collisions, total: countLeaves(existing) }
}

export function generateCatalogFromFile(
  reportPath: string,
  options: CatalogOptions,
): CatalogResult {
  return generateCatalog(parseExtractionReport(readJsonBounded(reportPath)), options)
}

function readCatalog(options: CatalogOptions): {
  path: string
  existing: Record<string, unknown>
} {
  const base = resolve(options.basePath)
  const path = options.outputPath
    ? resolve(base, options.outputPath)
    : detectLocalePath(base, options.locale ?? 'en')

  assertPathHasNoSymlinks(path)
  if (existsSync(path) && !lstatSync(path).isFile()) {
    throw new HunterError('E_INVALID_INPUT', 'Catalog output is not a regular file', path)
  }

  const existing = existsSync(path) ? readJsonBounded(path) : {}
  if (!isRecord(existing)) {
    throw new HunterError('E_JSON_INVALID', 'Locale catalog must be a JSON object', path)
  }
  return { path, existing }
}

/**
 * New names for suggested keys the catalog already uses for other text, or
 * cannot nest. Using such a key as is would change what the interface shows.
 */
export function resolveKeyConflicts(
  messages: ReadonlyMap<string, string>,
  options: CatalogOptions,
): Map<string, string> {
  const { existing: planned } = readCatalog(options)
  const flatStyle = isFlatCatalog(planned)
  const renamed = new Map<string, string>()
  for (const [key, message] of messages) {
    const [scope, ...rest] = key.slice(0, MAX_KEY_LENGTH - 8).split('.') as [string, ...string[]]
    let candidate = key
    for (let attempt = 2; ; attempt += 1) {
      const parts = candidate.split('.')
      const current = lookup(planned, parts)
      if (current === message) break
      if (current === undefined && insert(planned, flatStyle ? [candidate] : parts, message)) break
      // A taken name needs a new last segment; a text value on the path, a new first one.
      candidate =
        current === undefined
          ? [`${scope}_${attempt}`, ...rest].join('.')
          : [scope, ...rest].join('.') + `_${attempt}`
    }
    if (candidate !== key) renamed.set(key, candidate)
  }
  return renamed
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

/** `{"home.title": "…"}` catalogs keep dotted keys instead of nesting. */
function isFlatCatalog(catalog: Record<string, unknown>): boolean {
  const entries = Object.entries(catalog)
  return (
    entries.some(([key]) => key.includes('.')) && entries.every(([, value]) => !isRecord(value))
  )
}

/** Find a key whether the catalog nests it, keeps it dotted, or mixes both. */
function lookup(node: Record<string, unknown>, parts: string[]): unknown {
  for (let length = parts.length; length > 0; length -= 1) {
    const name = parts.slice(0, length).join('.')
    if (!Object.hasOwn(node, name)) continue
    const child = node[name]
    if (length === parts.length) return child
    const found = isRecord(child) ? lookup(child, parts.slice(length)) : undefined
    if (found !== undefined) return found
  }
  return undefined
}

/** Add a leaf without replacing anything; false when a parent is already a value. */
function insert(target: Record<string, unknown>, parts: string[], value: string): boolean {
  let current = target
  for (const part of parts.slice(0, -1)) {
    if (!Object.hasOwn(current, part)) define(current, part, {})
    const child = current[part]
    if (!isRecord(child)) return false
    current = child
  }
  define(current, parts.at(-1)!, value)
  return true
}

/** Plain assignment to `__proto__` would modify the prototype instead of the catalog. */
function define(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  })
}

function countLeaves(node: Record<string, unknown>): number {
  return Object.values(node).reduce<number>(
    (total, child) => total + (isRecord(child) ? countLeaves(child) : 1),
    0,
  )
}
