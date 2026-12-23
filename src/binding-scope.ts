import type * as t from '@babel/types'
import { traverse } from './babel-compat.js'

/** A translation function the source already declares. */
export interface ExistingBinding {
  name: string
  identifier: t.Identifier
  /** End offset of the declaration, in the same AST coordinates. */
  declaredUntil: number
}

/**
 * True when `binding` is initialized before, and not shadowed at, every offset.
 * Offsets are AST coordinates of the strings that will call the binding.
 */
export function isUsableAt(ast: t.File, binding: ExistingBinding, offsets: number[]): boolean {
  if (offsets.some((offset) => offset < binding.declaredUntil)) return false
  let usable = true
  traverse(ast, {
    'StringLiteral|TemplateLiteral|JSXText'(path: import('@babel/traverse').NodePath) {
      const { start, end } = path.node
      if (typeof start !== 'number' || typeof end !== 'number') return
      if (!offsets.some((offset) => offset >= start && offset < end)) return
      if (path.scope.getBinding(binding.name)?.identifier !== binding.identifier) usable = false
    },
  })
  return usable
}
