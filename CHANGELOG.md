# Changelog

## 0.3.1 - Unreleased

### Added

- `migrate` and `apply` warn when `package.json` lists neither `vue-i18n` nor `@nuxtjs/i18n`, because the generated code does not work with other i18n libraries.

### Changed

- `migrate` and `apply` show the file and line of each diagnostic, as `scan` does.

## 0.3.0 - 2026-12-26

### Added

- Text in component props (`description`, `text`, `header`, `hint`, and others), bound arrays and objects, `v-tooltip` and `v-popover`, table `header` keys, `alt` keys, quoted attribute keys, conditional labels, and `h()` children.
- Validation messages for Zod, Yup, Valibot, rule functions, and `callback(new Error('…'))`.
- Notification helpers named by convention, such as `showError('…')` and `$modal.msgSuccess('…')`.
- [Accuracy numbers](docs/accuracy.md) from five open-source projects.

### Changed

- Values without letters, text inside `<code>`, `<kbd>`, and icon tags, and existing translation keys are no longer extracted.
- Informational diagnostics are limited to positions that hold text, and include the line.
- `migrate` now writes readable keys and fills the catalog with the source text instead of empty strings. Set `"readableKeys": false` in the config file to keep opaque keys.
- `migrate` picks a new key when the catalog already holds different text under the suggested one, or text on its path, so the interface keeps its wording.
- Vue text with interpolations is extracted as one sentence, and template literals and `+` concatenation in Vue bindings are translated.
- Element Plus, Ant Design Vue, and Naive UI notifications, and text assigned to user-facing refs and state, are recognized in `<script setup>`.
- Reports with Vue template findings made by an earlier build may need a new `scan` before `apply`.

### Fixed

- Props and options that name a data field (`item-title="state"`, `{ children: 'children', label: 'name' }`), icon names, CSS class lists, and bare markup are no longer translated.
- Source directories named `build`, `coverage`, `out`, or `target` below `src` are scanned instead of being skipped silently.
- An empty `.vue` file no longer stops `migrate` for the whole project.
- `error.message.includes('…')` and similar string checks are no longer translated as notifications.
- Vue text keeps `&nbsp;` at its edges, line breaks in `<pre>`, and the space that separates it from a neighbouring inline element.
- `đ` becomes `d` in readable keys (`dang_nhap`, not `ang_nhap`).
- Template literals in Vue now generate `t('key', [name])`. The previous `{ 0: name }` form rendered blank in `vue-i18n`.
- Comparison operands, member keys, conditions, class templates, notification options, and arguments of unknown functions are no longer translated. Ambiguous returned strings are reported instead.
- Vue `v-pre` subtrees are left alone.
- Generated code never calls `t` where it is shadowed, not yet declared, or out of scope (Vue compiler macros).
- Bound Vue attributes keep valid quoting (`:title='ok ? "Yes" : "No"'`, `:title="'a = b'"`).
- `catalog` extends the existing file in place: translation groups, dotted keys, flat catalogs, and empty objects survive, and a key that names an existing group is reported as a collision. `__proto__` keys cannot pollute `Object.prototype`.
- Files that are not valid UTF-8 are rejected with `E_ENCODING` instead of being rewritten with replacement characters.
- `<script setup lang="tsx">` blocks that contain JSX no longer make `migrate` fail.
- More than 1,000 informational diagnostics no longer mark a scan as failed.

### Breaking

- The package now supports Vue projects only. `.tsx` and `.jsx` files are no longer scanned, and only `.vue` files are rewritten. `scan` still reports strings in `.ts` and `.js` files; `apply --allow-partial` skips them and `migrate` ignores them.
- This version cannot restore `.tsx` or `.jsx` files. If an earlier version changed any, use that version to roll back, or delete `.i18n-hunter/` to keep the changes.
- The library API exports `parseScriptSource()` for standalone scripts. `isJsxSourcePath()` and the parsers for other frameworks were removed.

## 0.2.0 - 2026-12-03

### Security

- Enforced runtime report and manifest validation.
- Rejected traversal, symlinks, stale source hashes, invalid keys, and overlapping edits.
- Added locked, hash-verified, recoverable transaction storage.
- Added generated-source parse and compile gates.
- Added fresh-AST verification of report structure, redacted reports without value digests, opaque default keys, and strict diagnostic path handling.
- Added project-owned, symlink-denied state directories, stale-lock recovery, parent-backup validation, idempotent rollback progress, and non-forced cleanup.
- Hardened npm publication against fork-controlled and stale `workflow_run` events.

### Correctness

- Replaced the custom glob implementation and fixed default discovery.
- Rewrote extraction around exact AST ranges.
- Skipped existing i18n calls and technical values.
- Added component-aware script-setup injection.
- Made report findings canonical and fixed Markdown synchronization.
- Corrected aliased i18n hook imports, technical template-literal filtering, and technical/dynamic Vue bound attributes.
- Fixed edit application to apply every planned edit right-to-left against the original source. Sibling component edits previously corrupted each other's offsets.
- Preserved CRLF line endings in injected code.
- `clean` now removes a manifest-less transaction residue instead of wedging every state command.
- Vue interpolations containing existing translation calls are no longer rewritten into nested `$t($t(...))` calls.
- Technical values (URLs, paths, mailto links) are now excluded from attributes and template text nodes; dotted translation keys are no longer misclassified as technical.
- Aliased translation-hook bindings and nested notification receivers are recognized; computed technical callees are excluded.
- Public Vue helpers now surface parse errors as bounded `HunterError`s.
- Reports accept `"skip": true` on a finding, leaving it untouched while keeping AST verification complete.
- `apply --allow-partial` transforms supported findings and skips unsupported scopes instead of refusing the whole batch.
- Attribute/variable recognition now follows naming conventions (custom props/hooks) and can be extended from the project config.

### Operations

- Made Vue compiler peers genuinely optional and lazy.
- Added strict CLI parsing, command-specific help, and documented exit codes.
- Added real filesystem, CLI subprocess, and packed-package smoke tests.
- Added lint, formatting, type, coverage, package, and audit release gates.
- Scan output now reports throughput and skipped-file counts; `npm run benchmark` provides 1k/10k/100k fixtures.
- Bumped `zod` to 4.6.7 so the production audit release gate passes.
- Same-host locks older than 24 hours are recoverable after PID reuse; lock files are read with bounded JSON reads.
- SIGINT/SIGTERM now cooperatively cancel at safe checkpoints (scan files, preflight, each apply write, each rollback restore, clean) and exit 130 instead of finishing the operation.
- Scan `--output` and `sync --output` reject symlinked paths; sync output must be a `.md` path.
- Rollback now warns on stderr that restored files are mode-sanitized to `0o644`.
- Upgraded development tooling (eslint, typescript-eslint, vitest, coverage) so the full-tree npm audit is clean.
- Added `review`, `catalog`, and one-step `migrate` commands; catalogs preserve existing translations and report key collisions.
- Added `i18n-hunter.config.json` support and `--exclude` for scan; CLI flags override and accumulate.
- CI now runs quality, a Node matrix, Linux example builds, and a minimal Windows CLI smoke; the full cross-OS test matrix and automatic publish workflow were removed. Release is manual.
- `dev`/`ino` identity checks are skipped when the filesystem cannot provide comparable values; the post-open `lstat` re-check remains authoritative.
- Pinned GitHub Actions to the latest releases (`checkout` v7.0.1, `setup-node` v7.2.0).

### Breaking

- Reports now use schema version 2 and `findings`.
- `scanForHardcodedStrings()`, `parseVueComponent()`, and `extractTemplateStrings()` are asynchronous.
- Suggested keys are opaque by default; use `readableKeys` / `--readable-keys` to opt in.
- `clean` has no force-delete mode and only removes owned rolled-back records.
- `readFile()` was removed from the public API; use bounded reads instead. `findFiles()` and `getAllFiles()` now return the full discovery result (files, diagnostics, limits, `complete`) so unsafe entries cannot be silently dropped.
- Redacted reports no longer carry a value digest, and `valueSalt` was removed from the report schema.
- Adjacent `.i18n-hunter.bak` files were replaced by managed transaction state.
- Node.js 20.19 or newer is required.
- Version 0.1 reports must be regenerated.
- Public Vue helpers `parseVueComponent()` and `extractTemplateStrings()` now throw a bounded `HunterError` on parse failure instead of returning `null` or silently empty results.
