import { parse } from '@babel/parser'
import type { NodePath } from '@babel/traverse'
import * as t from '@babel/types'
import { traverse } from './babel-compat.js'
import { isUsableAt, type ExistingBinding } from './binding-scope.js'
import { HunterError } from './errors.js'
import { parserPlugins } from './javascript-extractor.js'
import type { TextEdit } from './text-edit.js'
import type { ScanResult } from './types.js'

export interface VueBindingPlan {
  bindings: Map<string, string>
  edits: TextEdit[]
}

export function planVueBindings(
  content: string,
  filePath: string,
  findings: ScanResult[],
): VueBindingPlan {
  const setupComponents = new Map<string, ScanResult['component']>()
  for (const finding of findings) {
    if (finding.component?.kind === 'vue-script-setup' && finding.component) {
      setupComponents.set(finding.component.id, finding.component)
    }
    // NOTE: Vue Options API script findings are NOT rejected here. Template
    // findings need no script binding and are transformable on their own;
    // options-script findings fail per-finding in `bindingForFinding`
    // (`transform.ts`) with E_UNSUPPORTED_TRANSFORM listing file:line.
  }
  if (setupComponents.size === 0) return { bindings: new Map(), edits: [] }

  const allNames = new Set<string>()
  let hasUseI18nImport = false
  let hookCallee = 'useI18n'
  const reusable = new Map<string, string>()
  const insertions = new Map<string, number>()
  const isHookCallee = (callee: t.Node): boolean => {
    if (t.isIdentifier(callee, { name: hookCallee })) return true
    if (
      (t.isMemberExpression(callee) || t.isOptionalMemberExpression(callee)) &&
      !callee.computed &&
      t.isIdentifier((callee as t.MemberExpression).property, { name: hookCallee })
    ) {
      return true
    }
    return false
  }
  for (const component of setupComponents.values()) {
    if (!component) continue
    const slice = content.slice(component.start, component.end)
    const existing: ExistingBinding[] = []
    let ast: t.File
    try {
      ast = parse(slice, {
        sourceType: 'module',
        plugins: parserPlugins({
          typescript: true,
          jsx: /\blang=["']?[jt]sx\b[^>]*>$/iu.test(content.slice(0, component.start)),
        }),
      })
    } catch (error) {
      throw new HunterError(
        'E_PARSE_FAILED',
        `Vue script setup is not parseable: ${(error instanceof Error ? error.message : String(error)).slice(0, 500)}`,
        filePath,
      )
    }
    traverse(ast, {
      ImportDeclaration(path) {
        // Collect ALL import bindings first: a non-i18n `import {t}` must still
        // count as a local `t` binding, otherwise we would emit a shadowing
        // `const {t}=useI18n()`. Only then check for the vue-i18n hook import.
        for (const specifier of path.node.specifiers) {
          if (
            t.isImportSpecifier(specifier) ||
            t.isImportDefaultSpecifier(specifier) ||
            t.isImportNamespaceSpecifier(specifier)
          ) {
            allNames.add(specifier.local.name)
          }
        }
        // Support `vue-i18n` subpaths (e.g. `vue-i18n/dist/...`) without false positives.
        const source: string = path.node.source.value
        if (source !== 'vue-i18n' && !source.startsWith('vue-i18n/')) return
        for (const specifier of path.node.specifiers) {
          if (
            path.node.importKind !== 'type' &&
            (!('importKind' in specifier) || specifier.importKind !== 'type') &&
            t.isImportSpecifier(specifier) &&
            t.isIdentifier(specifier.imported) &&
            specifier.imported.name === 'useI18n'
          ) {
            hasUseI18nImport = true
            hookCallee = specifier.local.name
          }
        }
      },
      VariableDeclarator(path) {
        collectVuePatternNames(path.node.id, allNames)
        // `const t = useI18n().t` member form reuses the existing binding.
        if (
          t.isIdentifier(path.node.id) &&
          t.isMemberExpression(path.node.init) &&
          !path.node.init.computed &&
          t.isIdentifier(path.node.init.property, { name: 't' }) &&
          t.isCallExpression(path.node.init.object) &&
          isHookCallee((path.node.init.object as t.CallExpression).callee)
        ) {
          addExisting(path, path.node.id, existing)
          return
        }
        if (!t.isObjectPattern(path.node.id) || !t.isCallExpression(path.node.init)) {
          return
        }
        if (!isHookCallee(path.node.init.callee)) return
        const property = path.node.id.properties.find(
          (item): item is t.ObjectProperty =>
            t.isObjectProperty(item) && t.isIdentifier(item.key, { name: 't' }),
        )
        if (property && t.isIdentifier(property.value)) addExisting(path, property.value, existing)
      },
      Function(path) {
        const node = path.node
        if (t.isFunctionDeclaration(node) && node.id) allNames.add(node.id.name)
        for (const parameter of path.node.params) collectVuePatternNames(parameter, allNames)
      },
      ClassDeclaration(path) {
        if (path.node.id) allNames.add(path.node.id.name)
      },
      CatchClause(path) {
        if (path.node.param) collectVuePatternNames(path.node.param, allNames)
      },
    })
    const offsets = findings
      .filter((finding) => finding.component?.id === component.id)
      .map((finding) => finding.range.start - component.start)
    const usable = existing.find((binding) => isUsableAt(ast, binding, offsets))
    if (usable) reusable.set(component.id, usable.name)
    insertions.set(component.id, component.start + setupInsertionOffset(ast, slice))
  }

  const bindings = new Map<string, string>()
  const edits: TextEdit[] = []
  for (const component of setupComponents.values()) {
    if (!component) continue
    // Prefer an existing translation binding, including aliases such as
    // `const { t: tr } = useI18n()`, before creating a second hook call.
    const existing = reusable.get(component.id)
    const binding = existing ?? (allNames.has('t') ? uniqueName(allNames) : 't')
    bindings.set(component.id, binding)
    if (existing) continue
    allNames.add(binding)
    const insertion = insertions.get(component.id)!
    const importLine = hasUseI18nImport ? '' : "import { useI18n } from 'vue-i18n'\n"
    const pattern = binding === 't' ? '{ t }' : `{ t: ${binding} }`
    const afterImport = /\S[^\S\n]*$/u.test(content.slice(component.start, insertion))
    // Without a semicolon, a following `(` or `[` would continue the hook call.
    const terminator = /^\s*[([`+-]/u.test(content.slice(insertion)) ? ';' : ''
    const code = `${importLine}const ${pattern} = ${hookCallee}()${terminator}`
    edits.push({
      range: { start: insertion, end: insertion },
      replacement: afterImport ? `\n${code}` : `${code}\n`,
      kind: 'import',
      groupId: component.id,
    })
  }

  return { bindings, edits }
}

/** Only a top-level declaration is visible to the whole `<script setup>` block. */
function addExisting(
  path: NodePath<t.VariableDeclarator>,
  identifier: t.Identifier,
  existing: ExistingBinding[],
): void {
  if (!path.parentPath.parentPath?.isProgram()) return
  existing.push({ name: identifier.name, identifier, declaredUntil: path.node.end ?? Infinity })
}

/** End of the leading import run, or the first code character without imports. */
function setupInsertionOffset(ast: t.File, slice: string): number {
  let offset = /^\s*/u.exec(slice)![0].length
  for (const statement of ast.program.body) {
    if (!t.isImportDeclaration(statement)) break
    offset = statement.end ?? offset
  }
  return offset
}

function collectVuePatternNames(pattern: t.Node, names: Set<string>): void {
  if (t.isIdentifier(pattern)) names.add(pattern.name)
  else if (t.isRestElement(pattern)) collectVuePatternNames(pattern.argument, names)
  else if (t.isAssignmentPattern(pattern)) collectVuePatternNames(pattern.left, names)
  else if (t.isArrayPattern(pattern)) {
    for (const element of pattern.elements) if (element) collectVuePatternNames(element, names)
  } else if (t.isObjectPattern(pattern)) {
    for (const property of pattern.properties) {
      if (t.isRestElement(property)) collectVuePatternNames(property.argument, names)
      else if (t.isObjectProperty(property)) collectVuePatternNames(property.value as t.Node, names)
    }
  }
}

function uniqueName(used: Set<string>): string {
  if (!used.has('i18nT')) return 'i18nT'
  let index = 2
  while (used.has(`i18nT${index}`)) index += 1
  return `i18nT${index}`
}
