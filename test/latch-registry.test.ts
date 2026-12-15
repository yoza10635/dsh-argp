/**
 * B1 闩注册表锁面（ratchet 10，结构治理 2026-12-09）。
 *
 * 治理 §0 的病理是「决策矩阵肿出工作记忆」——本锁面把「每状态位六字段在册」钉成机器判据：
 *   LL1 字段枚举（夹具三形态 + 真 src 恰 35 位全名册）；LL2 ratchet 10 双向相等 + 六字段完备
 *   （新位未登记/销账未尽/枚举非法各自判红）；LL3 交互对合法性（未注册引用/自对/重对）；
 *   LL4 矩阵渲染确定性 + 新鲜度判据（篡改即 STALE）；LL5 真矩阵新鲜（docs/ 缺席则 skip，CI 安全）；
 *   LL6 锚点机械核对（C1-3：真名册 set/consume 锚全体活 + 夹具四类红——死落点/越界/文件不在/
 *   不认得形——与说明形如实入账）；LL7 declLineOf 声明位派生（接口体边界、未注册出 null）。
 * 语义不在锁面内断言——session-state.ts 字段头注是语义真相，这里只锁结构、名册与投影。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  enumerateFields, validate, renderMatrix, checkMatrix, checkAnchors, declLineOf,
  LATCHES, PAIRS, type Latch, type Pair,
} from '../scripts/latch-registry.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const STATE = path.join(HERE, '..', 'src', 'session-state.ts')
const MATRIX = path.join(HERE, '..', 'docs', 'latch-matrix.md')

/** 夹具：与真文件同构的最小 SessionRuntimeState（注释/可选位/泛型体三形态齐）。 */
const FIXTURE = [
  'export interface SessionRuntimeState {',
  '  /** alpha 注释 */',
  '  alpha: number',
  '  beta?: string',
  '  gamma: Map<number, string>',
  '}',
  'export function createSessionRuntimeState() { return {} }',
  '',
].join('\n')

// C1-3 起声明位由 declLineOf 派生、锚点由 checkAnchors 核——注册表条目不再带行号字段。
const FIX_LATCHES: Latch[] = [
  { name: 'alpha', set: ['src/x.ts:1'], consume: ['src/y.ts:2'], reset: '轮变归零', lifetime: '轮', polarity: '观测' },
  { name: 'beta', set: ['src/x.ts:3'], consume: ['（无生产消费方）'], reset: '永不', lifetime: '单调', polarity: '保护' },
  { name: 'gamma', set: ['src/x.ts:9'], consume: ['src/y.ts:9'], reset: '消费即清', lifetime: '消费即清', polarity: '释放' },
]

test('LL1 字段枚举：夹具三形态、无接口出空、真 src 恰 35 位全名册', () => {
  assert.deepEqual(enumerateFields(FIXTURE), ['alpha', 'beta', 'gamma'])
  assert.deepEqual(enumerateFields('export const nothing = 1\n'), [])
  // ratchet 10 的测量面自锁：字段名册逐名钉死，加/删/改名都先在这里显形（声明序不锁，锁名册）。
  assert.deepEqual([...enumerateFields(readFileSync(STATE, 'utf8'))].sort(), [
    'auditWarnings', 'b6Streak', 'cacheSamples', 'clampBites', 'clampGuardWarned', 'clampLatch',
    'compactRecoveryKind', 'compactSourceCommandId', 'compactionAwaitingReply', 'hidePending', 'hideStubMode', 'lastCompaction', 'lastPruneEntryCtx',
    'lastPruneRelease', 'lastRealAnchorSeq', 'lastRealOutTokens', 'lastRealPromptTokens',
    'maxTokensHits', 'maxTokensLatch',
    'prunedNodeIndex', 'prunedNodeTotal', 'rebuiltCompactionIds', 'recallBudgetTurn', 'recallCalls',
    'recallCallsThisTurn', 'recallCharsUsed', 'recallTurn', 'records', 'resolvedWindowTokens',
    'searchIndex', 'searchQuery', 'shadowedPending', 'shadowedScanned', 'shadowedSession', 'shadowedSet',
  ])
})

test('LL2 ratchet 10 双向相等 + 六字段完备：真 src 零红；未登记/未销账/枚举非法/空字段各自判红', () => {
  assert.deepEqual(validate(readFileSync(STATE, 'utf8')), [])
  // 夹具基线零红
  assert.deepEqual(validate(FIXTURE, FIX_LATCHES, []), [])
  // 新位未登记
  const grown = FIXTURE.replace('  gamma: Map<number, string>', '  gamma: Map<number, string>\n  delta: boolean')
  assert.deepEqual(validate(grown, FIX_LATCHES, []), [
    'UNREGISTERED：状态位 delta 未入注册表（ratchet 10：新位必登记）',
  ])
  // 位已删而注册表未销账
  const shrunk = FIXTURE.replace('  beta?: string\n', '')
  assert.ok(validate(shrunk, FIX_LATCHES, []).some((r) => r.startsWith('STALE-ENTRY：注册表条目 beta')))
  // 六字段完备 + 枚举非法
  const bad: Latch[] = [{ ...FIX_LATCHES[0], set: [], lifetime: '世纪' as unknown as Latch['lifetime'], polarity: '吸积' as unknown as Latch['polarity'] }]
  const reds = validate(FIXTURE.replace('  beta?: string\n', '').replace('  gamma: Map<number, string>\n', ''), bad, [])
  assert.ok(reds.some((r) => r === 'INCOMPLETE：alpha 置位点为空'))
  assert.ok(reds.some((r) => r.startsWith('BAD-LIFETIME：alpha = 世纪')))
  assert.ok(reds.some((r) => r.startsWith('BAD-POLARITY：alpha = 吸积')))
})

test('LL3 交互对合法性：真名册在册对零红；未注册引用/自对/重对各自判红', () => {
  const realSrc = readFileSync(STATE, 'utf8')
  assert.ok(PAIRS.length >= 12) // 交互对不能退化成空册——空册=矩阵病复发
  const badPairs: Pair[] = [
    { a: 'records', b: 'nope', note: 'x' },
    { a: 'records', b: 'records', note: 'x' },
    { a: 'records', b: 'recallCalls', note: 'x' },
    { a: 'recallCalls', b: 'records', note: 'x 反向重复' },
  ]
  const reds = validate(realSrc, LATCHES, badPairs)
  assert.ok(reds.some((r) => r === 'BAD-PAIR：交互对引用未注册位 nope'))
  assert.ok(reds.some((r) => r === 'SELF-PAIR：records'))
  assert.equal(reds.filter((r) => r.startsWith('DUPLICATE-PAIR：')).length, 1)
})

test('LL4 矩阵投影确定性 + 新鲜度：同输入两次渲染逐字节等；篡改即 MATRIX-STALE', () => {
  const realSrc = readFileSync(STATE, 'utf8')
  const a = renderMatrix(realSrc)
  const b = renderMatrix(realSrc)
  assert.equal(a, b) // 无时间戳、固定枚举序——生成物可 diff
  assert.ok(a.includes('ratchet 10：字段集与注册表双向相等'))
  for (const l of LATCHES) {
    const dl = declLineOf(realSrc, l.name)
    assert.ok(dl !== null && a.includes('`' + l.name + '` (:' + dl + ')'), l.name)
  }
  assert.ok(a.includes('C(35,2) = 595'))
  assert.deepEqual(checkMatrix(a, b), [])
  assert.deepEqual(checkMatrix(a + '\n手改一行\n', b), [
    'MATRIX-STALE：docs/latch-matrix.md 与注册表渲染不一致——重跑 npm run latches:emit',
  ])
})

test('LL5 真矩阵新鲜：盘上投影与注册表渲染逐字节一致（本地文档区缺席则 skip）', (t) => {
  if (!existsSync(MATRIX)) return t.skip('docs/latch-matrix.md 缺席（本地文档区，CI 无此面）')
  const disk = readFileSync(MATRIX, 'utf8')
  assert.deepEqual(checkMatrix(disk, renderMatrix(readFileSync(STATE, 'utf8')), MATRIX), [])
})

test('LL6 锚点机械核对（C1-3）：真名册 set/consume 锚全体活；夹具四类死形各自判红、说明形入账', () => {
  // 真相位：全名册逐锚对真源码验「落点行含位名」——本断言即 40 枚重锚批的回归锁，
  // 此后面包屑式行漂移（改代码不改册）在 npm test 面就显形，不靠人跑 ratchet 10。
  const root = path.join(HERE, '..')
  const anchor = checkAnchors((p) => readFileSync(path.join(root, p), 'utf8'))
  assert.deepEqual(anchor.reds, [])
  assert.equal(anchor.stale, 0) // 隔离清单当前为空——复活/待清计数都不得虚增
  assert.equal(anchor.descriptive, 3) // 说明形如实入账恰三枚（searchQuery/clampBites/maxTokensHits 无生产消费点位）
  // 夹具：虚拟文件系统驱动四类死形 + 活锚基线（与 checkAnchors 判据逐字同构）
  const vfiles: Record<string, string> = {
    'src/x.ts': ['alpha = 1', '// 无关注释', 'gamma = 2'].join('\n'),
    'src/y.ts': ['use alpha', 'use beta'].join('\n'),
  }
  const vread = (p: string): string => {
    if (!(p in vfiles)) throw new Error('ENOENT ' + p)
    return vfiles[p]
  }
  const live: Latch = { name: 'alpha', set: ['src/x.ts:1'], consume: ['src/y.ts:1'], reset: '—', lifetime: '轮', polarity: '观测' }
  assert.deepEqual(checkAnchors(vread, [live]), { reds: [], stale: 0, descriptive: 0 })
  const dead: Latch = { ...live, set: ['src/x.ts:2', 'src/x.ts:9', 'src/gone.ts:1', 'src/x.ts', '（说明形免验）'] }
  const r = checkAnchors(vread, [dead])
  assert.equal(r.reds.length, 4)
  assert.ok(r.reds[0].startsWith('ANCHOR-DEAD：alpha.set@src/x.ts:2——落点行不含位名'))
  assert.ok(r.reds[1].includes('行号越界（现 3 行）'))
  assert.ok(r.reds[2].includes('文件不在'))
  assert.ok(r.reds[3].startsWith('ANCHOR-FMT：alpha.set '), 'FMT 红不带 @entry（锚形本身不认得）')
  assert.equal(r.descriptive, 1)
})

test('LL7 declLineOf 声明位派生：夹具逐名命中、接口体外名出 null、真名册全体可派生', () => {
  assert.equal(declLineOf(FIXTURE, 'alpha'), 3)
  assert.equal(declLineOf(FIXTURE, 'beta'), 4)
  assert.equal(declLineOf(FIXTURE, 'gamma'), 5)
  assert.equal(declLineOf(FIXTURE, 'delta'), null)
  // 接口体边界：闭合 } 之后的同名行不得命中（声明真相只认接口体内）
  const trailing = FIXTURE + '  alpha: 注释里出现的名\n'
  assert.equal(declLineOf(trailing, 'alpha'), 3)
  assert.equal(declLineOf('export const noInterface = 1\n', 'alpha'), null)
  const realSrc = readFileSync(STATE, 'utf8')
  for (const l of LATCHES) {
    const dl = declLineOf(realSrc, l.name)
    assert.ok(dl !== null, l.name + ' 应可从真 src 派生声明位')
    assert.ok(realSrc.split(/\r?\n/)[dl! - 1].includes(l.name), l.name)
  }
})
