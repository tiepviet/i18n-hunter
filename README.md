# i18n-hunter

> AST-based hardcoded-string detection and transactional migration of existing Vue apps to `vue-i18n`. React scanning is supported; React transforms are experimental.

[![npm version](https://img.shields.io/npm/v/i18n-hunter)](https://www.npmjs.com/package/i18n-hunter)
[![Node](https://img.shields.io/badge/node-%3E%3D20.19-brightgreen)](https://nodejs.org)

## Current release

`0.2.x` is a safety-focused pre-1.0 release. Reports use schema version 2 and legacy `0.1.x` reports must be regenerated before they can be applied.

The tool deliberately fails closed when it cannot prove that a source path, key, report, transformation, backup, or rollback is safe.

## Features

- Vue SFC and React/JSX AST extraction with exact UTF-16 source ranges
- Existing i18n calls and technical strings are excluded
- Collision-resistant keys; readable in `migrate`, opaque by default in `scan` reports
- Canonical JSON reports; Markdown is derived from the same findings
- Source values are redacted by default
- Framework-aware `useI18n` / `useTranslation` injection for supported components
- Pre-apply source hash and slice verification
- Generated React/Vue source is reparsed or compiled before writing
- Recoverable, locked multi-file transactions with immutable backups
- Transaction-chain rollback and fail-closed cleanup
- Strict Node.js 20.19+ package with optional Vue compiler peers

## Installation

```bash
npm install --save-dev i18n-hunter
```

React parsing works without additional packages. Vue scanning requires the optional compiler peers:

```bash
npm install --save-dev @vue/compiler-sfc @vue/compiler-dom
```

The target project must already use `vue-i18n` or `react-i18next` if the generated code should run. Source transformation and locale-catalog extension are separate, opt-in steps. `migrate` fills the catalog with your source text; `catalog` writes empty placeholders. Translations are never inferred.

## Workflow

```bash
# 1. Scan src (default). Reports redact extracted values by default.
npx i18n-hunter scan

# Include source values when local review requires them.
npx i18n-hunter scan --include-values

# Opt in to readable, value-derived key segments as well.
npx i18n-hunter scan --include-values --readable-keys

# 2. Review findings with source values, even from redacted reports.
npx i18n-hunter review --report ./i18n-reports/<report>.json

# 3. Edit suggestedKey values in the v2 JSON report, or set "skip": true
#    on any finding that should stay untouched.

# 4. Preview the exact transformation.
npx i18n-hunter apply --report ./i18n-reports/<report>.json --dry-run

# 5. Commit the reviewed transformation. Add --allow-partial to apply
#    transformable findings while leaving unsupported scopes untouched.
npx i18n-hunter apply --report ./i18n-reports/<report>.json --allow-partial

# 6. Create/extend the locale catalog with the reviewed keys.
npx i18n-hunter catalog --report ./i18n-reports/<report>.json

# 7. Restore the full active transaction chain if needed.
npx i18n-hunter rollback

# 8. Remove rolled-back managed transaction state.
npx i18n-hunter clean --yes

# One-step alternative for a first pass: scan + partial apply + catalog.
# Vue files only; add --experimental-react to include React/JS/TS sources.
npx i18n-hunter migrate
```

## Commands

### `scan`

```bash
i18n-hunter scan [options]
```

Key options:

| Option                              | Description                          | Default              |
| ----------------------------------- | ------------------------------------ | -------------------- |
| `--base <dir>`                      | Project root                         | Current directory    |
| `--path <path>`                     | File/directory to scan; repeatable   | `src`                |
| `--paths <a,b>`                     | Comma-separated compatibility alias  | —                    |
| `--exclude <a,b>`                   | Extra ignore patterns; repeatable    | —                    |
| `--output <dir>`                    | Report directory                     | `i18n-reports`       |
| `--filename <name>`                 | Report basename                      | Timestamp-based name |
| `--format <json\|md\|json,md>`      | Report formats                       | `json,md`            |
| `--include-values`                  | Include source text in reports       | Redacted             |
| `--redact-values`                   | Explicitly select the safe default   | Redacted             |
| `--readable-keys`                   | Opt in to value-derived key names    | Opaque keys          |
| `--state-dir <dir>`                 | Managed state dir excluded from scan | —                    |
| `--fail-on <error\|warning\|never>` | Partial-scan exit policy             | `error`              |
| `--max-file-size <bytes>`           | Per-file limit                       | 2 MB                 |
| `--max-files <count>`               | File-count limit                     | 10,000               |
| `--max-total-bytes <bytes>`         | Total source limit                   | 100 MB               |
| `--max-findings <count>`            | Finding limit                        | 10,000               |
| `--max-depth <count>`               | Discovery depth limit                | 50                   |

Tests, dependency output, generated output, reports, and transaction state are excluded by default. Symlinks are rejected. Pass the same `--state-dir` to `scan` as to `apply`/`rollback`/`clean` when using a custom state directory; otherwise the custom directory will be scanned as source.

Reports use opaque random keys by default, so two identical scans produce different `suggestedKey` values and timestamps. Use `--readable-keys` for stable value-derived keys when diffing reports in CI. `exportReport` never overwrites: colliding basenames suffix `-1…-100`.

One unsupported finding makes the report `complete:false`. Strict `apply` refuses the whole batch; `apply --allow-partial` transforms the supported findings and skips the unsupported ones (each reported as a warning). Findings marked `"skip": true` are always left untouched.

### Configuration file

`i18n-hunter.config.json` (or `.i18n-hunter.json`) in the project root can set `scanPaths`, `includePatterns`, `excludePatterns`, `limits`, `includeValues`, `readableKeys`, `stateDir`, `userAttributes`, `userVariables`, `translationModulesExtra`, and `translationHooksExtra`. CLI flags override file values; `--exclude` and `--path` accumulate. Unknown keys are rejected.

### `apply`

```bash
i18n-hunter apply --report <report.json> [--base <dir>] [--state-dir <dir>] [--dry-run] [--allow-partial]
```

Apply performs all validation and compilation before creating a transaction. Backups are stored under `.i18n-hunter/` by default; no adjacent `.bak` files are created.

If the source changed after scanning, apply rejects the report. If a later file write fails, files already written are restored automatically.

### `sync`

```bash
i18n-hunter sync --report <report.json> [--output <report.md>]
```

Markdown is deterministically derived from the canonical `findings` array. Summary and category data are never accepted as a second source of truth.

### `review`

```bash
i18n-hunter review --report <report.json> [--base <dir>]
```

Prints `file:line:col [category/context] value -> suggestedKey` for every finding. The value is read from local source when the report is redacted, so reviews stay usable without weakening redaction.

### `catalog`

```bash
i18n-hunter catalog --report <report.json> [--base <dir>] [--output <file>] [--locale <en>]
```

Creates or extends a locale JSON (existing `locales/<locale>.json`, `src/locales/...`, `public/locales/<locale>/translation.json`, or a new file). Existing translations are preserved; new keys get `""`. Conflicting key paths are reported as `E_CATALOG_COLLISION`. Skipped findings are excluded.

### `migrate`

```bash
i18n-hunter migrate [--base <dir>] [--path <path>] [--exclude <a,b>] [--locale <en>] [--dry-run]
```

One-step scan → partial apply → catalog. Intended for a first mechanical pass; review the resulting report and catalog before committing.

Keys are readable (`src.btn.save_changes`) and the catalog is filled with the source text, in the message syntax of `react-i18next` or `vue-i18n`. `--locale` is the language your source text is written in. Load the catalog in your i18n setup, or the app shows keys instead of text.

- Text without Latin letters or digits, such as Japanese, still gets a hashed key.
- The report leaves out source values, but readable keys reveal part of the text. Set `"readableKeys": false` in the config file for opaque keys.
- If the catalog already holds different text under a key, that text is kept and a warning names the key.

### `rollback`

```bash
i18n-hunter rollback [--base <dir>] [--state-dir <dir>]
```

Rollback validates the full chain, backup hashes, project identity, and current source hashes before restoring any file. It refuses to overwrite edits made after apply.

### `clean`

```bash
i18n-hunter clean --yes [--base <dir>] [--state-dir <dir>]
```

Clean removes only owned, rolled-back transaction records, plus any manifest-less transaction residue left by an interrupted commit. Transactions that are applied, rolling back, or failed require a manual `rollback` first; there is intentionally no force-delete mode.

The state directory is never treated as source: `scan` excludes it and `apply` rejects any report that targets a path inside it, whatever the directory is named.

## Supported transformations

### Vue

- Static and bound user-facing attributes (case-insensitive), including `alt`, `content`, `label`, `placeholder`, `title`, `tooltip`, and `aria-description`, `aria-label`, `aria-placeholder`, `aria-valuetext`. ID-reference attributes such as `aria-describedby` and `aria-labelledby` are intentionally not translated.
- `v-text` literal expressions and string or template literals in `{{ }}` interpolations and user-facing bindings
- Sentences with interpolations, as one message: `Hello {{ user.name }}, welcome` becomes `$t('key', [user.name])` with `Hello {0}, welcome` in the catalog. A sentence stays in separate parts when an interpolation holds text of its own, is already translated, or may be a ref inside a plain object (`counter.count` from `useCounter()`), which `$t` cannot unwrap
- Template text nodes
- String and interpolated template literals in `<script setup>`
- Notifications from Element Plus (`ElMessage`, `ElMessageBox`, `ElNotification`), Ant Design Vue (`message`, `notification`, `Modal`), and Naive UI (`useMessage`, `useDialog`, `useNotification`), including renamed imports
- Text assigned to user-facing refs and state: `error.value = 'Could not save'`, `state.errorMessage = '…'`, `const title = ref('Order list')`. Other names, and values that may be logic, are reported instead
- Literals that are arguments of a call inside `{{ }}` (for example `t('…')`) are intentionally not extracted: the only available template transform replaces the literal with `$t(...)`, which would corrupt the existing call. Handle those manually.
- Pug/Jade and external-block templates are rejected with an error diagnostic, not silently misparsed

### React

- JSX text and user-facing string attributes
- String literals in JSX expression containers (`<div>{'Hi'}</div>`)
- String and interpolated template literals in function components
- Multiple function components in one file, including `export function/const` and `memo`/`forwardRef`/`observer` wrappers (direct and `export const X = memo(…)` forms)
- Bare `toast('msg')` notifications, `useState('...')` initials, and user-facing parameter/destructuring defaults
- `use client` directives, shebangs, and license headers are preserved
- `React.useTranslation()` namespaced hooks are recognized

Class components, plain utility modules, React render functions outside a component scope, and Vue Options API script strings are reported as unsupported rather than transformed with an unsafe hook. Strict `apply` lists every unsupported finding (`file:line (transform)`); `apply --allow-partial` transforms the rest. Vue Options API template-only findings do not require a script binding and are transformable.

Only strings in a rendered position are extracted. Comparison operands, member keys, conditions, and arguments of unknown functions are never translated. Returned strings and `useState` arguments that may be logic (`'asc'`, `'idle'`) stay unchanged and are listed as informational diagnostics.

React, JS, and TS sources are scanned but transformed only with `--experimental-react`; without it, `apply` refuses reports that contain them (or skips them with `--allow-partial`) and `migrate` ignores those files. Source files must be valid UTF-8.

Custom component props and variables are recognized by convention (names ending in `-label`, `-title`, `-text`, `-message`, `-description`, `-placeholder`, `-tooltip`, `-hint`, or their camelCase equivalents); ID/reference-like names are excluded. Additional names and i18n modules/hooks can be configured in `i18n-hunter.config.json`.

## Privacy

Reports contain source paths, ranges, structural hashes, categories, and suggested keys. Extracted values, value digests, and readable value-derived key segments are omitted by default. `--readable-keys` opts in to human-readable key segments, and `--include-values` opts in to source text and its digest. Use either only when required and treat those reports as sensitive source code.

Backups contain complete source files. Keep the state directory on encrypted local storage and do not commit it. The tool writes a project-ownership marker and refuses to claim or clean a non-empty unowned directory.

## Exit codes

|  Code | Meaning                                                                        |
| ----: | ------------------------------------------------------------------------------ |
|   `0` | Completed according to the selected failure policy                             |
|   `1` | Invalid input, unsafe operation, parse/compile failure, or transaction failure |
|   `2` | Scan completed with error diagnostics or hit a failure threshold               |
| `130` | Interrupted by the host environment                                            |

## Library API

```ts
import {
  scanForHardcodedStrings,
  applyReport,
  rollbackTransactions,
  cleanTransactions,
  parseExtractionReport,
} from 'i18n-hunter'

const report = await scanForHardcodedStrings({}, process.cwd())
console.log(report.summary)
```

The public scanner is asynchronous because Vue compiler peers are loaded only when needed.

## Security and architecture

- [Architecture](docs/architecture.md)
- [Report schema](docs/report-schema.md)
- [Security model](docs/security-model.md)
- [Roadmap](docs/roadmap.md)
- [TDD evidence](docs/tdd-evidence.md)
- [Changelog](CHANGELOG.md)

## Development

```bash
npm ci
npm run verify
```

`verify` runs formatting, lint, type checking, coverage, real CLI smoke tests, a clean packed-package install without Vue peers, Vue-peer verification, and dependency auditing.

## License

MIT
