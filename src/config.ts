import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { defaultExcludePatterns, defaultIncludePatterns } from './discovery.js'
import { HunterError } from './errors.js'
import { defaultScanLimits } from './limits.js'
import { readJsonBounded } from './safe-json.js'
import type { ScannerConfig, ScanLimits } from './types.js'

export const configFileNames = ['i18n-hunter.config.json', '.i18n-hunter.json'] as const

export const defaultScannerConfig: Readonly<ScannerConfig> = Object.freeze({
  scanPaths: ['src'],
  includePatterns: [...defaultIncludePatterns],
  excludePatterns: [...defaultExcludePatterns],
  limits: { ...defaultScanLimits },
  includeValues: false,
  readableKeys: false,
})

export function createScannerConfig(overrides: Partial<ScannerConfig> = {}): ScannerConfig {
  return {
    scanPaths: [...(overrides.scanPaths ?? defaultScannerConfig.scanPaths)],
    includePatterns: [...(overrides.includePatterns ?? defaultScannerConfig.includePatterns)],
    excludePatterns: [...(overrides.excludePatterns ?? defaultScannerConfig.excludePatterns)],
    limits: {
      ...defaultScannerConfig.limits,
      ...Object.fromEntries(
        Object.entries(overrides.limits ?? {}).filter(([, value]) => value !== undefined),
      ),
    },
    includeValues: overrides.includeValues ?? defaultScannerConfig.includeValues,
    readableKeys: overrides.readableKeys ?? defaultScannerConfig.readableKeys,
    stateDir: overrides.stateDir,
    interrupted: overrides.interrupted,
    userAttributes: overrides.userAttributes,
    userVariables: overrides.userVariables,
    translationModulesExtra: overrides.translationModulesExtra,
    translationHooksExtra: overrides.translationHooksExtra,
  }
}

const stringArrayKeys = [
  'scanPaths',
  'includePatterns',
  'excludePatterns',
  'userAttributes',
  'userVariables',
  'translationModulesExtra',
  'translationHooksExtra',
] as const
const booleanKeys = ['includeValues', 'readableKeys'] as const
const knownKeys = new Set<string>([...stringArrayKeys, ...booleanKeys, 'limits', 'stateDir'])

/** Read the first project config file found. Unknown keys are rejected as typos. */
export function loadScannerConfigFile(basePath: string): Partial<ScannerConfig> {
  const root = resolve(basePath)
  for (const name of configFileNames) {
    const path = join(root, name)
    if (!existsSync(path)) continue
    const raw = readJsonBounded(path)
    return parseConfigFile(raw, name)
  }
  return {}
}

function parseConfigFile(raw: unknown, name: string): Partial<ScannerConfig> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new HunterError('E_INVALID_INPUT', `${name} must contain a JSON object`)
  }
  const value = raw as Record<string, unknown>
  for (const key of Object.keys(value)) {
    if (!knownKeys.has(key))
      throw new HunterError('E_INVALID_INPUT', `Unknown key in ${name}: ${key}`)
  }
  const config: Partial<ScannerConfig> = {}
  for (const key of stringArrayKeys) {
    const item = value[key]
    if (item === undefined) continue
    if (!Array.isArray(item) || item.some((entry) => typeof entry !== 'string' || !entry))
      throw new HunterError('E_INVALID_INPUT', `${name}: ${key} must be a string array`)
    config[key] = item as string[]
  }
  for (const key of booleanKeys) {
    const item = value[key]
    if (item === undefined) continue
    if (typeof item !== 'boolean')
      throw new HunterError('E_INVALID_INPUT', `${name}: ${key} must be a boolean`)
    config[key] = item
  }
  if (typeof value.stateDir === 'string') config.stateDir = value.stateDir
  if (value.limits !== undefined) {
    if (typeof value.limits !== 'object' || value.limits === null || Array.isArray(value.limits)) {
      throw new HunterError('E_INVALID_INPUT', `${name}: limits must be an object`)
    }
    const limits: Partial<ScanLimits> = {}
    for (const [key, item] of Object.entries(value.limits)) {
      if (!(key in defaultScanLimits) || typeof item !== 'number' || !Number.isSafeInteger(item)) {
        throw new HunterError('E_INVALID_INPUT', `${name}: invalid limit ${key}`)
      }
      limits[key as keyof ScanLimits] = item
    }
    config.limits = limits
  }
  return config
}
