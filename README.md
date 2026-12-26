# i18n-hunter

> Move an existing Vue app to `vue-i18n`: find hardcoded text, replace it with translation calls, and roll back if needed.

[![npm version](https://img.shields.io/npm/v/i18n-hunter)](https://www.npmjs.com/package/i18n-hunter)
[![Node](https://img.shields.io/badge/node-%3E%3D20.19-brightgreen)](https://nodejs.org)

```diff
 <script setup>
+import { useI18n } from 'vue-i18n'
+const { t } = useI18n()
-const save = () => ElMessage.success('Changes saved')
+const save = () => ElMessage.success(t('src.profile.notify.changes_saved'))
 </script>

 <template>
-  <h1>Hello {{ user.name }}, welcome back</h1>
+  <h1>{{ $t('src.profile.lbl.hello_user_name_welcome_back', [user.name]) }}</h1>
-  <input placeholder="Search orders" />
+  <input :placeholder="$t('src.profile.lbl.search_orders')" />
 </template>
```

The source text goes into `locales/en.json`, ready for translators.

## Quick start

Set up [`vue-i18n`](https://vue-i18n.intlify.dev/) (or `@nuxtjs/i18n`) in your app first, and commit your work. Other libraries, such as `i18next-vue`, are not supported; `migrate` and `apply` warn when `package.json` does not list `vue-i18n` or `@nuxtjs/i18n`. Then:

```bash
npm install --save-dev i18n-hunter @vue/compiler-sfc @vue/compiler-dom

npx i18n-hunter migrate --dry-run   # check the project and write a report; no source file changes
npx i18n-hunter migrate             # change .vue files and fill locales/en.json
npx i18n-hunter rollback            # undo the changes to .vue files
```

`migrate` scans `src`. For Nuxt 4 use `--path app`. Use `--locale` if your source text is not English. Load the catalog in your i18n setup, or the app shows keys instead of text.

To review each string and choose keys yourself, use `scan`, `review`, and `apply`: see the [command reference](docs/commands.md).

## Accuracy

On five open-source Vue and Nuxt projects, it found 94% of the 6,848 strings we counted in `.vue` files, from 76% in a chart-heavy dashboard to 98% in a Nuxt UI app. In a random sample of 500 findings, 1 was not text. See [how this was measured](docs/accuracy.md).

Review the result before you commit. The tool prefers to leave a string alone when it may be program logic.

## What it handles

| Code                                                                      | Result                            |
| ------------------------------------------------------------------------- | --------------------------------- |
| Templates: text, attributes, component props, `{{ }}`, `v-text`, tooltips | Rewritten                         |
| `<script setup>`: labels, messages, notifications, validation rules       | Rewritten                         |
| Options API scripts, `.ts` and `.js` files                                | Reported by `scan`, not rewritten |
| Pug templates, external template or script blocks                         | Rejected with an error            |

Details and exceptions: [supported code](docs/supported-code.md).

## Safety

- Every changed file is compiled before anything is written.
- Files are written as one transaction with backups. If a write fails, the files already written are restored.
- `rollback` refuses to overwrite edits you made after the migration.
- Everything runs locally. Reports leave out your source text unless you ask for it with `--include-values`; readable keys reveal part of it.

Backups in `.i18n-hunter/` contain full source files. Do not commit that directory.

## Configuration

Optional `i18n-hunter.config.json` in the project root:

```json
{
  "scanPaths": ["app"],
  "excludePatterns": ["**/legacy/**"],
  "userAttributes": ["empty-state"],
  "userVariables": ["statusLine"]
}
```

`userAttributes` and `userVariables` add prop and variable names that hold text in your project. [All options](docs/commands.md#configuration-file).

## Library API

```ts
import { scanForHardcodedStrings } from 'i18n-hunter'

const report = await scanForHardcodedStrings({}, process.cwd())
console.log(report.summary)
```

## More

[Commands](docs/commands.md) · [Supported code](docs/supported-code.md) · [Accuracy](docs/accuracy.md) · [Architecture](docs/architecture.md) · [Report format](docs/report-schema.md) · [Security model](docs/security-model.md) · [Roadmap](docs/roadmap.md) · [Changelog](CHANGELOG.md)

To work on the tool, run `npm ci` and `npm run verify`.

## License

MIT
