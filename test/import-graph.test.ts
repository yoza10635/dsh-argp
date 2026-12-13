/**
 * A2 import 图门禁锁面（ratchet 9，结构治理 2026-12-09）。
 *
 * 病理定谳在前：初版单边口径扫描器把两枚类型边环（`session-state:24 import type GraphPruneRecord`、
 * `session-lifecycle:30 import type ArgpConfig`——后者头注自载「编译期擦除，无运行时环」）误诊为
 * 值边环，A1 手术面险些凭空造出。本锁面把「双边口径判据」与「真图现状」双双钉死：
 *   IG1 逐 import 形态按 emit 语义分型；IG2 值环判红+白名单豁免+死条目 WARN；
 *   IG3 类型边环（环一拓扑）豁免不计值环；IG4 真 src 图值环 0（ratchet 9 自锁）+ 类型环名册恰两枚。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { extractEdges, analyze, checkAllowlist } from '../scripts/import-graph.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(HERE, '..', 'src')
const ALLOWLIST = path.join(HERE, '..', 'scripts', 'import-graph-allowlist.json')

test('IG1 提边按 emit 语义逐形态分型（type/值/re-export/动态）', () => {
  const cases: [string, ('value' | 'type')[]][] = [
    ["import type { A } from './x.js'", ['type']],
    ["import { type A, type B } from './x.js'", ['type']],
    ["import { A, type B } from './x.js'", ['value']],
    ["import def from './x.js'", ['value']],
    ["import * as ns from './x.js'", ['value']],
    ["import {\n  type A,\n  type B,\n} from './x.js'", ['type']],
    ["import './x.js'", ['value']],
    ["export { X } from './x.js'", ['value']],
    ["export type { X } from './x.js'", ['type']],
    ["export { type X } from './x.js'", ['type']],
    ["export * from './x.js'", ['value']],
    ["const m = await import('./x.js')", ['value']],
  ]
  for (const [src, kinds] of cases) {
    const edges = extractEdges('a', src)
    assert.deepEqual(edges.map((e) => [e.to, e.kind]), [['x', kinds[0]] as [string, 'value' | 'type']], src)
  }
  assert.deepEqual(extractEdges('a', "import type { A } from '@deepseek-ai/dsh-session'"), [], '外部包不进图')
  assert.deepEqual(extractEdges('a', "import { B } from './a.js'"), [], '自环引用去边')
})

test('IG2 值环判红 + 白名单豁免 + 死条目 WARN', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'import-graph-'))
  try {
    writeFileSync(path.join(root, 'a.ts'), "import { b } from './b.js'\nexport const a = 1\nconst _ = b\n")
    writeFileSync(path.join(root, 'b.ts'), "import { a } from './a.js'\nexport const b = 2\nconst _ = a\n")
    const rep = analyze(root)
    assert.deepEqual(rep.valueCycles, ['a ↔ b'])
    const allow = path.join(root, 'allow.json')
    writeFileSync(allow, '[]')
    assert.deepEqual([checkAllowlist(root, allow).red, checkAllowlist(root, allow).warn.length], [['a ↔ b'], 0])
    writeFileSync(allow, JSON.stringify(['a ↔ b']))
    assert.deepEqual([checkAllowlist(root, allow).red, checkAllowlist(root, allow).warn.length], [[], 0])
    writeFileSync(allow, JSON.stringify(['a ↔ b', 'ghost ↔ ring']))
    assert.deepEqual([checkAllowlist(root, allow).red.length, checkAllowlist(root, allow).warn.length], [0, 1])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('IG3 类型边环（环一拓扑）豁免，不计值环', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'import-graph-'))
  try {
    // prune-tx → session-state 值边 + 回指 import type——真实环一形状
    writeFileSync(path.join(root, 'tx.ts'), "import { note } from './state.js'\nexport const tx = (): unknown => note\n")
    writeFileSync(path.join(root, 'state.ts'), "import type { Tx } from './tx.js'\nexport type Tx = number\nexport const note = 1\n")
    const rep = analyze(root)
    assert.deepEqual(rep.valueCycles, [])
    assert.deepEqual(rep.typeCycles, ['state ↔ tx'])
    const allow = path.join(root, 'allow.json')
    writeFileSync(allow, '[]')
    assert.equal(checkAllowlist(root, allow).red.length, 0)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('IG4 真 src 图：值环 0（ratchet 9 自锁）+ 类型边环名册恰两枚', () => {
  const rep = analyze(SRC)
  assert.deepEqual(rep.valueCycles, [], 'ratchet 9：值边循环——新增必须先过依赖倒置或经裁定入白名单')
  // 名册=A1 定谳面（治理 §A1）：漂移须主动入账——新增类型环同样过「交互声明」纪律。
  // 2.5.0 刀⑤：engine-plan⇒session-lifecycle rebindAfter 值边把旧二员环
  // argp-engine↔session-lifecycle 并为三员 SCC（环内唯一类型边 session-lifecycle⇒argp-engine
  // type ArgpConfig 不变 ⇒ 仍属类型边环豁免面；值环恒 0，见 import-graph.ts 头注随批）。
  assert.deepEqual([...rep.typeCycles].sort(), ['argp-engine ↔ engine-plan ↔ session-lifecycle', 'prune-tx ↔ session-state'])
  const { red } = checkAllowlist(SRC, ALLOWLIST)
  assert.deepEqual(red, [], 'npm run graph 同判据自锁')
})
