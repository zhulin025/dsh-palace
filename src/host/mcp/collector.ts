/** 只读取静态字面量；不运行收集器脚本、不加载它引用的图片或网页。 */
import { readFileSync } from 'node:fs'
import ts from 'typescript'
export interface CollectorProject { id: string; title: string; sub: string; category: string; tags: string[]; desc: string; path: string; image: string; group: string }
export function parseCollector(file: string): { projects: CollectorProject[]; groups: string[] } {
  const html = readFileSync(file, 'utf8')
  const found: Record<string, unknown> = {}
  const literal = (node: ts.Expression): unknown => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
    if (ts.isNumericLiteral(node)) return Number(node.text)
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false
    if (node.kind === ts.SyntaxKind.NullKeyword) return null
    if (ts.isArrayLiteralExpression(node)) return node.elements.map(n => literal(n))
    if (ts.isObjectLiteralExpression(node)) {
      const result: Record<string, unknown> = Object.create(null)
      for (const p of node.properties) {
        if (!ts.isPropertyAssignment(p) || (!ts.isIdentifier(p.name) && !ts.isStringLiteral(p.name))) throw new Error('收集器只能包含静态项目数据')
        result[p.name.text] = literal(p.initializer)
      }
      return result
    }
    throw new Error('收集器数据包含可执行表达式，未导入')
  }
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    const source = ts.createSourceFile('collector.js', match[1], ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
    for (const statement of source.statements) {
      if (!ts.isVariableStatement(statement)) continue
      for (const decl of statement.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && ['PROJECTS', 'GROUP_META'].includes(decl.name.text) && decl.initializer) found[decl.name.text] = literal(decl.initializer)
      }
    }
  }
  if (!Array.isArray(found.PROJECTS)) throw new Error('没有找到 PROJECTS 静态数组')
  const text = (v: unknown) => typeof v === 'string' ? v : ''
  const projects = found.PROJECTS.map((p: any) => {
    if (!p || !text(p.id) || !text(p.title)) throw new Error('项目缺少编号或标题')
    return { id: p.id, title: p.title, sub: text(p.sub), category: text(p.category), tags: Array.isArray(p.tags) ? p.tags.filter((x: unknown) => typeof x === 'string') : [], desc: text(p.desc), path: text(p.path), image: text(p.image), group: text(p.group) }
  })
  if (new Set(projects.map(p => p.id)).size !== projects.length) throw new Error('收集器项目编号重复')
  const groups = Array.isArray(found.GROUP_META) ? found.GROUP_META.map((g: any) => text(g?.name)).filter(Boolean) : []
  return { projects, groups }
}
