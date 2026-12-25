import type { FindingCategory } from './types.js'

/**
 * Single source of truth for user-facing string classification.
 * Both the Vue template parser and the shared Babel extractor must agree,
 * otherwise identical strings are categorized/filtered differently per framework.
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

export const userFacingVariableNames = new Set([
  'alert',
  'description',
  'detail',
  'emptyText',
  'error',
  'errorText',
  'heading',
  'label',
  'message',
  'placeholder',
  'subtitle',
  'text',
  'title',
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
  'react-i18next',
  'react-intl',
  'vue-i18n',
  'next-intl',
  'next-intl/server',
  '@lingui/core',
  '@lingui/macro',
  '@lingui/react',
  'ttag',
])

/** Hooks whose destructured `t`-like bindings are known translation functions. */
export const translationHookNames = new Set([
  'useTranslation',
  'useI18n',
  'useTranslations',
  'useIntl',
  'useLocale',
])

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
  'navlink',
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
  // Error values take precedence over tag names so `<p>Invalid…</p>` is an
  // error in both Vue and React paths.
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
 * Both Vue (already lowercased) and React (exact case) paths must agree.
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

/** Built-in list plus conventional custom-component prop names (`myLabel`, `ariaTitle`). */
export function isUserFacingAttribute(name: string): boolean {
  const normalized = normalizeAttributeName(name)
  if (userFacingAttributes.has(normalized)) return true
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

export function isVisibleText(value: string): boolean {
  return /[\p{L}\p{N}]/u.test(value)
}

/**
 * Text evidence required where the position alone proves nothing (returned
 * strings, `useState` arguments): `'asc'` and `'flex items-center'` are logic,
 * `'Active'` and `'Try again later'` are text.
 */
export function looksLikeProse(value: string): boolean {
  const trimmed = value.trim()
  return (
    /^[A-Z][a-z]*[.!?…]?$/u.test(trimmed) ||
    /^[A-Z].*\s/u.test(trimmed) ||
    /\s.*[.!?…]$/u.test(trimmed) ||
    /[^\p{ASCII}]/u.test(trimmed)
  )
}

/**
 * Technical values (URLs, data URIs, paths, file references) are never findings.
 * The path-like pattern deliberately requires a `/` or `.` separator so locale
 * codes (`en-US`) and kebab-case words are not filtered as technical.
 */
export function isTechnicalValue(value: string): boolean {
  const trimmed = value.trim()
  if (
    /^(?:https?:\/\/|data:|application\/|text\/|mailto:|\/|\.{0,2}\/|[A-Za-z]:\\)/iu.test(trimmed)
  ) {
    return true
  }
  const pathLike = /^[a-z0-9_.@~+-]+(?:[./\\_-][a-z0-9_.@~+-]+)+$/iu
  if (pathLike.test(trimmed) && /[/\\]/u.test(trimmed)) return true
  // A bare dotted value is technical only with a file-like extension. This
  // keeps legitimate keys such as `already.translated` visible to the scanner.
  return /\.(?:[a-z0-9]{1,8})$/iu.test(trimmed) && pathLike.test(trimmed)
}
