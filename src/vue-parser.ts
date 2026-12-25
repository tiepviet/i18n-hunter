import { parseExpression } from '@babel/parser'
import * as t from '@babel/types'
import {
  categoryForTag,
  isLiteralTextTag,
  isTechnicalValue,
  isTranslationCalleeName,
  isUserFacingAttribute,
  isUserFacingVariable,
  isVisibleText,
  looksLikeProse,
  looseTextAttributes,
  normalizeAttributeName,
} from './i18n-taxonomy.js'
import { HunterError, safeMessage } from './errors.js'
import {
  calleeName,
  namesDataField,
  parseJavaScriptSource,
  renderedChildren,
  propertyName,
  renderTemplateLiteral,
} from './javascript-extractor.js'
import { createSourceIndex, type SourceIndex } from './source-range.js'
import type {
  Diagnostic,
  ExtractedCandidate,
  FindingCategory,
  ParsedVueBlock,
  ParsedVueComponent,
  ParseResult,
} from './types.js'

interface VueCompiler {
  parseSfc: (typeof import('@vue/compiler-sfc'))['parse']
  parseTemplate: (typeof import('@vue/compiler-dom'))['parse']
  NodeTypes: (typeof import('@vue/compiler-dom'))['NodeTypes']
}

let compilerPromise: Promise<VueCompiler> | undefined

export function __resetVueCompilerForTests(): void {
  compilerPromise = undefined
}

export async function parseVueSource(content: string, filePath: string): Promise<ParseResult> {
  let compiler: VueCompiler
  try {
    compiler = await loadVueCompiler()
  } catch {
    return {
      candidates: [],
      diagnostics: [
        {
          severity: 'error',
          code: 'E_INVALID_INPUT',
          message:
            'Vue scanning requires @vue/compiler-sfc and @vue/compiler-dom. Install the Vue peer dependencies.',
          filePath,
        },
      ],
    }
  }

  // An empty file has nothing to translate; Vue itself reports it as an error.
  if (!content.trim()) return { candidates: [], diagnostics: [] }

  const diagnostics: Diagnostic[] = []
  let descriptor: ReturnType<VueCompiler['parseSfc']>['descriptor']
  try {
    const parsed = compiler.parseSfc(content, { filename: filePath })
    descriptor = parsed.descriptor
    if (parsed.errors.length > 0) {
      diagnostics.push({
        severity: 'error',
        code: 'E_PARSE_FAILED',
        message: parsed.errors
          .map((error) => error.message)
          .join('; ')
          .slice(0, 1000),
        filePath,
      })
    }
  } catch (error) {
    diagnostics.push({
      severity: 'error',
      code: 'E_PARSE_FAILED',
      message: safeMessage(error),
      filePath,
    })
    return { candidates: [], diagnostics }
  }

  if (diagnostics.some((diagnostic) => diagnostic.code === 'E_PARSE_FAILED')) {
    return { candidates: [], diagnostics }
  }

  const candidates: ExtractedCandidate[] = []
  if (descriptor.template) {
    if (descriptor.template.src) {
      diagnostics.push({
        severity: 'error',
        code: 'E_UNSUPPORTED_TRANSFORM',
        message: `External Vue template blocks are not supported: ${descriptor.template.src}`,
        filePath,
      })
    } else {
      const lang = (descriptor.template.lang ?? 'html').toLowerCase()
      if (lang !== 'html' && lang !== '') {
        diagnostics.push({
          severity: 'error',
          code: 'E_PARSE_FAILED',
          message: `Unsupported Vue template language: ${descriptor.template.lang}`,
          filePath,
        })
      } else {
        candidates.push(
          ...extractTemplateCandidates(
            content,
            descriptor.template,
            filePath,
            compiler,
            diagnostics,
          ),
        )
      }
    }
  }

  for (const block of [descriptor.script, descriptor.scriptSetup]) {
    if (!block) continue
    if (block.src) {
      diagnostics.push({
        severity: 'error',
        code: 'E_UNSUPPORTED_TRANSFORM',
        message: `External Vue ${block.setup ? 'script setup' : 'script'} blocks are not supported: ${block.src}`,
        filePath,
      })
      continue
    }
    const lang = (block.lang ?? 'js').toLowerCase()
    const result = parseJavaScriptSource({
      content: block.content,
      fullSource: content,
      filePath,
      startOffset: block.loc.start.offset,
      typescript: lang === 'ts' || lang === 'tsx' || lang === 'mts' || lang === 'cts',
      jsx: lang === 'tsx' || lang === 'jsx',
      componentMode: block.setup ? 'vue-script-setup' : 'vue-script',
      componentName: componentNameFromFile(filePath),
    })
    candidates.push(...result.candidates)
    diagnostics.push(...result.diagnostics)
  }

  candidates.sort(
    (left, right) => left.range.start - right.range.start || left.range.end - right.range.end,
  )
  return { candidates, diagnostics }
}

export async function parseVueComponent(
  content: string,
  filePath: string,
): Promise<ParsedVueComponent> {
  let compiler: VueCompiler
  try {
    compiler = await loadVueCompiler()
  } catch (error) {
    throw new HunterError(
      'E_INVALID_INPUT',
      `Vue compiler unavailable: ${safeMessage(error)}`,
      filePath,
    )
  }

  try {
    const parsed = compiler.parseSfc(content, { filename: filePath })
    const result: ParsedVueComponent = {
      filePath,
      errors: parsed.errors.map((error) => error.message),
    }
    if (parsed.descriptor.template) {
      result.template = toParsedBlock(
        parsed.descriptor.template.content,
        parsed.descriptor.template.loc.start.offset,
        parsed.descriptor.template.lang,
      )
    }
    if (parsed.descriptor.script) {
      result.script = toParsedBlock(
        parsed.descriptor.script.content,
        parsed.descriptor.script.loc.start.offset,
        parsed.descriptor.script.lang,
      )
    }
    if (parsed.descriptor.scriptSetup) {
      result.scriptSetup = toParsedBlock(
        parsed.descriptor.scriptSetup.content,
        parsed.descriptor.scriptSetup.loc.start.offset,
        parsed.descriptor.scriptSetup.lang,
        true,
      )
    }
    return result
  } catch (error) {
    throw new HunterError(
      'E_PARSE_FAILED',
      `Unable to parse Vue SFC: ${safeMessage(error)}`,
      filePath,
    )
  }
}

export async function extractTemplateStrings(
  template: string,
  startLine: number,
  filePath = 'Component.vue',
): Promise<Array<{ value: string; line: number; column: number; context: string }>> {
  const compiler = await loadVueCompiler()
  const diagnostics: Diagnostic[] = []
  const candidates = extractTemplateCandidates(
    template,
    { content: template, loc: { start: { offset: 0 } } },
    filePath,
    compiler,
    diagnostics,
  )
  const errors = diagnostics.filter((diagnostic) => diagnostic.severity === 'error')
  if (errors.length > 0) {
    throw new HunterError(
      'E_PARSE_FAILED',
      errors
        .map((diagnostic) => diagnostic.message)
        .join('; ')
        .slice(0, 1000),
      filePath,
    )
  }
  return candidates.map((candidate) => ({
    value: candidate.value,
    line: startLine + candidate.lineNumber - 1,
    column: candidate.columnNumber,
    context: candidate.context,
  }))
}

function extractTemplateCandidates(
  fullSource: string,
  block: { content: string; loc: { start: { offset: number } } },
  filePath: string,
  compiler: VueCompiler,
  diagnostics: Diagnostic[],
): ExtractedCandidate[] {
  const templateErrors: string[] = []
  let ast
  try {
    ast = compiler.parseTemplate(block.content, {
      comments: false,
      onError: (error) => templateErrors.push(error.message),
    })
  } catch (error) {
    diagnostics.push({
      severity: 'error',
      code: 'E_PARSE_FAILED',
      message: safeMessage(error),
      filePath,
    })
    return []
  }

  if (templateErrors.length > 0) {
    diagnostics.push({
      severity: 'error',
      code: 'E_PARSE_FAILED',
      message: templateErrors.join('; ').slice(0, 1000),
      filePath,
    })
    return []
  }

  const results: ExtractedCandidate[] = []
  const lineIndex = createSourceIndex(fullSource)
  walkTemplate(
    ast,
    block.loc.start.offset,
    fullSource,
    filePath,
    null,
    compiler,
    results,
    diagnostics,
    lineIndex,
  )
  return results
}

function walkTemplate(
  node: any,
  blockStart: number,
  fullSource: string,
  filePath: string,
  parentTag: string | null,
  compiler: VueCompiler,
  results: ExtractedCandidate[],
  diagnostics: Diagnostic[],
  lineIndex: SourceIndex,
): void {
  if (!node) return

  if (node.type === compiler.NodeTypes.TEXT) {
    addTextCandidate(node, blockStart, fullSource, filePath, parentTag, results, lineIndex)
    return
  }
  if (node.type === compiler.NodeTypes.INTERPOLATION) {
    addInterpolationCandidate(
      node,
      blockStart,
      fullSource,
      filePath,
      results,
      diagnostics,
      lineIndex,
    )
    return
  }

  if (node.type === compiler.NodeTypes.ELEMENT) {
    if (hasVPre(node.loc.source)) return
    const tag = typeof node.tag === 'string' ? node.tag : null
    for (const property of node.props ?? []) {
      if (property.type === compiler.NodeTypes.ATTRIBUTE) {
        addAttributeCandidate(property, tag, blockStart, fullSource, filePath, results, lineIndex)
      } else if (property.type === compiler.NodeTypes.DIRECTIVE) {
        addDirectiveCandidate(
          property,
          tag,
          blockStart,
          fullSource,
          filePath,
          results,
          diagnostics,
          lineIndex,
        )
      }
    }
    const { TEXT, INTERPOLATION } = compiler.NodeTypes
    const children = holdsLiteralText(node)
      ? node.children.filter((child: any) => child.type !== TEXT && child.type !== INTERPOLATION)
      : node.children
    for (const child of mergeTextRuns(
      children,
      tag,
      blockStart,
      fullSource,
      filePath,
      compiler,
      results,
      lineIndex,
    )) {
      walkTemplate(
        child,
        blockStart,
        fullSource,
        filePath,
        tag,
        compiler,
        results,
        diagnostics,
        lineIndex,
      )
    }
    return
  }

  for (const child of mergeTextRuns(
    node.children,
    parentTag,
    blockStart,
    fullSource,
    filePath,
    compiler,
    results,
    lineIndex,
  )) {
    walkTemplate(
      child,
      blockStart,
      fullSource,
      filePath,
      parentTag,
      compiler,
      results,
      diagnostics,
      lineIndex,
    )
  }
}

/** `<v-icon>mdi-home</v-icon>`, `<i class="material-icons">home</i>`, `<code>…</code>`. */
function holdsLiteralText(node: any): boolean {
  if (isLiteralTextTag(node.tag)) return true
  const classes = node.props.find((property: any) => property.name === 'class')?.value?.content
  return typeof classes === 'string' && /\bmaterial-(?:icons|symbols)/u.test(classes)
}

/**
 * Turn each `Hello {{ name }}, welcome` run into one finding, so translators see
 * the whole sentence. Returns the children that still need individual handling.
 */
function mergeTextRuns(
  children: any[] | undefined,
  parentTag: string | null,
  blockStart: number,
  fullSource: string,
  filePath: string,
  compiler: VueCompiler,
  results: ExtractedCandidate[],
  lineIndex: SourceIndex,
): any[] {
  const { TEXT, INTERPOLATION } = compiler.NodeTypes
  const rest: any[] = []
  const nodes = children ?? []
  markVisibleEdges(nodes, compiler)
  for (let index = 0; index < nodes.length;) {
    let end = index
    while (end < nodes.length && [TEXT, INTERPOLATION].includes(nodes[end].type)) end += 1
    const run = nodes.slice(index, Math.max(end, index + 1))
    index += run.length

    const texts = run.filter((node) => node.type === TEXT).map((node) => String(node.content))
    const interpolations = run.filter((node) => node.type === INTERPOLATION)
    if (
      interpolations.length === 0 ||
      !texts.some((text) => isVisibleText(text) && !isTechnicalValue(text)) ||
      texts.some((text) => /\{\{|\}\}/u.test(text)) ||
      !interpolations.every((node) =>
        isMergeableInterpolation(node.content?.loc?.source, fullSource),
      )
    ) {
      rest.push(...run)
      continue
    }
    const { range, value } = visibleSpan(run, blockStart)
    results.push(
      createCandidate({
        value,
        raw: fullSource.slice(range.start, range.end),
        range,
        fullSource,
        lineIndex,
        filePath,
        context: parentTag ? `tag:${parentTag.toLowerCase()}` : 'text-node',
        category: categoryForTag(parentTag, texts.join(' ').trim()),
        transform: 'vue-template-text',
      }),
    )
  }
  return rest
}

const inlineTags = new Set(
  (
    'a abbr b bdi bdo cite code data del dfn em i ins kbd label mark nuxt-link q router-link s ' +
    'samp small span strong sub sup time u var'
  ).split(' '),
)
const inlineSiblings = new Set([
  ...inlineTags,
  'button',
  'img',
  'input',
  'select',
  'svg',
  'textarea',
])

/**
 * The compiler drops whitespace between a tag and an interpolation, so
 * `<span>Name: </span><b>…</b>` would lose its gap. Mark text whose edge space
 * separates it from a neighbouring element; that space stays in the message.
 */
function markVisibleEdges(nodes: any[], compiler: VueCompiler): void {
  const { TEXT, INTERPOLATION, ELEMENT } = compiler.NodeTypes
  const touches = (sibling: any, edgeText: any, side: 'start' | 'end'): boolean => {
    if (!sibling || edgeText?.type !== TEXT) return false
    if (sibling.type === INTERPOLATION) return true
    if (sibling.type === TEXT) return !(side === 'end' ? /^\s/u : /\s$/u).test(sibling.content)
    if (sibling.type !== ELEMENT) return false
    if (inlineSiblings.has(sibling.tag.toLowerCase())) return true
    const edge = (side === 'end' ? /\s*$/u : /^\s*/u).exec(edgeText.loc.source)![0]
    return /[A-Z-]/u.test(sibling.tag) && !edge.includes('\n')
  }
  nodes.forEach((node, index) => {
    if (node.type !== ELEMENT || !inlineTags.has(node.tag.toLowerCase())) return
    const first = node.children?.[0]
    const last = node.children?.at(-1)
    if (touches(nodes[index - 1], first, 'start')) first.keepStart = true
    if (touches(nodes[index + 1], last, 'end')) last.keepEnd = true
  })
}

/** Range and text of adjacent nodes without the edge whitespace HTML ignores; keeps `&nbsp;`. */
function visibleSpan(
  nodes: any[],
  blockStart: number,
): { range: { start: number; end: number }; value: string } {
  const first = nodes[0]
  const last = nodes.at(-1)
  const leading = /^[ \t\r\n\f]*/u
  const trailing = /[ \t\r\n\f]*$/u
  const start = blockStart + first.loc.start.offset
  const end = blockStart + last.loc.end.offset
  let value = nodes.map(textOf).join('')
  if (!first.keepStart) value = value.replace(leading, '')
  if (!last.keepEnd) value = value.replace(trailing, '')
  return {
    value,
    range: {
      start: start + (first.keepStart ? 0 : leading.exec(first.loc.source)![0].length),
      end: end - (last.keepEnd ? 0 : trailing.exec(last.loc.source)![0].length),
    },
  }
}

/** Decoded text, or the source of an interpolation. */
function textOf(node: any): string {
  return typeof node.content === 'string' ? node.content : node.loc.source
}

function isMergeableInterpolation(source: string | undefined, fullSource: string): boolean {
  if (!source || /\/[/*]/u.test(source)) return false
  let expression: t.Expression
  try {
    expression = parseExpression(source, { plugins: ['typescript'] })
  } catch {
    return false
  }
  return isPlainValue(expression) && !mayHoldNestedRef(expression, fullSource)
}

/** False when the expression renders its own text or is already translated. */
function isPlainValue(expression: t.Node): boolean {
  if (t.isSequenceExpression(expression)) return false
  const literals: TemplateLiteralText[] = []
  if (collectStringLiterals(expression, literals)) return false
  if (literals.some(({ value }) => isVisibleText(value))) return false
  let translated = false
  t.traverseFast(expression, (node) => {
    if (t.isCallExpression(node) && isTranslationCalleeName(calleeName(node.callee)))
      translated = true
  })
  return !translated
}

/**
 * `{{ counter.count }}` unwraps a ref held by a plain object, but the same ref
 * passed to `$t` would print its internals. Composable results and object
 * literals holding refs are the plain objects where that happens.
 */
function mayHoldNestedRef(expression: t.Node, fullSource: string): boolean {
  let root = expression
  while (t.isMemberExpression(root) || t.isOptionalMemberExpression(root)) root = root.object
  if (root === expression || !t.isIdentifier(root)) return false
  const name = root.name.replace(/\$/gu, '\\$&')
  return new RegExp(
    String.raw`(?:const|let|var)\s+${name}\s*(?::[^=]+)?=\s*(?:use(?!\w*Store\b)[A-Z]\w*\s*[(<]|\{[^}]*\b(?:ref|computed|shallowRef|toRef|customRef)\s*[(<])`,
    'u',
  ).test(fullSource)
}

/** The compiler drops `v-pre` from the parsed props, so read the opening tag itself. */
function hasVPre(source: string): boolean {
  const openingTag = /^<(?:"[^"]*"|'[^']*'|[^'">])*>/u.exec(source)?.[0] ?? ''
  return /\sv-pre(?=[\s=/>])/u.test(openingTag.replace(/"[^"]*"|'[^']*'/gu, ''))
}

function addTextCandidate(
  node: any,
  blockStart: number,
  fullSource: string,
  filePath: string,
  parentTag: string | null,
  results: ExtractedCandidate[],
  lineIndex: SourceIndex,
): void {
  // Vue decodes entities in `node.content` (`&amp;` → `&`) while `loc.source`
  // keeps them, so the range comes from the source and only `value` is decoded.
  const { range, value } = visibleSpan([node], blockStart)
  if (!isVisibleText(value) || isTechnicalValue(value)) return
  const context = parentTag ? `tag:${parentTag.toLowerCase()}` : 'text-node'
  results.push(
    createCandidate({
      value,
      raw: fullSource.slice(range.start, range.end),
      range,
      fullSource,
      lineIndex,
      filePath,
      context,
      category: categoryForTag(parentTag, value),
      transform: 'vue-template-text',
    }),
  )
}

function addInterpolationCandidate(
  node: any,
  blockStart: number,
  fullSource: string,
  filePath: string,
  results: ExtractedCandidate[],
  diagnostics: Diagnostic[],
  lineIndex: SourceIndex,
): void {
  // `{{ 'hardcoded' }}` and `{{ cond ? 'a' : 'b' }}` contain extractable literals.
  const expressionSource: string | undefined = node.content?.loc?.source ?? node.content
  if (typeof expressionSource !== 'string' || !expressionSource) return
  let expression: any
  try {
    expression = parseExpression(expressionSource, {
      plugins: ['typescript'],
    })
  } catch (error) {
    diagnostics.push({
      severity: 'info',
      code: 'E_UNSUPPORTED_TRANSFORM',
      message: safeMessage(error),
      filePath,
    })
    return
  }
  const literals: TemplateLiteralText[] = []
  const skippedTemplate = collectStringLiterals(expression, literals)
  if (skippedTemplate) {
    diagnostics.push({
      severity: 'info',
      code: 'E_UNSUPPORTED_TRANSFORM',
      message: 'Template literal mixes text into its values; left unchanged',
      filePath,
    })
  }
  const baseOffset: number | undefined = node.content?.loc?.start?.offset
  if (baseOffset === undefined) return
  for (const literal of literals) {
    if (!isVisibleText(literal.value) || isTechnicalValue(literal.value)) continue
    const start = blockStart + baseOffset + literal.start
    const end = blockStart + baseOffset + literal.end
    results.push(
      createCandidate({
        value: literal.value,
        raw: fullSource.slice(start, end),
        range: { start, end },
        fullSource,
        lineIndex,
        filePath,
        context: 'interpolation:string',
        category: 'label',
        transform: 'vue-template-attribute',
      }),
    )
  }
}

interface TemplateLiteralText {
  value: string
  start: number
  end: number
}

/**
 * Collect text that the expression renders. Returns true when a template
 * literal had to be left out because one of its values holds text of its own.
 */
function collectStringLiterals(node: any, out: TemplateLiteralText[]): boolean {
  if (node.type === 'StringLiteral') {
    out.push({ value: node.value, start: node.start, end: node.end })
    return false
  }
  if (node.type === 'TemplateLiteral') {
    if (!node.quasis.some((quasi: any) => isVisibleText(quasi.value.cooked ?? quasi.value.raw)))
      return false
    if (!node.expressions.every(isPlainValue)) return true
    out.push({ value: renderTemplateLiteral(node), start: node.start, end: node.end })
    return false
  }
  let skippedTemplate = false
  for (const child of renderedChildren(node)) {
    if (collectStringLiterals(child, out)) skippedTemplate = true
  }
  return skippedTemplate
}

function addAttributeCandidate(
  node: any,
  tag: string | null,
  blockStart: number,
  fullSource: string,
  filePath: string,
  results: ExtractedCandidate[],
  lineIndex: SourceIndex,
): void {
  const rawName: string | undefined = typeof node.name === 'string' ? node.name : undefined
  const attributeName: string | undefined =
    rawName !== undefined ? normalizeAttributeName(rawName) : undefined
  if (!attributeName || !isUserFacingAttribute(attributeName, tag) || !node.value?.loc) return
  const raw = node.value.loc.source as string
  const quote = raw[0]
  const valueRaw = quote === '"' || quote === "'" ? raw.slice(1, -1) : raw
  const value = typeof node.value.content === 'string' ? node.value.content : valueRaw
  if (!isVisibleText(value) || isTechnicalValue(value)) return
  if (looseTextAttributes.has(attributeName) && !looksLikeProse(value)) return
  const range = {
    start: blockStart + node.loc.start.offset,
    end: blockStart + node.loc.end.offset,
  }
  results.push(
    createCandidate({
      value,
      raw: fullSource.slice(range.start, range.end),
      range,
      fullSource,
      lineIndex,
      filePath,
      context: `attribute:${node.name}`,
      category: 'label',
      transform: 'vue-template-attribute',
    }),
  )
}

const contextAttribute = /^[A-Za-z][A-Za-z0-9_-]*$/u

function addDirectiveCandidate(
  node: any,
  tag: string | null,
  blockStart: number,
  fullSource: string,
  filePath: string,
  results: ExtractedCandidate[],
  diagnostics: Diagnostic[],
  lineIndex: SourceIndex,
): void {
  const expressionSource = node.exp?.loc?.source
  const directive = String(node.name)
  if (!expressionSource || /^(?:else-if|for|if|model|show|slot)$/u.test(directive)) return
  const report = (message: string): void => {
    const position = lineIndex.positionAt(blockStart + node.loc.start.offset)
    diagnostics.push({
      severity: 'info',
      code: 'E_UNSUPPORTED_TRANSFORM',
      message,
      filePath,
      lineNumber: position.line,
      columnNumber: position.column,
    })
  }
  let expression: t.Expression
  try {
    expression = parseExpression(expressionSource, { plugins: ['typescript'] })
  } catch (error) {
    if (directive === 'bind' || directive === 'text') report(safeMessage(error))
    return
  }

  const argument: string | undefined = node.arg?.isStatic ? node.arg.loc.source.trim() : undefined
  const isBind = directive === 'bind' && (!node.arg || node.arg.isStatic)
  // `v-tooltip="'Save'"`, `v-c-popover="{ content: '…' }"`.
  const isHint = /(?:^|-)(?:popover|tooltip)$/u.test(directive)
  const isText =
    directive === 'text' ||
    (isBind && argument !== undefined && isUserFacingAttribute(argument, tag))

  const literals: TemplateLiteralText[] = []
  const skippedTemplate = (isText || isHint) && collectStringLiterals(expression, literals)
  const needsProse =
    isHint || (isBind && looseTextAttributes.has(normalizeAttributeName(argument ?? '')))
  const found = needsProse ? literals.filter(({ value }) => looksLikeProse(value)) : literals
  if (isBind || isHint) collectObjectText(expression, found, isHint)

  if (skippedTemplate) report('Template literal mixes text into its values; left unchanged')
  else if (found.length === 0 && holdsLooseText(expression))
    report(`Text in ${node.rawName ?? `v-${directive}`} is not extracted; translate it by hand`)

  const context =
    directive === 'text'
      ? 'directive:v-text'
      : `attribute:${contextAttribute.test(argument ?? '') ? argument : directive}`
  const baseOffset = blockStart + node.exp.loc.start.offset
  for (const literal of found) {
    if (!isVisibleText(literal.value) || isTechnicalValue(literal.value)) continue
    const range = { start: baseOffset + literal.start, end: baseOffset + literal.end }
    results.push(
      createCandidate({
        value: literal.value,
        raw: fullSource.slice(range.start, range.end),
        range,
        fullSource,
        lineIndex,
        filePath,
        context,
        category: 'label',
        transform: 'vue-template-attribute',
      }),
    )
  }
}

/** Text under `label`-like keys of bound objects: `:items="[{ label: 'All', value: 'all' }]"`. */
function collectObjectText(node: t.Node, out: TemplateLiteralText[], isHint: boolean): void {
  if (t.isArrayExpression(node)) {
    for (const element of node.elements) if (element) collectObjectText(element, out, isHint)
  } else if (t.isObjectExpression(node)) {
    for (const property of node.properties) {
      if (!t.isObjectProperty(property)) continue
      const name = propertyName(property)
      if (
        name &&
        (isUserFacingVariable(name) || (isHint && (name === 'content' || name === 'value')))
      ) {
        const literals: TemplateLiteralText[] = []
        collectStringLiterals(property.value, literals)
        out.push(
          ...literals.filter(
            ({ value }) => looksLikeProse(value) && !namesDataField(node, name, value),
          ),
        )
      }
      collectObjectText(property.value, out, isHint)
    }
  } else {
    for (const child of renderedChildren(node)) collectObjectText(child, out, isHint)
  }
}

/** True when a string that reads like text sits where the scanner does not extract it. */
function holdsLooseText(expression: t.Expression): boolean {
  const logic = new Set<t.Node>()
  let found = false
  t.traverseFast(expression, (node) => {
    if (t.isBinaryExpression(node) && node.operator !== '+') logic.add(node.left).add(node.right)
    if (t.isCallExpression(node) && isTranslationCalleeName(calleeName(node.callee)))
      for (const argument of node.arguments) logic.add(argument)
    if (t.isStringLiteral(node) && !logic.has(node))
      found ||= looksLikeProse(node.value) && !isTechnicalValue(node.value)
  })
  return found
}

function createCandidate(input: {
  value: string
  raw: string
  range: { start: number; end: number }
  fullSource: string
  lineIndex: SourceIndex
  filePath: string
  context: string
  category: FindingCategory
  transform: 'vue-template-text' | 'vue-template-attribute'
}): ExtractedCandidate {
  const start = input.lineIndex.positionAt(input.range.start)
  const end = input.lineIndex.positionAt(input.range.end)
  return {
    value: input.value,
    raw: input.raw,
    range: input.range,
    lineNumber: start.line,
    columnNumber: start.column,
    endLineNumber: end.line,
    endColumnNumber: end.column,
    context: input.context,
    category: input.category,
    transform: input.transform,
  }
}

function toParsedBlock(
  content: string,
  start: number,
  lang?: string,
  setup = false,
): ParsedVueBlock {
  return { content, start, end: start + content.length, lang, setup }
}

function componentNameFromFile(filePath: string): string {
  const rawName =
    filePath
      .split(/[\\/]/u)
      .at(-1)
      ?.replace(/\.[^.]+$/u, '') ?? 'Component'
  // `my-component.vue` → `MyComponent`-style scope; fall back to sanitized name.
  const pascal = rawName
    .split(/[-_]+/u)
    .map((part) => (part ? part[0]!.toUpperCase() + part.slice(1) : ''))
    .join('')
  const safe = /^[A-Za-z][A-Za-z0-9]*$/u.test(pascal) ? pascal : 'Component'
  return safe.slice(0, 100)
}

async function loadVueCompiler(): Promise<VueCompiler> {
  compilerPromise ??= Promise.all([import('@vue/compiler-sfc'), import('@vue/compiler-dom')])
    .then(([sfc, dom]) => ({
      parseSfc: sfc.parse,
      parseTemplate: dom.parse,
      NodeTypes: dom.NodeTypes,
    }))
    .catch((error: unknown) => {
      // A failed optional-peer import must not poison later scans (e.g. after install).
      compilerPromise = undefined
      throw error
    })
  return compilerPromise
}
