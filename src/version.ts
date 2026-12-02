declare const __PACKAGE_VERSION__: string | undefined

// Fallback when the tsup `define` for __PACKAGE_VERSION__ is unavailable
// (e.g. vitest, tsx). Kept in sync with package.json by version-sync.test.ts;
// see docs/security-model.md ("Release security").
export const FALLBACK_VERSION = '0.2.0'

export function packageVersion(): string {
  return typeof __PACKAGE_VERSION__ === 'string' ? __PACKAGE_VERSION__ : FALLBACK_VERSION
}
