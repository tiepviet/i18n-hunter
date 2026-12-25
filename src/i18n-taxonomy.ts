import type { FindingCategory } from './types.js'

/**
 * Single source of truth for user-facing string classification.
 * The Vue template parser and the Babel script extractor must agree, otherwise
 * identical strings are categorized/filtered differently per block.
 *
 * Only kebab-case user-facing attrs are extracted: custom camelCase props
 * (e.g. `myProp` normalized to `my-prop`) are intentionally not extracted.
 * The report schema accepts `attribute:myProp` for forward-compat with
 * hand-written reports, not as scanner output.
 */
export const userFacingAttributes = new Set([
  'alt',
  'aria-description',
  'aria-label',
  'aria-placeholder',
  'aria-valuetext',
  'content',
  'label',
  'placeholder',
  'title',
  'tooltip',
])

/** Props that show text on a component but mean something else, or nothing, on a native element. */
const componentTextAttributes = new Set([
  'caption',
  'description',
  'header',
  'heading',
  'help',
  'hint',
  'message',
  'sub-title',
  'subtitle',
  'text',
])

/** Also used for positions, classes, and field names: `caption="top"`, `text="sm gray"`. */
export const looseTextAttributes = new Set(['caption', 'header', 'text'])

export const userFacingVariableNames = new Set([
  'alert',
  'alt',
  'caption',
  'description',
  'detail',
  'emptyText',
  'error',
  'errorText',
  'heading',
  'hint',
  'label',
  'message',
  'placeholder',
  'subtitle',
  'text',
  'title',
  'tooltip',
  'warning',
])

export const notificationCallees = new Set([
  'toast',
  'notify',
  'notification',
  'alert',
  'message',
  'elmessage',
  'elmessagebox',
  'elnotification',
])

/** Methods that show text. `error.message.includes('…')` is string logic, not a notification. */
export const notificationMethods = new Set([
  'add',
  'alert',
  'confirm',
  'create',
  'error',
  'info',
  'loading',
  'open',
  'promise',
  'prompt',
  'show',
  'success',
  'warn',
  'warning',
])

/** Vue UI libraries whose notification APIs may be imported under another name. */
export const notificationModules = new Set(['element-plus', 'ant-design-vue', 'naive-ui'])
export const notificationImports = new Set([
  'ElMessage',
  'ElMessageBox',
  'ElNotification',
  'Modal',
  'message',
  'notification',
])
export const notificationHooks = new Set(['useDialog', 'useMessage', 'useNotification'])

/** Notification option keys that hold text, on top of the user-facing variable names. */
export const notificationTextKeys = new Set(['content', 'loading', 'success'])

/** Project helpers that show their argument: `showError('…')`, `$modal.msgSuccess('…')`. */
const notifierName =
  /^(?:(?:show|display|push|open|trigger|send)(?:Toast|Snackbar|Notification|Alert)|(?:show|display)(?:Error|Success|Warning|Info|Message|Msg|Confirm)|(?:msg|toast|notify|alert|snackbar)(?:Error|Success|Warning|Warn|Info)|snackbar)$/u
const dialogName = /(?:^|\.)\$?(?:modal|dialog)\.(?:alert|confirm|loading|msg|prompt)$/iu
const dialogGlobal = /^(?:\w+\.)*\$(?:confirm|prompt)$|^(?:window\.)?(?:confirm|prompt)$/u

export function isNotifierCallee(name: string): boolean {
  return (
    notifierName.test(name.split('.').at(-1)!) || dialogName.test(name) || dialogGlobal.test(name)
  )
}

export const technicalCallees = new Set([
  'JSON',
  'axios',
  'console',
  'fetch',
  'history',
  'localStorage',
  'querySelector',
  'require',
  'router',
  'sessionStorage',
  'setItem',
  'store',
  'store.setItem',
  'window.location',
])

export const translationModules = new Set([
  'i18next',
  'i18n',
  'vue-i18n',
  '@lingui/core',
  '@lingui/macro',
  'ttag',
])

/** Hooks whose destructured `t`-like bindings are known translation functions. */
export const translationHookNames = new Set(['useTranslation', 'useI18n', 'useLocale'])

/** Property names bound from a translation hook that represent translate functions. */
export const translationBindingKeys = new Set(['t', 'tc', 'te', 'translate'])

const globalTranslationCalls = new Set([
  '$t',
  'i18n.t',
  'i18nT',
  'formatMessage',
  'intl.formatMessage',
])

/**
 * Name-level translation-call test shared by the JS extractor and Vue template
 * extractor. Bare `t`-like names are only excluded when a binding was proven;
 * callers that cannot prove a binding (Vue templates) should treat them as
 * translation calls to fail closed.
 */
export function isTranslationCalleeName(name: string): boolean {
  return (
    globalTranslationCalls.has(name) ||
    translationBindingKeys.has(name) ||
    /(^|\.)(?:t|tc|te|translate)$/u.test(name)
  )
}

/** Name-level technical-call test shared by every extraction path. */
export function isTechnicalCalleeName(name: string): boolean {
  if (technicalCallees.has(name)) return true
  const head = name.split('.')[0]!
  if (technicalCallees.has(head)) return true
  return [...technicalCallees].some((entry) => name === entry || name.startsWith(`${entry}.`))
}

const buttonTagNames = new Set([
  'a',
  'button',
  'el-button',
  'link',
  'nuxt-link',
  'router-link',
  'routerlink',
])

export const buttonTags = buttonTagNames

export const labelTags = new Set([
  'caption',
  'dt',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'label',
  'legend',
  'th',
  'title',
])

export const messageTags = new Set([
  'blockquote',
  'dd',
  'figcaption',
  'li',
  'p',
  'span',
  'summary',
  'td',
])

const errorPattern =
  /\b(error|errors|fail|failed|failure|invalid|incorrect|wrong|forbidden|denied|missing)\b/iu

export function categoryForTag(tag: string | null, value: string): FindingCategory {
  if (!tag) return 'message'
  // Error values take precedence over tag names: `<p>Invalid…</p>` is an error.
  if (errorPattern.test(value)) return 'error'
  const normalized = tag.toLowerCase()
  if (buttonTagNames.has(normalized)) return 'button'
  if (labelTags.has(normalized)) return 'label'
  if (messageTags.has(normalized)) return 'message'
  if (value.length > 30) return 'message'
  return 'label'
}

export function categoryForContext(context: string, value: string): FindingCategory {
  if (context.startsWith('notification:')) return 'notification'
  if (context.startsWith('tag:')) return categoryForTag(context.slice(4), value)
  if (errorPattern.test(value)) return 'error'
  if (context.includes('error')) return 'error'
  if (value.length > 30) return 'message'
  return 'label'
}

/**
 * Normalize an attribute name for taxonomy lookup: camelCase → kebab-case,
 * then lowercase (e.g. `ariaLabel` → `aria-label`, `ARIALABEL` → `aria-label`).
 * Fail-closed: unknown names return lowercased kebab form for exact Set lookup.
 */
export function normalizeAttributeName(name: string): string {
  const kebab = name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()
  if (kebab === 'arialabel') return 'aria-label'
  // All-caps/lowercase `aria*` without a hyphen (`ariadescription`) → `aria-description`.
  if (/^aria[a-z]+$/u.test(kebab) && kebab.length > 4 && !kebab.includes('-')) {
    return `aria-${kebab.slice(4)}`
  }
  return kebab
}

const userFacingAttributeSuffix =
  /-(?:label|title|text|message|description|placeholder|tooltip|error|warning|hint)$/u
const referenceAttributeSuffix = /-(?:id|by|for|href|src|url|class|name|key|value)$/u

/** `item-title="name"` and `optionLabel="name"` name a field of the data; they are not text. */
const fieldNameAttribute = /^(?:item|option|option-group)-(?:label|text|title)$/u

export function isComponentTag(tag: string | null): boolean {
  return tag !== null && /[A-Z-]/u.test(tag)
}

/** Built-in list plus conventional custom-component prop names (`myLabel`, `ariaTitle`). */
export function isUserFacingAttribute(name: string, tag: string | null = null): boolean {
  const normalized = normalizeAttributeName(name)
  if (userFacingAttributes.has(normalized)) return true
  if (fieldNameAttribute.test(normalized)) return false
  if (componentTextAttributes.has(normalized)) return isComponentTag(tag)
  return userFacingAttributeSuffix.test(normalized) && !referenceAttributeSuffix.test(normalized)
}

const userFacingVariableSuffix =
  /(?:Label|Title|Message|Text|Description|Placeholder|Tooltip|Hint|ErrorText|WarningText)$/u

/** Built-in list plus conventional variable names (`buttonLabel`, `errorMessage`). */
export function isUserFacingVariable(name: string): boolean {
  return userFacingVariableNames.has(name) || userFacingVariableSuffix.test(name)
}

/**
 * Process-wide extension from `i18n-hunter.config.json`. This is a local CLI,
 * so mutating the shared sets at startup is simpler than threading config
 * through every parser call.
 */
export function configureTaxonomy(config: {
  userAttributes?: string[]
  userVariables?: string[]
  translationModulesExtra?: string[]
  translationHooksExtra?: string[]
}): void {
  for (const name of config.userAttributes ?? [])
    userFacingAttributes.add(normalizeAttributeName(name))
  for (const name of config.userVariables ?? []) userFacingVariableNames.add(name)
  for (const name of config.translationModulesExtra ?? []) translationModules.add(name)
  for (const name of config.translationHooksExtra ?? []) translationHookNames.add(name)
}

/** Numbers and symbols alone (`$1,839.00`, `1–31`) hold nothing to translate. */
export function isVisibleText(value: string): boolean {
  return /\p{L}/u.test(value)
}

const iconTag = /(?:^|-)icon$|Icon$/u
const codeTags = new Set(['code', 'kbd', 'samp', 'var'])

/** Text directly inside these tags is an icon name or code, not a message. */
export function isLiteralTextTag(tag: string): boolean {
  return iconTag.test(tag) || codeTags.has(tag)
}

const utilityClass =
  /^(?:[a-z-]+:)*-?(?:absolute|animate|bg|block|border|cursor|flex|font|gap|grid|h|hidden|inline|items|justify|leading|m[xytblr]?|max|min|opacity|overflow|p[xytblr]?|relative|ring|rounded|shadow|size|space|text|tracking|transition|w|z)(?:-[^\s]+)?$/u

/** `'bg-warning/10 text-warning'`: at least half of the lowercase tokens are CSS utilities. */
export function isClassList(value: string): boolean {
  const tokens = value.trim().split(/\s+/u)
  if (!/-/u.test(value) || /[^!-~\s]|[A-Z,]/u.test(value)) return false
  return tokens.filter((token) => utilityClass.test(token)).length * 2 >= tokens.length
}

/**
 * Text evidence required where the position alone proves nothing (returned
 * strings, ref values): `'asc'` and `'flex items-center'` are logic,
 * `'Active'` and `'Try again later'` are text.
 */
export function looksLikeProse(value: string): boolean {
  const trimmed = value.trim()
  return (
    /^[A-Z][a-z]+[.!?…]?$/u.test(trimmed) ||
    /^[A-Z].*\s/u.test(trimmed) ||
    /\s.*[.!?…]$/u.test(trimmed) ||
    /[^\p{ASCII}]/u.test(trimmed)
  )
}

const iconName = /^(?:mdi|fa[bsrl]?|icon|lucide|tabler|heroicons|i)[-:][a-z0-9][\w:-]*$/u
/** `settings.about.title`: a key that already goes through i18n somewhere else. */
const translationKey = /^[a-z][\w-]*(?:\.[\w-]+)+$/u

/**
 * Technical values (URLs, data URIs, paths, file references) are never findings.
 * The path-like pattern deliberately requires a `/` or `.` separator so locale
 * codes (`en-US`) and kebab-case words are not filtered as technical.
 */
export function isTechnicalValue(value: string): boolean {
  const trimmed = value.trim()
  // `</div>` or `<br/>`: markup without text of its own.
  if (/^<[a-z/]/iu.test(trimmed) && !isVisibleText(trimmed.replace(/<[a-z/][^>]*(?:>|$)/giu, '')))
    return true
  if (iconName.test(trimmed) || translationKey.test(trimmed)) return true
  if (
    /^(?:https?:\/\/|data:|application\/|text\/|mailto:|\/|\.{0,2}\/|[A-Za-z]:\\)/iu.test(trimmed)
  ) {
    return true
  }
  const pathLike = /^[a-z0-9_.@~+-]+(?:[./\\_-][a-z0-9_.@~+-]+)+$/iu
  if (pathLike.test(trimmed) && /[/\\]/u.test(trimmed)) return true
  return /\.(?:[a-z0-9]{1,8})$/iu.test(trimmed) && pathLike.test(trimmed)
}
