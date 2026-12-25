import { parse, type ParserPlugin } from '@babel/parser'
import { type NodePath } from '@babel/traverse'
import * as t from '@babel/types'
import { generate, traverse } from './babel-compat.js'
import {
  categoryForContext,
  isTechnicalCalleeName,
  isTechnicalValue,
  isUserFacingVariable,
  isTranslationCalleeName,
  isVisibleText,
  looksLikeProse,
  notificationCallees,
  notificationHooks,
  notificationImports,
  notificationMethods,
  notificationModules,
  notificationTextKeys,
  translationBindingKeys,
  translationHookNames,
  translationModules,
} from './i18n-taxonomy.js'
import { isTypeScriptSourcePath } from './path-policy.js'
import { createSourceIndex, positionAt, type SourceIndex } from './source-range.js'
import type {
  ComponentContext,
  Diagnostic,
  ExtractedCandidate,
  FindingCategory,
  NotificationType,
  ParseResult,
  TransformKind,
} from './types.js'

export interface JavaScriptExtractionOptions {
  content: string
  fullSource: string
  filePath: string
  startOffset?: number
  typescript?: boolean
  /** Accept JSX syntax (`<script lang="tsx">`, render functions in `.js`). Its text is not extracted. */
  jsx?: boolean
  componentMode?: 'vue-script-setup' | 'vue-script'
  componentName?: string
  lineIndex?: SourceIndex
}

/** Parse a standalone `.ts`/`.js` module. Its findings are reported but never rewritten. */
export function parseScriptSource(content: string, filePath: string): ParseResult {
  const typescript = isTypeScriptSourcePath(filePath)
  return parseJavaScriptSource({
    content,
    fullSource: content,
    filePath,
    typescript,
    jsx: !typescript,
  })
}

export function parseJavaScriptSource(options: JavaScriptExtractionOptions): ParseResult {
  const startOffset = options.startOffset ?? 0
  const extractionOptions: JavaScriptExtractionOptions = {
    ...options,
    lineIndex: options.lineIndex ?? createSourceIndex(options.fullSource),
  }
  const plugins = parserPlugins(extractionOptions)
  let ast: t.File

  try {
    ast = parse(extractionOptions.content, {
      sourceType: 'module',
      allowAwaitOutsideFunction: true,
      allowReturnOutsideFunction: extractionOptions.componentMode === 'vue-script',
      allowSuperOutsideMethod: extractionOptions.componentMode === 'vue-script',
      errorRecovery: false,
      plugins,
    })
  } catch (error) {
    return {
      candidates: [],
      diagnostics: [
        {
          severity: 'error',
          code: 'E_PARSE_FAILED',
          message: safeParseMessage(error),
          filePath: extractionOptions.filePath,
        },
      ],
    }
  }

  const candidates: ExtractedCandidate[] = []
  const diagnostics: Diagnostic[] = []
  const translationBindings = detectTranslationBindings(ast)
  const notificationBindings = detectNotificationBindings(ast)
  const vueComponent = createVueComponentContext(
    extractionOptions,
    startOffset,
    extractionOptions.content.length,
  )

  traverse(ast, {
    StringLiteral(path) {
      const candidate = createStringLiteralCandidate(
        path,
        extractionOptions,
        startOffset,
        vueComponent,
        translationBindings,
        notificationBindings,
        diagnostics,
      )
      if (candidate) candidates.push(candidate)
    },

    TemplateLiteral(path) {
      const candidate = createTemplateLiteralCandidate(
        path,
        extractionOptions,
        startOffset,
        vueComponent,
        translationBindings,
        notificationBindings,
        diagnostics,
      )
      if (candidate) candidates.push(candidate)
    },
  })

  candidates.sort(
    (left, right) => left.range.start - right.range.start || left.range.end - right.range.end,
  )
  return { candidates, diagnostics }
}

export function parserPlugins(
  options: Pick<JavaScriptExtractionOptions, 'typescript' | 'jsx'>,
): ParserPlugin[] {
  const plugins: ParserPlugin[] = [
    'asyncGenerators',
    'classProperties',
    'classPrivateProperties',
    'classPrivateMethods',
    'decorators-legacy',
    'dynamicImport',
    'explicitResourceManagement',
    'importAttributes',
    'importMeta',
    'nullishCoalescingOperator',
    'objectRestSpread',
    'optionalChaining',
    'topLevelAwait',
  ]
  if (options.jsx) plugins.push('jsx')
  if (options.typescript) plugins.push('typescript')
  return plugins
}

function createStringLiteralCandidate(
  path: NodePath<t.StringLiteral>,
  options: JavaScriptExtractionOptions,
  startOffset: number,
  vueComponent: ComponentContext | undefined,
  translationBindings: Set<string>,
  notificationBindings: Set<string>,
  diagnostics: Diagnostic[],
): ExtractedCandidate | undefined {
  const node = path.node
  if (typeof node.start !== 'number' || typeof node.end !== 'number') return undefined
  if (path.parentPath.isImportDeclaration() || path.parentPath.isExportDeclaration())
    return undefined
  if (path.parentPath.isTSTypeAnnotation() || path.parentPath.isTSLiteralType()) return undefined
  if (path.parentPath.isObjectProperty({ computed: false }) && path.key === 'key') return undefined

  if (!isVisibleText(node.value) || isTechnicalValue(node.value)) return undefined
  const usage = classifyUsage(path, translationBindings, notificationBindings)
  if (!usage) return undefined
  if (isAmbiguous(usage, node.value)) {
    diagnostics.push(ambiguousDiagnostic(node.start, options, startOffset))
    return undefined
  }

  const nearestCall = collectAncestorCalls(path)[0]
  const context =
    usage.kind === 'notification' || usage.kind === 'variable'
      ? `${usage.kind}:${usage.name}`
      : usage.kind === 'reactive'
        ? `variable:${usage.name}`
        : nearestCall
          ? `call:${calleeName(nearestCall.node.callee).toLowerCase()}`
          : 'script'
  const notification = usage.kind === 'notification' ? usage.name : undefined

  return createCandidate({
    node,
    value: node.value,
    raw: options.content.slice(node.start, node.end),
    options,
    startOffset,
    context,
    category: categoryForContext(context, node.value),
    transform: 'script-string',
    component: isInsideVueMacro(path) ? undefined : vueComponent,
    isNotification: Boolean(notification),
    notificationType: notification,
  })
}

function createTemplateLiteralCandidate(
  path: NodePath<t.TemplateLiteral>,
  options: JavaScriptExtractionOptions,
  startOffset: number,
  vueComponent: ComponentContext | undefined,
  translationBindings: Set<string>,
  notificationBindings: Set<string>,
  diagnostics: Diagnostic[],
): ExtractedCandidate | undefined {
  const node = path.node
  if (typeof node.start !== 'number' || typeof node.end !== 'number') return undefined
  if (path.parentPath.isTaggedTemplateExpression()) return undefined
  const raw = options.content.slice(node.start, node.end)
  // Pure `${x}` interpolations with no literal text are not findings; otherwise
  // `renderTemplateLiteral` would emit `${x}` (containing a letter) and flag empty strings.
  const hasLiteralText = node.quasis.some((quasi) =>
    isVisibleText(quasi.value.cooked ?? quasi.value.raw ?? ''),
  )
  if (!hasLiteralText) return undefined
  const value = renderTemplateLiteral(node)
  if (!isVisibleText(value) || isTechnicalValue(value)) return undefined

  const usage = classifyUsage(path, translationBindings, notificationBindings)
  if (!usage) return undefined
  if (isAmbiguous(usage, value)) {
    diagnostics.push(ambiguousDiagnostic(node.start, options, startOffset))
    return undefined
  }
  const notification = usage.kind === 'notification' ? usage.name : undefined
  const context =
    usage.kind === 'notification' || usage.kind === 'variable'
      ? `${usage.kind}:${usage.name.toLowerCase()}`
      : usage.kind === 'reactive'
        ? `variable:${usage.name.toLowerCase()}`
        : 'script-template'

  return createCandidate({
    node,
    value,
    raw,
    options,
    startOffset,
    context,
    category: notification ? 'notification' : categoryForContext(context, value),
    transform: node.expressions.length === 0 ? 'script-string' : 'script-template',
    component: isInsideVueMacro(path) ? undefined : vueComponent,
    isNotification: Boolean(notification),
    notificationType: notification,
  })
}

type StringUsage =
  | { kind: 'variable' | 'reactive'; name: string }
  | { kind: 'notification'; name: NotificationType; argument: boolean }
  | { kind: 'return' }

/**
 * Child nodes whose value becomes the value of `node`. Every other position
 * (comparison operands, member keys, call arguments, conditions) is logic, and
 * translating a string there changes program behaviour.
 */
export function renderedChildren(node: t.Node): t.Node[] {
  if (t.isConditionalExpression(node)) return [node.consequent, node.alternate]
  if (t.isLogicalExpression(node))
    return node.operator === '&&' ? [node.right] : [node.left, node.right]
  if (t.isBinaryExpression(node, { operator: '+' })) return [node.left, node.right]
  if (t.isSequenceExpression(node)) return node.expressions.slice(-1)
  if (
    t.isParenthesizedExpression(node) ||
    t.isTSAsExpression(node) ||
    t.isTSSatisfiesExpression(node) ||
    t.isTSNonNullExpression(node)
  )
    return [node.expression]
  return []
}

function classifyUsage(
  path: NodePath<t.Node>,
  bindings: Set<string>,
  notificationBindings: Set<string>,
): StringUsage | undefined {
  let root = path
  while (root.parentPath && renderedChildren(root.parentPath.node).includes(root.node))
    root = root.parentPath
  const parent = root.parentPath

  const calls = collectAncestorCalls(path)
  // Walk all ancestors: `console.log(foo('hello'))` is technical via the outer
  // call even though the nearest callee is `foo`. Technical wins over
  // notification (fail-closed: never extract logging/storage strings).
  if (
    calls.some((call) => isTranslationCall(call, bindings) || isTechnicalCallee(call.node.callee))
  )
    return undefined

  const notification = calls[0]
    ? getNotificationType(calls[0].node.callee, notificationBindings)
    : null
  if (notification) {
    if (parent?.node === calls[0]!.node)
      return { kind: 'notification', name: notification, argument: true }
    if (
      parent?.isObjectProperty({ computed: false }) &&
      t.isIdentifier(parent.node.key) &&
      (isUserFacingVariable(parent.node.key.name) || notificationTextKeys.has(parent.node.key.name))
    )
      return { kind: 'notification', name: notification, argument: false }
  }

  const variable = userFacingVariableFromPath(path)
  if (variable) return { kind: 'variable', name: variable }
  const reactive = reactiveTextTarget(root)
  if (reactive) {
    const isText = !t.isStringLiteral(path.node) || looksLikeProse(path.node.value)
    return isText || isUserFacingVariable(reactive)
      ? { kind: 'reactive', name: reactive }
      : undefined
  }
  return isReturnString(path) ? { kind: 'return' } : undefined
}

function isAmbiguous(usage: StringUsage, value: string): boolean {
  if (usage.kind === 'reactive') return !isUserFacingVariable(usage.name) || !looksLikeProse(value)
  if (usage.kind === 'return') return !looksLikeProse(value)
  // `notify('success', 'Saved')`: a bare lowercase token is an option, not text.
  return usage.kind === 'notification' && usage.argument && /^[a-z][\w-]*$/u.test(value.trim())
}

function ambiguousDiagnostic(
  start: number,
  options: JavaScriptExtractionOptions,
  startOffset: number,
): Diagnostic {
  const position = (options.lineIndex ?? createSourceIndex(options.fullSource)).positionAt(
    startOffset + start,
  )
  return {
    severity: 'info',
    code: 'E_UNSUPPORTED_TRANSFORM',
    message: 'String may be text or logic; left unchanged for manual review',
    filePath: options.filePath,
    lineNumber: position.line,
    columnNumber: position.column,
  }
}

function createCandidate(input: {
  node: Pick<t.Node, 'start' | 'end'>
  value: string
  raw: string
  options: JavaScriptExtractionOptions
  startOffset: number
  context: string
  category: FindingCategory
  transform: TransformKind
  component?: ComponentContext
  isNotification?: boolean
  notificationType?: NotificationType
}): ExtractedCandidate | undefined {
  if (
    typeof input.node.start !== 'number' ||
    typeof input.node.end !== 'number' ||
    !isVisibleText(input.value)
  )
    return undefined
  const range = {
    start: input.startOffset + input.node.start,
    end: input.startOffset + input.node.end,
  }
  const start = input.options.lineIndex
    ? input.options.lineIndex.positionAt(range.start)
    : positionAt(input.options.fullSource, range.start)
  const end = input.options.lineIndex
    ? input.options.lineIndex.positionAt(range.end)
    : positionAt(input.options.fullSource, range.end)

  return {
    value: input.value,
    raw: input.raw,
    range,
    lineNumber: start.line,
    columnNumber: start.column,
    endLineNumber: end.line,
    endColumnNumber: end.column,
    context: input.context,
    category: input.category,
    transform: input.transform,
    component: input.component,
    isNotification: input.isNotification,
    notificationType: input.notificationType,
  }
}

function createVueComponentContext(
  options: JavaScriptExtractionOptions,
  startOffset: number,
  length: number,
): ComponentContext | undefined {
  if (options.componentMode !== 'vue-script-setup' && options.componentMode !== 'vue-script')
    return undefined
  const name = options.componentName ?? 'Component'
  return {
    id: `vue-${options.componentMode}-${startOffset}`,
    name,
    start: startOffset,
    end: startOffset + length,
    bodyStart: startOffset,
    kind: options.componentMode === 'vue-script-setup' ? 'vue-script-setup' : 'vue-options',
  }
}

const vueMacros = new Set([
  'defineProps',
  'withDefaults',
  'defineEmits',
  'defineModel',
  'defineOptions',
  'defineSlots',
])

/** Compiler macros are hoisted out of `setup()`, so they cannot reference `t`. */
function isInsideVueMacro(path: NodePath): boolean {
  const isMacro = (node: t.Node | null | undefined): boolean =>
    t.isCallExpression(node) && vueMacros.has(calleeName(node.callee))
  return (
    path.findParent(
      (parent) =>
        isMacro(parent.node) || (parent.isVariableDeclarator() && isMacro(parent.node.init)),
    ) !== null
  )
}

function detectTranslationBindings(ast: t.File): Set<string> {
  const names = new Set<string>()
  for (const statement of ast.program.body) {
    if (
      t.isImportDeclaration(statement) &&
      t.isStringLiteral(statement.source) &&
      translationModules.has(statement.source.value)
    ) {
      for (const binding of translationBindingKeys) names.add(binding)
    }
  }

  // `const { t: tr } = useTranslation()` / `const tr = useI18n().t` are real
  // translation bindings even without an import from a known module.
  traverse(ast, {
    VariableDeclarator(path) {
      const init = path.node.init
      if (!init) return
      // `useI18n()` directly, or `useI18n().t` through a member expression.
      const call = t.isCallExpression(init)
        ? init
        : t.isMemberExpression(init) && !init.computed && t.isCallExpression(init.object)
          ? init.object
          : undefined
      if (!call) return
      const callee = calleeName(call.callee)
      if (
        !translationHookNames.has(callee) &&
        !callee.endsWith('.useTranslation') &&
        !callee.endsWith('.useI18n') &&
        !/^use[A-Za-z]*(?:i18n|translat|locale|intl)/iu.test(callee)
      )
        return
      const id = path.node.id
      if (t.isObjectPattern(id)) {
        for (const property of id.properties) {
          if (
            t.isObjectProperty(property) &&
            t.isIdentifier(property.key) &&
            translationBindingKeys.has(property.key.name) &&
            t.isIdentifier(property.value)
          ) {
            names.add(property.value.name)
          }
        }
      } else if (
        t.isIdentifier(id) &&
        call !== init &&
        t.isMemberExpression(init) &&
        !init.computed &&
        t.isIdentifier(init.property, { name: 't' })
      ) {
        names.add(id.name)
      }
    },
  })

  return names
}

function isTranslationCall(path: NodePath<t.CallExpression>, bindings: Set<string>): boolean {
  const callee = calleeName(path.node.callee)
  if (bindings.has(callee)) return true
  // Bare `t/tc/te/translate` without a proven binding is likely a utility
  // function, so keep the conservative rule; member forms are unambiguous.
  if (!isTranslationCalleeName(callee)) return false
  return callee.includes('.') || callee.startsWith('$')
}

/** Local names of UI-library notifiers: aliased imports and `useMessage()`-style hooks. */
function detectNotificationBindings(ast: t.File): Set<string> {
  const names = new Set<string>()
  traverse(ast, {
    ImportDeclaration(path) {
      if (!notificationModules.has(path.node.source.value)) return
      for (const specifier of path.node.specifiers) {
        if (
          t.isImportSpecifier(specifier) &&
          t.isIdentifier(specifier.imported) &&
          notificationImports.has(specifier.imported.name)
        )
          names.add(specifier.local.name)
      }
    },
    VariableDeclarator(path) {
      const { id, init } = path.node
      if (
        t.isIdentifier(id) &&
        t.isCallExpression(init) &&
        notificationHooks.has(calleeName(init.callee))
      )
        names.add(id.name)
    },
  })
  return names
}

function getNotificationType(
  callee: t.Expression | t.V8IntrinsicIdentifier,
  bindings: Set<string>,
): NotificationType | null {
  const name = calleeName(callee)
  // Bare `toast('msg')` / `notify('msg')` / `alert('msg')` are user-facing.
  if (notificationCallees.has(name)) return 'info'
  const parts = name.split('.')
  // Check every dotted segment: `foo.message.error('x')` and
  // `foo.toast.success('x')` are notifications too, not just head/tail forms.
  const tail = parts.at(-1)!.toLowerCase()
  const isNotifier = (part: string): boolean =>
    notificationCallees.has(part.toLowerCase().replace(/^\$/u, ''))
  const isShown = isNotifier(tail) || notificationMethods.has(tail)
  if (!bindings.has(parts[0]!) && !parts.some(isNotifier)) return null
  if (!isShown && !(parts.length === 1 && bindings.has(name))) return null
  if (tail === 'success') return 'success'
  if (tail === 'error') return 'error'
  if (tail === 'info') return 'info'
  if (tail === 'warn' || tail === 'warning') return 'warning'
  return 'info'
}

function collectAncestorCalls(path: NodePath): Array<NodePath<t.CallExpression>> {
  const calls: Array<NodePath<t.CallExpression>> = []
  let current: NodePath | null = path.parentPath
  while (current) {
    if (current.isCallExpression()) calls.push(current)
    current = current.parentPath
  }
  return calls
}

function isTechnicalCallee(callee: t.Expression | t.V8IntrinsicIdentifier): boolean {
  return isTechnicalCalleeName(calleeName(callee))
}

function userFacingVariableFromPath(path: NodePath<t.Node>): string | undefined {
  const parent = path.parentPath
  if (parent?.isVariableDeclarator() && t.isIdentifier(parent.node.id)) {
    return isUserFacingVariable(parent.node.id.name) ? parent.node.id.name : undefined
  }
  if (parent?.isAssignmentExpression() && t.isIdentifier(parent.node.left)) {
    return isUserFacingVariable(parent.node.left.name) ? parent.node.left.name : undefined
  }
  if (parent?.isObjectProperty() && t.isIdentifier(parent.node.key) && !parent.node.computed) {
    return isUserFacingVariable(parent.node.key.name) ? parent.node.key.name : undefined
  }
  // Param defaults `f(title = 'Hi')`.
  if (parent?.isAssignmentPattern()) {
    const left = parent.node.left
    if (t.isIdentifier(left) && isUserFacingVariable(left.name)) return left.name
    return undefined
  }
  // Destructuring default: `const { title = 'Hi' } = props` — only when the
  // key itself is user-facing.
  if (parent?.isObjectProperty() && t.isAssignmentPattern(parent.node.value)) {
    if (t.isIdentifier(parent.node.key) && isUserFacingVariable(parent.node.key.name)) {
      return parent.node.key.name
    }
    return undefined
  }
  return undefined
}

/** Name behind `error.value = '…'`, `state.error = '…'`, or `const error = ref('…')`. */
function reactiveTextTarget(root: NodePath<t.Node>): string | undefined {
  const parent = root.parentPath
  if (parent?.isAssignmentExpression({ operator: '=' }) && parent.node.right === root.node) {
    const target = parent.node.left
    if (!t.isMemberExpression(target) || target.computed || !t.isIdentifier(target.property))
      return undefined
    if (target.property.name !== 'value') return target.property.name
    const owner = target.object
    if (t.isIdentifier(owner)) return owner.name
    return t.isMemberExpression(owner) && !owner.computed && t.isIdentifier(owner.property)
      ? owner.property.name
      : undefined
  }
  if (
    parent?.isCallExpression() &&
    ['ref', 'shallowRef'].includes(calleeName(parent.node.callee))
  ) {
    const declarator = parent.parentPath
    if (declarator?.isVariableDeclarator() && t.isIdentifier(declarator.node.id))
      return declarator.node.id.name
  }
  return undefined
}

function isReturnString(path: NodePath<t.Node>): boolean {
  const parent = path.parentPath
  // Only a directly returned string counts. `return { foo: 'hi' }` is not
  // evidence the value is user-facing; the object key determines that.
  if (parent?.isReturnStatement()) return parent.node.argument === path.node
  return false
}

export function calleeName(callee: t.Expression | t.V8IntrinsicIdentifier): string {
  if (t.isIdentifier(callee)) return callee.name
  if (
    (t.isMemberExpression(callee) || t.isOptionalMemberExpression(callee)) &&
    callee.computed &&
    t.isStringLiteral(callee.property)
  ) {
    const object = t.isIdentifier(callee.object)
      ? callee.object.name
      : calleeName(callee.object as t.Expression)
    return `${object}.${callee.property.value}`
  }
  if (t.isMemberExpression(callee) && !callee.computed) {
    const object = t.isIdentifier(callee.object)
      ? callee.object.name
      : calleeName(callee.object as t.Expression)
    const property = t.isIdentifier(callee.property) ? callee.property.name : ''
    return `${object}.${property}`
  }
  if (t.isOptionalMemberExpression(callee) && !callee.computed) {
    const object = t.isIdentifier(callee.object)
      ? callee.object.name
      : calleeName(callee.object as t.Expression)
    const property = t.isIdentifier(callee.property) ? callee.property.name : ''
    return `${object}.${property}`
  }
  return ''
}

export function renderTemplateLiteral(node: t.TemplateLiteral): string {
  let value = ''
  for (let index = 0; index < node.quasis.length; index += 1) {
    value += node.quasis[index]!.value.cooked ?? node.quasis[index]!.value.raw
    const expression = node.expressions[index]
    if (expression) value += `\${${generate(expression).code}}`
  }
  return value
}

function safeParseMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/\s+at\s+.*/su, '').slice(0, 500)
}
