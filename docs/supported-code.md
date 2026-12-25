# What is extracted and transformed

- Static and bound user-facing attributes (case-insensitive), including `alt`, `content`, `label`, `placeholder`, `title`, `tooltip`, and `aria-description`, `aria-label`, `aria-placeholder`, `aria-valuetext`. ID-reference attributes such as `aria-describedby` and `aria-labelledby` are intentionally not translated.
- `v-text` literal expressions and string or template literals in `{{ }}` interpolations and user-facing bindings
- Sentences with interpolations, as one message: `Hello {{ user.name }}, welcome` becomes `$t('key', [user.name])` with `Hello {0}, welcome` in the catalog. A sentence stays in separate parts when an interpolation holds text of its own, is already translated, or may be a ref inside a plain object (`counter.count` from `useCounter()`), which `$t` cannot unwrap
- Template text nodes
- String and interpolated template literals in `<script setup>`
- Component text props such as `description`, `text`, `header`, `hint`, `subtitle`; labels inside bound arrays and objects (`:items="[{ label: 'All' }]"`); `v-tooltip` and `v-popover` text
- Validation messages: `z.string().min(8, '…')`, Yup, Valibot, `(v) => !!v || '…'` rules, and `callback(new Error('…'))`
- Text children of `h('div', props, '…')`
- Notification helpers named by convention: `showError('…')`, `$modal.msgSuccess('…')`, `sendNotification('…')`
- Notifications from Element Plus (`ElMessage`, `ElMessageBox`, `ElNotification`), Ant Design Vue (`message`, `notification`, `Modal`), and Naive UI (`useMessage`, `useDialog`, `useNotification`), including renamed imports
- Text assigned to user-facing refs and state: `error.value = 'Could not save'`, `state.errorMessage = '…'`, `const title = ref('Order list')`. Other names, and values that may be logic, are reported instead
- Literals that are arguments of a call inside `{{ }}` (for example `t('…')`) are intentionally not extracted: the only available template transform replaces the literal with `$t(...)`, which would corrupt the existing call. Handle those manually.
- Text inside JSX in `<script setup lang="tsx">` is not extracted; the other strings in the block are
- Pug/Jade and external-block templates are rejected with an error diagnostic, not silently misparsed

Options API script strings and strings in `.ts`/`.js` files are reported as unsupported rather than transformed with an unsafe hook. Strict `apply` lists every unsupported finding (`file:line (transform)`); `apply --allow-partial` transforms the rest. Options API template findings do not require a script binding and are transformable.

Only strings in a rendered position are extracted. Comparison operands, member keys, conditions, and arguments of unknown functions are never translated. Returned strings that may be logic (`'asc'`, `'idle'`) stay unchanged and are listed as informational diagnostics.

These look like text but are left alone:

- Props and options that name a data field: `item-title="state"`, `optionLabel="name"`, `{ children: 'children', label: 'name' }`
- Existing translation keys (`settings.about.title`), icon names, CSS class lists, URLs, and paths
- Text directly inside `<v-icon>`, `<code>`, `<kbd>`, `<samp>`, and `<var>`
- Values without letters, such as `$1,839.00`

Strings in plain constants of `<script setup>` are translated once, when the component is created. Wrap them in `computed()` if the language can change without a reload.

`scan` reads `.vue`, `.ts`, and `.js` files (and their `.mts`/`.cts`/`.mjs`/`.cjs` forms). Only `.vue` files are ever rewritten: `apply --allow-partial` skips the rest and `migrate` ignores them. Source files must be valid UTF-8.

Custom component props and variables are recognized by convention (names ending in `-label`, `-title`, `-text`, `-message`, `-description`, `-placeholder`, `-tooltip`, `-hint`, or their camelCase equivalents); ID/reference-like names are excluded. Additional names and i18n modules/hooks can be configured in `i18n-hunter.config.json`.
