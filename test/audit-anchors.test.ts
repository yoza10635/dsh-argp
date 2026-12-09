/**
 * B3 锚点生成器锁面（结构治理 2026-12-09）。
 *
 * 生成器是「人工只校对位移项」纪律的裁判本身——它误报会把人校对去处的方向带偏，
 * 它漏报等于纪律空转，故判据面（解析/绑定/出列/三红/文档编辑分界）逐枚入锁。
 * 夹具走临时目录 + opts 注入，零真实文档依赖（真实快照在本地文档区，CI 与旧线不可见）。
 *   AA1 全形锚四形态解析；AA2 裸锚同行绑定/链式/三类反例（全角冒号、时间戳）；
 *   AA3 别名表与 docs 面；AA4 宿主面按段出列不判红；AA5 generate⇒check 自洽 0 红；
 *   AA6 行漂 MOVED+建议行号；AA7 文件缩短 OUT-OF-RANGE；AA8 文档编辑只进增删账 +
 *   basename 多候选任一吻合即绿。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { scanRefs, resolveFile, listTrackedFiles, generate, check, snippetAt, type Opts } from '../scripts/audit-anchors.ts'

/** 行内容带行号指纹（`L07 …`），行漂后 snippet 逐字可寻。 */
const fileBody = (n: number, tag: string): string =>
  Array.from({ length: n }, (_, i) => `L${String(i + 1).padStart(2, '0')} ${tag} body`).join('\n') + '\n'

function fixture(): { root: string; dispose: () => void } {
  const root = mkdtempSync(path.join(tmpdir(), 'audit-anchors-'))
  const put = (rel: string, body: string) => {
    const abs = path.join(root, rel)
    mkdirSync(path.dirname(abs), { recursive: true })
    writeFileSync(abs, body)
  }
  put('src/alpha.ts', fileBody(30, 'alpha'))
  put('src/nested/beta.ts', fileBody(20, 'beta'))
  put('bench/gamma2.ts', fileBody(10, 'gamma-bench'))
  put('test/gamma2.ts', fileBody(10, 'gamma-test'))
  put('scripts/tool.mjs', fileBody(5, 'tool'))
  put('CHANGELOG.md', fileBody(8, 'changelog'))
  put('docs/design-2.0-factor-engine.md', fileBody(12, 'design'))
  put('docs/notes.md', '')
  return { root, dispose: () => rmSync(root, { recursive: true, force: true }) }
}
const putDoc = (root: string, body: string) => writeFileSync(path.join(root, 'docs/notes.md'), body)
const optsOf = (root: string): Opts => ({ root, docs: ['docs/notes.md'], snapshot: path.join(root, 'snap.json') })

test('AA1 全形锚四形态解析（前缀/basename 兜底/反引号隔冒号/行段）', () => {
  const { root, dispose } = fixture()
  try {
    const docBody = [
      'src/alpha.ts:12 一处',
      'beta.ts:3-5 basename 兜底',
      '`alpha.ts`:7 反引号隔冒号',
      'scripts/tool.mjs：4 全角冒号全形',
    ].join('\n')
    putDoc(root, docBody)
    const refs = scanRefs(docBody, 'docs/notes.md')
    assert.equal(refs.length, 4)
    assert.deepEqual(refs.map((r) => [r.fileTok, r.start, r.end]), [
      ['src/alpha.ts', 12, 12], ['beta.ts', 3, 5], ['alpha.ts', 7, 7], ['scripts/tool.mjs', 4, 4],
    ])
    const files = new Set(listTrackedFiles(root))
    assert.equal(resolveFile('beta.ts', files).path, 'src/nested/beta.ts')
    assert.equal(resolveFile('alpha.ts', files).path, 'src/alpha.ts')
    const snap = generate(optsOf(root))
    assert.equal(snap.entries.length, 4)
    assert.equal(snap.entries.find((e) => e.fileTok === 'beta.ts')!.resolved, 'src/nested/beta.ts')
    assert.deepEqual(snippetAt(fileBody(30, 'alpha').split('\n'), 3, 4), 'L03 alpha body\nL04 alpha body')
  } finally { dispose() }
})

test('AA2 裸锚同行绑定与链式；全角裸形/时间戳/全形吃段不吃裸', () => {
  const { root, dispose } = fixture()
  try {
    const refs = scanRefs([
      'alpha.ts:1-3、门 :5-7 同门第二锚',
      ':2/:4/:6 行首饰链',
      '15:02 时刻与状态：123 与 tests：510 全不作锚',
      'beta.ts 提及无冒号，下一行裸锚不跨行绑定',
      ':9',
    ].join('\n'), 'docs/notes.md')
    const byLine = new Map<number, { tok: string | null; start: number }[]>()
    for (const r of refs) byLine.set(r.line, [...(byLine.get(r.line) ?? []), { tok: r.fileTok, start: r.start }])
    assert.deepEqual(byLine.get(1), [{ tok: 'alpha.ts', start: 1 }, { tok: 'alpha.ts', start: 5 }])
    assert.deepEqual(byLine.get(2), [{ tok: null, start: 2 }, { tok: null, start: 4 }, { tok: null, start: 6 }])
    assert.ok(!byLine.has(3), 'AA2 反例面混进了锚')
    assert.deepEqual(byLine.get(5), [{ tok: null, start: 9 }]) // 裸锚不跨行继承 ⇒ unbound 桶
    void root
  } finally { dispose() }
})

test('AA3 别名表锚与 docs 面解析', () => {
  const { root, dispose } = fixture()
  try {
    const files = new Set(listTrackedFiles(root))
    assert.equal(resolveFile('CHANGELOG', files).path, 'CHANGELOG.md')
    assert.equal(resolveFile('design-2.0', files).path, 'docs/design-2.0-factor-engine.md')
    putDoc(root, [
      'CHANGELOG:2-3 别名行段',
      'design-2.0:5 docs 面锚',
      'notes.md:1 自指',
    ].join('\n'))
    const snap = generate(optsOf(root))
    assert.equal(snap.entries.length, 3)
    assert.deepEqual(snap.entries.map((e) => e.resolved), ['CHANGELOG.md', 'docs/design-2.0-factor-engine.md', 'docs/notes.md'])
    assert.ok(snap.entries[0].snippet.startsWith('L02') && snap.entries[1].snippet.startsWith('L05'))
  } finally { dispose() }
})

test('AA4 宿主/构建产物面按段出列，文件缺位不判红', () => {
  const { root, dispose } = fixture()
  try {
    const files = new Set(listTrackedFiles(root))
    for (const tok of ['lib/index.js', 'dsh-session-format-v3-to-v4/lib/index.js', 'node_modules/x/index.ts', 'packages/compaction/compaction/src/index.ts', 'types/surface.js', 'gen/mod.py']) {
      assert.equal(resolveFile(tok, files).kind, 'external', tok)
    }
    putDoc(root, 'lib/index.js:989 宿主库\npackages/compaction/compaction/src/index.ts:119-192 宿主 monorepo\ngen/mod.py:336 仓外评测\n')
    const snap = generate(optsOf(root))
    assert.equal(snap.entries.length, 0)
    assert.equal(snap.external.length, 3)
    const { report } = check(optsOf(root))
    assert.equal(report.red.length, 0)
    assert.equal(report.external, 3)
  } finally { dispose() }
})

test('AA5 generate⇒check 同态自洽（红 0 增删 0）', () => {
  const { root, dispose } = fixture()
  try {
    putDoc(root, 'src/alpha.ts:10-12 主锚，门 :14-15 裸锚同行继承\n')
    generate(optsOf(root))
    const { snap, report } = check(optsOf(root))
    assert.equal(snap.entries.length, 2)
    assert.deepEqual([report.ok, report.red.length, report.added, report.removed], [2, 0, 0, 0])
  } finally { dispose() }
})

test('AA6 行漂 ⇒ MOVED 红，建议行号指 snippet 逐字重现处', () => {
  const { root, dispose } = fixture()
  try {
    putDoc(root, 'src/alpha.ts:10-12 主锚\n')
    generate(optsOf(root))
    writeFileSync(path.join(root, 'src/alpha.ts'), fileBody(2, 'inserted') + fileBody(30, 'alpha'))
    const { report } = check(optsOf(root))
    assert.equal(report.red.length, 1)
    assert.equal(report.red[0].kind, 'MOVED')
    assert.match(report.red[0].suggest, /建议 :12-14/)
  } finally { dispose() }
})

test('AA7 文件缩短 ⇒ OUT-OF-RANGE 红；文件消失 ⇒ FILE-GONE 红', () => {
  const { root, dispose } = fixture()
  try {
    putDoc(root, 'src/alpha.ts:25-28 尾锚\nsrc/nested/beta.ts:3 先锚后删\n')
    generate(optsOf(root))
    writeFileSync(path.join(root, 'src/alpha.ts'), fileBody(5, 'alpha'))
    rmSync(path.join(root, 'src/nested/beta.ts'))
    const { report } = check(optsOf(root))
    assert.equal(report.red.length, 2)
    assert.deepEqual(report.red.map((r) => r.kind).sort(), ['FILE-GONE', 'OUT-OF-RANGE'])
  } finally { dispose() }
})

test('AA8 文档编辑只进增删账不判红；basename 多候选任一吻合即绿', () => {
  const { root, dispose } = fixture()
  try {
    putDoc(root, 'src/alpha.ts:1 旧锚\n')
    generate(optsOf(root))
    putDoc(root, 'src/alpha.ts:1 旧锚\nsrc/nested/beta.ts:2 新增锚\n')
    const a = check(optsOf(root)).report
    assert.deepEqual([a.added, a.red.length], [1, 0])
    putDoc(root, 'src/nested/beta.ts:2 新增锚\n')
    const b = check(optsOf(root)).report
    assert.deepEqual([b.removed, b.red.length], [1, 0])
    // 多候选：src/ 缺位的同名双文件 ⇒ 目标不可锁定，进 AMBIGUOUS 信息桶（不判不红）
    putDoc(root, 'gamma2.ts:3 多候选锚\n')
    const g = generate(optsOf(root))
    assert.deepEqual([g.entries.length, g.ambiguous.length], [0, 1])
    assert.match(g.ambiguous[0].tok!, /bench\/gamma2\.ts.*test\/gamma2\.ts/)
    const c = check(optsOf(root)).report
    assert.deepEqual([c.red.length, c.ambiguous], [0, 1])
  } finally { dispose() }
})
