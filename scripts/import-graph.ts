/**
 * import 图门禁扫描器（A2，结构治理 2026-12-09；**ratchet 9：禁止新增循环值边**）。
 *
 * 出身正名：初版扫描器（`.tmp/import-graph.mjs`，2026-12-09 基线快照）是**单边口径**——
 * 把所有 import 计为一边，把两枚「值边环」报进治理 §0。A1-1 双边口径复判定谳两枚皆
 * **类型边环**（运行时零残环，`8f6e4e0` 同机制）：
 *   ① `session-state.ts:24` `import type { GraphPruneRecord } from './prune-tx.js'`（回指边纯 type，
 *      正向 `prune-tx.ts:20` notePrunedNode 值边——发布形 lib/session-state.js 零 prune-tx import 实证）；
 *   ② `session-lifecycle.ts:30` `import type { ArgpConfig } from './argp-engine.js'`（头注自载
 *      「type-only：编译期擦除，无运行时环」——手术早已做过；lib/session-lifecycle.js 仅存 '[argp-engine]' 字符串字面）。
 * ⇒ **A1 手术面=空**（治理原文「纯类型环可豁免」），本器即 A1 收口的机器面。
 * 名册随批（2.5.0 刀⑤）：engine-plan ⇒ session-lifecycle 新增 rebindAfter 值边，把 ②
 * 二员环并为三员 SCC（argp-engine ↔ engine-plan ↔ session-lifecycle）——环内唯一类型边
 * 仍是 ② 那枚 type ArgpConfig ⇒ 值环恒 0，名册枚数不变。
 *
 * 双边口径（emit 语义决定，非风格）：
 *   值边 = 至少一个非 type 修饰的运行时结合（含默认/命名空间/副作用 import、动态 import()、
 *          值 re-export `export {} from`/`export * from`）；
 *   类型边 = 全部结合均带 type 修饰（`import type` 形或逐结合 `type` 内联形、`export type {} from`）
 *          ——tsc emit 逐 import 擦除 ⇒ 不构成运行时环。
 *   限制如实入账：`import x = require()` 不识别（全仓零出现）。
 *
 * 判定：值边子图 SCC（Tarjan）= 运行时循环依赖 ⇒ 红（白名单外）；并图 SCC 中非值环者 =
 * 类型边环名册（豁免但如实报出——名册漂移须主动入账，杜绝四个月后误诊复发）。
 * 白名单 `scripts/import-graph-allowlist.json`（当前 **[] 空**）：只放已论证的暂态值环，
 * 条目= SCC 成员排序后以 ' ↔ ' 连接；白名单里对不上现环的条目 ⇒ WARN（死条目，清理信号）不红。
 *
 * 跑法：`npm run graph`（--check，进 check 链与 CI）；不带旗标 = 全图摘要（节点/双边计数/
 * 类型环名册/fan-in·fan-out 顶——§0 基线快照的再生器）。`--dir`/`--allowlist` 为测试注入口。
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export interface Edge { from: string; to: string; kind: 'value' | 'type' }
export interface GraphReport {
  files: number
  valueEdges: number
  typeEdges: number
  /** 值环 = 值边子图 SCC（成员升序 join ' ↔ '）；空 = ratchet 9 绿。 */
  valueCycles: string[]
  /** 类型边环名册：并图 SCC 中非值环者（豁免面，漂移须入账）。 */
  typeCycles: string[]
  fanIn: Map<string, number>
  fanOut: Map<string, number>
}

// ---------- 采集 ----------

function walkTs(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name)
    const st = statSync(abs)
    if (st.isDirectory()) out.push(...walkTs(abs))
    else if (name.endsWith('.ts') && !name.endsWith('.d.ts')) out.push(abs)
  }
  return out
}

/** './x.js' / './factor/engine.js' ⇒ 'x' / 'factor/engine'（模块 id = 目录相对、无扩展名）。 */
function resolveLocal(spec: string): string | null {
  if (!spec.startsWith('.')) return null
  return path.posix.normalize(spec.replace(/^\.\//, '')).replace(/\.js$/, '')
}

const RE_FROM_BLOCK = /(?:^|\n)[ \t]*import\s+(type\s+)?([\s\S]*?)\s*from\s*['"]([^'"]+)['"]/g
const RE_SIDE_EFFECT = /(?:^|\n)[ \t]*import\s*['"]([^'"]+)['"]/g
const RE_EXPORT_FROM = /(?:^|\n)[ \t]*export\s+(type\s+)?(\{[\s\S]*?\}|\*)\s*from\s*['"]([^'"]+)['"]/g
const RE_DYNAMIC = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g

/** 结合表面是否全为类型：'{' 内逐顶层逗号项都带 type 前缀；无花括号（默认/命名空间）= 值。 */
function allTypeBindings(clause: string): boolean {
  const m = /\{([\s\S]*)\}/.exec(clause)
  if (!m) return false
  const items = m[1].split(',').map((s) => s.trim()).filter(Boolean)
  if (items.length === 0) return true
  return items.every((it) => /^type\s/.test(it))
}

/** 单文件提边：逐 import/export-from/副作用/动态形态，按 emit 语义分型。 */
export function extractEdges(fileId: string, src: string): Edge[] {
  const edges: Edge[] = []
  const push = (spec: string, kind: 'value' | 'type') => {
    const to = resolveLocal(spec)
    if (to !== null && to !== fileId) edges.push({ from: fileId, to, kind })
  }
  for (const m of src.matchAll(RE_FROM_BLOCK)) {
    const [, typeKw, clause] = m
    const typeOnly = Boolean(typeKw) || (!/\bdefault\b/.test(clause) && allTypeBindings(clause))
    push(m[3], typeOnly ? 'type' : 'value')
  }
  for (const m of src.matchAll(RE_SIDE_EFFECT)) push(m[1], 'value')
  for (const m of src.matchAll(RE_EXPORT_FROM)) {
    const typeOnly = Boolean(m[1]) || (m[2].startsWith('{') && allTypeBindings(m[2]))
    push(m[3], typeOnly ? 'type' : 'value')
  }
  for (const m of src.matchAll(RE_DYNAMIC)) push(m[1], 'value')
  return edges
}

export function buildGraph(rootDir: string): { edges: Edge[]; files: number } {
  const abs = walkTs(rootDir)
  const ids = abs.map((f) => path.relative(rootDir, f).replace(/\\/g, '/').replace(/\.ts$/, ''))
  const idSet = new Set(ids)
  const edges: Edge[] = []
  for (let i = 0; i < abs.length; i++) {
    for (const e of extractEdges(ids[i], readFileSync(abs[i], 'utf8'))) {
      if (idSet.has(e.to)) edges.push(e)
    }
  }
  return { edges, files: abs.length }
}

// ---------- 判环 ----------

/** Tarjan SCC；返回成员数 >1 或自环的强连通分量（成员升序）。 */
function sccs(nodes: string[], adj: Map<string, string[]>): string[][] {
  const index = new Map<string, number>()
  const low = new Map<string, number>()
  const onStack = new Set<string>()
  const stack: string[] = []
  const out: string[][] = []
  let counter = 0
  const strongConnect = (v: string): void => {
    index.set(v, counter); low.set(v, counter); counter++
    stack.push(v); onStack.add(v)
    for (const w of adj.get(v) ?? []) {
      if (!index.has(w)) { strongConnect(w); low.set(v, Math.min(low.get(v)!, low.get(w)!)) }
      else if (onStack.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!))
    }
    if (low.get(v) === index.get(v)) {
      const comp: string[] = []
      let w = ''
      do { w = stack.pop()!; onStack.delete(w); comp.push(w) } while (w !== v)
      if (comp.length > 1) out.push(comp.sort())
    }
  }
  for (const n of nodes) if (!index.has(n)) strongConnect(n)
  return out
}

const keyOf = (comp: string[]): string => comp.join(' ↔ ')

export function analyze(rootDir: string): GraphReport {
  const { edges, files } = buildGraph(rootDir)
  const pairKind = new Map<string, 'value' | 'type'>()
  for (const e of edges) {
    const k = `${e.from}\u0000${e.to}`
    if (e.kind === 'value' || !pairKind.has(k)) pairKind.set(k, e.kind)
  }
  const nodes = new Set<string>()
  for (const e of edges) { nodes.add(e.from); nodes.add(e.to) }
  const valueAdj = new Map<string, string[]>()
  const unionAdj = new Map<string, string[]>()
  const fanIn = new Map<string, number>()
  const fanOut = new Map<string, number>()
  const pushAdj = (adj: Map<string, string[]>, a: string, b: string) => {
    if (!adj.has(a)) adj.set(a, [])
    adj.get(a)!.push(b)
  }
  for (const [k, kind] of pairKind) {
    const [a, b] = k.split('\u0000')
    nodes.add(a); nodes.add(b)
    pushAdj(unionAdj, a, b)
    fanOut.set(a, (fanOut.get(a) ?? 0) + 1)
    fanIn.set(b, (fanIn.get(b) ?? 0) + 1)
    if (kind === 'value') pushAdj(valueAdj, a, b)
  }
  const nodeList = [...nodes].sort()
  const valueCycles = sccs(nodeList, valueAdj).map(keyOf)
  const isValueCycle = new Set(valueCycles)
  const typeCycles = sccs(nodeList, unionAdj).map(keyOf).filter((k) => !isValueCycle.has(k))
  let valueEdges = 0; let typeEdges = 0
  for (const kind of pairKind.values()) kind === 'value' ? valueEdges++ : typeEdges++
  return { files, valueEdges, typeEdges, valueCycles, typeCycles, fanIn, fanOut }
}

// ---------- CLI ----------

export interface CheckOutcome { red: string[]; warn: string[]; report: GraphReport }

export function checkAllowlist(rootDir: string, allowlistPath: string): CheckOutcome {
  const report = analyze(rootDir)
  const allow: string[] = existsSync(allowlistPath) ? JSON.parse(readFileSync(allowlistPath, 'utf8')) : []
  const allowSet = new Set(allow)
  const red = report.valueCycles.filter((c) => !allowSet.has(c))
  const live = new Set(report.valueCycles)
  const warn = allow.filter((a) => !live.has(a)).map((a) => `白名单死条目（对不上现值环，清理信号）: ${a}`)
  return { red, warn, report }
}

function main(): void {
  const argv = process.argv.slice(2)
  const here = path.dirname(fileURLToPath(import.meta.url))
  const repoRoot = path.resolve(here, '..')
  const dirArg = argv.find((a) => a.startsWith('--dir='))
  const allowArg = argv.find((a) => a.startsWith('--allowlist='))
  const rootDir = dirArg ? path.resolve(repoRoot, dirArg.slice(6)) : path.join(repoRoot, 'src')
  const allowlist = allowArg ? (path.isAbsolute(allowArg.slice(12)) ? allowArg.slice(12) : path.join(repoRoot, allowArg.slice(12))) : path.join(here, 'import-graph-allowlist.json')
  if (argv.includes('--check')) {
    const { red, warn, report } = checkAllowlist(rootDir, allowlist)
    console.log(`[import-graph] ratchet 9：${report.files} 模块｜值边 ${report.valueEdges}｜类型边 ${report.typeEdges}｜值环 ${report.valueCycles.length}（白名单外 ${red.length}）｜类型边环名册 ${report.typeCycles.length}`)
    for (const c of report.typeCycles) console.log(`  类型环（豁免） ${c}`)
    for (const c of red) console.log(`  红·值环 ${c} ⇒ 依赖倒置消解或（经裁定）入白名单`)
    for (const w of warn) console.log(`  WARN ${w}`)
    if (red.length > 0) process.exitCode = 1
    return
  }
  const report = analyze(rootDir)
  const top = (m: Map<string, number>, n: number) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${k}=${v}`).join(' ')
  console.log(`[import-graph] ${report.files} 模块｜值边 ${report.valueEdges}｜类型边 ${report.typeEdges}｜值环 ${report.valueCycles.length}｜类型边环名册 ${report.typeCycles.length}`)
  for (const c of report.typeCycles) console.log(`  类型环（豁免） ${c}`)
  console.log(`  fan-out 顶：${top(report.fanOut, 5)}`)
  console.log(`  fan-in 顶：${top(report.fanIn, 5)}`)
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) main()
